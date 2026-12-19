import { Prisma } from '@prisma/client';
import { calendarDay, isoDay } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import { businessDateFor, configuredDocumentPrefix, writeAudit, type TransactionClient } from '@/shared/db/erp';
import { readSnapshot } from '@/shared/db/snapshot';
import { DomainError } from '@/shared/domain';
import { toDecimal, ZERO } from '@/shared/money';
import { assertBooksOpen } from '@/modules/finance/posting';
import { ReportsService } from '@/modules/finance/reports/service';
import { ensureOpeningAccount, findOpeningAccount } from './cut-over';

/** Opening invoices or bills that were not undone or cancelled. */
const inEffect = (orgId: string) => ({ orgId, openingDate: { not: null }, status: { not: 'CANCELLED' as const } });

/** How many opening balances of each kind are in effect, and what they add up to. */
async function enteredSoFar(client: TransactionClient, orgId: string) {
  const [invoices, bills, stock] = await Promise.all([
    client.salesInvoice.aggregate({ where: inEffect(orgId), _count: true, _sum: { total: true } }),
    client.purBill.aggregate({ where: inEffect(orgId), _count: true, _sum: { total: true } }),
    client.invOpeningStock.aggregate({ where: { orgId, undoneAt: null }, _count: true, _sum: { value: true } }),
  ]);
  return {
    invoices: { count: invoices._count, total: toDecimal(invoices._sum.total) },
    bills: { count: bills._count, total: toDecimal(bills._sum.total) },
    stock: { count: stock._count, total: toDecimal(stock._sum.value) },
  };
}

/**
 * Everything the checklist page shows: the cut-over date, what has been entered, the trial balance
 * as of that date, and what is left on the account for opening balances, whenever that was posted.
 */
export function openingChecklist(orgId: string) {
  return readSnapshot(async (client) => {
    const { openingDate, booksLockedThrough, settings } = await client.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { openingDate: true, booksLockedThrough: true, settings: true },
    });
    const account = await findOpeningAccount(client, orgId);
    const onAccount = account && await client.finJournalLine.aggregate({
      where: { accountId: account.id, journal: { orgId, status: { in: ['POSTED', 'REVERSED'] } } },
      _sum: { debit: true, credit: true },
    });
    const trialBalance = openingDate && await new ReportsService(client).trialBalance(orgId, { toDate: openingDate });
    const ownPrefix = configuredDocumentPrefix(settings, 'SALES_INVOICE') ?? 'INV';
    const lookalike = await client.salesInvoice.findFirst({
      where: { ...inEffect(orgId), invoiceNumber: { startsWith: `${ownPrefix}-` } },
      select: { invoiceNumber: true },
      orderBy: { invoiceNumber: 'asc' },
    });
    return {
      date: openingDate,
      /** The cut-over date is in a closed period: nothing can be entered or undone. */
      locked: Boolean(openingDate && booksLockedThrough && openingDate <= booksLockedThrough),
      account,
      ...(await enteredSoFar(client, orgId)),
      /** An opening invoice whose number looks like one of this system's own, if there is any. */
      lookalikeNumber: lookalike?.invoiceNumber ?? null,
      // Only accounts with a balance, on the side it is on, as in the list of any accounting system.
      trialBalance: (trialBalance?.rows ?? []).flatMap(({ id, code, name, debit, credit }) => {
        const net = debit.minus(credit);
        if (net.isZero()) return [];
        return [{ id, code, name, debit: net.isPositive() ? net : ZERO, credit: net.isNegative() ? net.negated() : ZERO }];
      }),
      /** What is left on the account, as a credit: the company's equity that has not been moved yet. */
      remaining: toDecimal(onAccount?._sum.credit).minus(toDecimal(onAccount?._sum.debit)),
    };
  });
}

/** Chooses the cut-over date, which can change until something is entered on it. */
export async function setCutOverDate({ id: actorId, orgId }: { id: string; orgId: string }, date: Date) {
  const day = calendarDay(date);
  return db.$transaction(async (tx) => {
    const today = await businessDateFor(tx, orgId);
    if (day > today) {
      throw new DomainError(`The cut-over date cannot be in the future; today is ${isoDay(today)}`);
    }
    await assertBooksOpen(tx, orgId, day, 'Choose a later date');
    const { openingDate: current } = await tx.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { openingDate: true },
    });
    await ensureOpeningAccount(tx, orgId);
    if (current?.getTime() === day.getTime()) return { date: day };
    const { invoices, bills, stock } = await enteredSoFar(tx, orgId);
    if (current && invoices.count + bills.count + stock.count > 0) {
      throw new DomainError(
        `Opening balances have been entered on ${isoDay(current)}. Undo them before you choose another cut-over date.`,
        'CONFLICT'
      );
    }
    await tx.organization.update({ where: { id: orgId }, data: { openingDate: day }, select: { id: true } });
    await writeAudit(tx, {
      orgId,
      userId: actorId,
      entityType: 'Organization',
      entityId: orgId,
      action: 'SET_CUT_OVER_DATE',
      oldValues: { cutOverDate: current && isoDay(current) },
      newValues: { cutOverDate: isoDay(day) },
    });
    return { date: day };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
