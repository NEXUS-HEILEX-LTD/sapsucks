import { Prisma, type JournalStatus } from '@prisma/client';
import { calendarDay, isoDay } from '@/shared/business-date';
import { DomainError } from '@/shared/domain';
import { roundMoney, sumDecimals, type DecimalValue } from '@/shared/money';
import {
  assertAccounts,
  businessDateFor,
  nextDocumentNumber,
  nextDocumentNumbers,
  type TransactionClient,
  writeAudit,
  writeAudits,
} from '@/shared/db/erp';

export interface PostingLine {
  accountId: string;
  debit?: DecimalValue;
  credit?: DecimalValue;
  description?: string;
}

export async function getAccountsByCode(
  tx: TransactionClient,
  orgId: string,
  codes: string[]
) {
  const accounts = await tx.finAccount.findMany({
    where: { orgId, code: { in: codes }, isActive: true },
  });
  const result = new Map(accounts.map((account) => [account.code, account]));
  for (const code of codes) {
    if (!result.has(code)) {
      throw new DomainError(`Required account ${code} is not configured`, 'CONFLICT');
    }
  }
  return result;
}

/**
 * Rounds every line to currency precision, drops zero lines and validates that each
 * remaining line is one-sided and non-negative. Shared by posting and draft editing.
 */
export function normalizePostingLines(input: PostingLine[]) {
  const lines = input
    .map((line) => ({
      ...line,
      debit: roundMoney(line.debit ?? 0),
      credit: roundMoney(line.credit ?? 0),
    }))
    .filter((line) => !line.debit.isZero() || !line.credit.isZero());
  if (lines.length < 2) throw new DomainError('A journal requires at least two non-zero lines');
  for (const line of lines) {
    if (line.debit.isNegative() || line.credit.isNegative()) {
      throw new DomainError('Journal amounts cannot be negative');
    }
    if (line.debit.greaterThan(0) === line.credit.greaterThan(0)) {
      throw new DomainError('Each journal line must contain either a debit or a credit');
    }
  }
  return lines;
}

/**
 * Reference types that business workflows give their journals (and stock movements). The
 * (organization, reference type, reference id) key is unique, so a manual journal using one could
 * block the workflow (for example a reversal) for good: manual journals may not use them.
 */
export const SYSTEM_REFERENCE_TYPES: ReadonlySet<string> = new Set([
  'FIN_PAYMENT',
  'FIN_PAYMENT_REFUND',
  'INVENTORY_ADJUSTMENT',
  'INVENTORY_REVALUATION',
  'JOURNAL_REVERSAL',
  'OPENING_BILL',
  'OPENING_INVENTORY',
  'OPENING_INVENTORY_REVERSAL',
  'OPENING_INVOICE',
  'PURCHASE_BILL',
  'PURCHASE_RECEIPT',
  'PURCHASE_RECEIPT_REVERSAL',
  'SALES_CREDIT_NOTE',
  'SALES_CREDIT_NOTE_CANCELLATION',
  'SALES_INVOICE',
  'SALES_ORDER',
  'SALES_ORDER_SHIPMENT',
  'SALES_ORDER_SHIPMENT_REVERSAL',
  'SALES_WRITE_OFF',
  'STOCK_ADJUSTMENT',
]);

/** Exact debit and credit totals; throws unless they balance. */
export function journalTotals(lines: ReturnType<typeof normalizePostingLines>) {
  const totalDebits = sumDecimals(lines.map((line) => line.debit));
  const totalCredits = sumDecimals(lines.map((line) => line.credit));
  if (!totalDebits.equals(totalCredits)) {
    throw new DomainError('Journal debits and credits must balance');
  }
  return { totalDebits, totalCredits };
}

/**
 * The day the books are locked through (Finance → Close the books), or null.
 *
 * The row lock keeps that day from changing until this transaction ends. FOR KEY SHARE is the lock
 * that inserting any record of the organization takes through its foreign key, so postings still
 * run alongside each other and alongside changes to other settings; only changing the day takes
 * FOR UPDATE, which waits for them. A serializable transaction that began before the day changed
 * cannot see the new one: it fails here, with a conflict that is safe to retry.
 */
export async function booksLockedThrough(tx: TransactionClient, orgId: string): Promise<Date | null> {
  const [organization] = await tx.$queryRaw<Array<{ lockedThrough: Date | null }>>(Prisma.sql`
    SELECT "books_locked_through" AS "lockedThrough" FROM "organizations" WHERE "id" = ${orgId} FOR KEY SHARE
  `);
  return organization?.lockedThrough ?? null;
}

/**
 * Refuses to post on or before the day the books are locked through. `remedy` tells the user what to
 * do when the date is locked.
 */
export async function assertBooksOpen(
  tx: TransactionClient,
  orgId: string,
  date: Date,
  remedy = 'Use a later date'
): Promise<void> {
  const lockedThrough = await booksLockedThrough(tx, orgId);
  const day = calendarDay(date);
  if (!lockedThrough || day > lockedThrough) return;
  // Shipments, adjustments and reversals are always dated today; no other date can be chosen.
  const advice = day >= (await businessDateFor(tx, orgId)) ? 'Try again tomorrow' : remedy;
  throw new DomainError(
    `The books are locked through ${isoDay(lockedThrough)}, so nothing can be posted on ${isoDay(day)}. ` +
      `${advice}, or ask an administrator to reopen the period.`,
    'CONFLICT'
  );
}

export async function postJournal(
  tx: TransactionClient,
  input: {
    orgId: string;
    createdBy: string;
    date?: Date;
    description: string;
    referenceType?: string;
    referenceId?: string;
    status?: JournalStatus;
    reversalOfId?: string;
    lines: PostingLine[];
    /** What the user can do when the books are locked on this date (see assertBooksOpen). */
    lockedRemedy?: string;
  }
) {
  const lines = normalizePostingLines(input.lines);
  const { totalDebits, totalCredits } = journalTotals(lines);
  // A reversal only undoes postings already made, so it may post to accounts deactivated since.
  await assertAccounts(tx, input.orgId, lines.map((line) => line.accountId), {
    allowInactive: Boolean(input.reversalOfId),
  });
  const status = input.status ?? 'POSTED';
  // Journal dates are calendar days; without one, use today in the organization's time zone.
  const date = input.date ?? await businessDateFor(tx, input.orgId);
  // A draft may carry any date: it is checked when it is posted.
  if (status !== 'DRAFT') await assertBooksOpen(tx, input.orgId, date, input.lockedRemedy);
  const journalNumber = await nextDocumentNumber(tx, input.orgId, 'FIN_JOURNAL', 'JE');
  const journal = await tx.finJournal.create({
    data: {
      orgId: input.orgId,
      journalNumber,
      date,
      status,
      description: input.description,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      totalDebits,
      totalCredits,
      createdBy: input.createdBy,
      postedAt: status === 'POSTED' ? new Date() : undefined,
      reversalOfId: input.reversalOfId,
      lines: {
        create: lines.map((line, index) => ({
          lineNumber: index + 1,
          accountId: line.accountId,
          debit: line.debit,
          credit: line.credit,
          description: line.description,
        })),
      },
    },
    include: { lines: { include: { account: true } } },
  });
  await writeAudit(tx, {
    orgId: input.orgId,
    userId: input.createdBy,
    entityType: 'FinJournal',
    entityId: journal.id,
    action: status === 'POSTED' ? 'POST' : 'CREATE',
    newValues: {
      journalNumber,
      totalDebits: totalDebits.toNumber(),
      totalCredits: totalCredits.toNumber(),
    },
  });
  return journal;
}

export async function reverseJournal(
  tx: TransactionClient,
  orgId: string,
  journalId: string,
  createdBy: string,
  reason: string
) {
  const original = await tx.finJournal.findFirst({
    where: { id: journalId, orgId },
    include: { lines: true },
  });
  if (!original) throw new DomainError('Journal not found', 'NOT_FOUND');
  if (original.status !== 'POSTED') throw new DomainError('Only posted journals can be reversed', 'CONFLICT');
  // Dated today, but never before the original: a future-dated original (a post-dated cheque, a
  // bill dated next month) is reversed on its own date, so no period shows the reversal without it.
  const today = await businessDateFor(tx, orgId);
  const reversal = await postJournal(tx, {
    orgId,
    createdBy,
    date: original.date > today ? original.date : today,
    description: `Reversal of ${original.journalNumber}: ${reason}`,
    referenceType: 'JOURNAL_REVERSAL',
    referenceId: original.id,
    reversalOfId: original.id,
    lines: original.lines.map((line) => ({
      accountId: line.accountId,
      debit: line.credit,
      credit: line.debit,
      description: line.description ?? undefined,
    })),
  });
  await tx.finJournal.update({
    where: { id: original.id },
    data: { status: 'REVERSED', reversedAt: new Date() },
  });
  return reversal;
}

type JournalEntry = Pick<
  Parameters<typeof postJournal>[1],
  'description' | 'referenceType' | 'referenceId' | 'reversalOfId' | 'lines'
>;

/**
 * Posts many journals dated the same day, such as those of an import. Each one is checked, numbered
 * and audited as by postJournal, but they are saved together, because thousands of them would take
 * minutes one after the other.
 */
export async function postJournals(
  tx: TransactionClient,
  input: { orgId: string; createdBy: string; date: Date; lockedRemedy?: string; journals: JournalEntry[] }
) {
  const { orgId, createdBy, date } = input;
  if (input.journals.length === 0) return;
  const journals = input.journals.map((journal) => {
    const lines = normalizePostingLines(journal.lines);
    return { ...journal, lines, ...journalTotals(lines) };
  });
  await assertAccounts(tx, orgId, journals.flatMap(({ lines }) => lines.map((line) => line.accountId)), {
    allowInactive: journals.every((journal) => journal.reversalOfId),
  });
  await assertBooksOpen(tx, orgId, date, input.lockedRemedy);
  const numbers = await nextDocumentNumbers(tx, orgId, 'FIN_JOURNAL', 'JE', journals.length);
  const created = await tx.finJournal.createManyAndReturn({
    data: journals.map(({ description, referenceType, referenceId, reversalOfId, totalDebits, totalCredits }, index) => ({
      orgId,
      journalNumber: numbers[index],
      date,
      status: 'POSTED' as const,
      description,
      referenceType,
      referenceId,
      reversalOfId,
      totalDebits,
      totalCredits,
      createdBy,
      postedAt: new Date(),
    })),
    select: { id: true, journalNumber: true },
  });
  const ids = new Map(created.map((journal) => [journal.journalNumber, journal.id]));
  await tx.finJournalLine.createMany({
    data: journals.flatMap(({ lines }, index) => lines.map((line, position) => ({
      journalId: ids.get(numbers[index])!,
      lineNumber: position + 1,
      accountId: line.accountId,
      debit: line.debit,
      credit: line.credit,
      description: line.description,
    }))),
  });
  await writeAudits(tx, journals.map(({ totalDebits, totalCredits }, index) => ({
    orgId,
    userId: createdBy,
    entityType: 'FinJournal',
    entityId: ids.get(numbers[index])!,
    action: 'POST',
    newValues: {
      journalNumber: numbers[index],
      totalDebits: totalDebits.toNumber(),
      totalCredits: totalCredits.toNumber(),
    },
  })));
}

/**
 * Reverses many journals at once, all on the given day, whereas reverseJournal dates the reversal
 * of a single one today.
 */
export async function reverseJournals(
  tx: TransactionClient,
  input: {
    orgId: string;
    createdBy: string;
    journalIds: string[];
    date: Date;
    reason: string;
    lockedRemedy?: string;
  }
) {
  const { orgId, journalIds } = input;
  const originals = await tx.finJournal.findMany({
    where: { orgId, id: { in: journalIds }, status: 'POSTED' },
    include: { lines: { orderBy: { lineNumber: 'asc' } } },
    orderBy: { journalNumber: 'asc' },
  });
  if (originals.length !== journalIds.length) {
    throw new DomainError('Only posted journals can be reversed', 'CONFLICT');
  }
  await postJournals(tx, {
    ...input,
    journals: originals.map((original) => ({
      description: `Reversal of ${original.journalNumber}: ${input.reason}`,
      referenceType: 'JOURNAL_REVERSAL',
      referenceId: original.id,
      reversalOfId: original.id,
      lines: original.lines.map((line) => ({
        accountId: line.accountId,
        debit: line.credit,
        credit: line.debit,
        description: line.description ?? undefined,
      })),
    })),
  });
  await tx.finJournal.updateMany({
    where: { orgId, id: { in: journalIds } },
    data: { status: 'REVERSED', reversedAt: new Date() },
  });
}
