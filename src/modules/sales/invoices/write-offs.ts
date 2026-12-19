import { Prisma } from '@prisma/client';
import { getAccountsByCode, postJournal, reverseJournal } from '@/modules/finance/posting';
import { laterDay } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import { businessDateFor, writeAudit } from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';
import { assertMoneyAmount, type DecimalValue } from '@/shared/money';
import { correctionDate, settleInvoice } from './corrections';
import { openBalance } from './settlement';

interface WriteOffInput {
  invoiceId: string;
  amount: DecimalValue;
  /** The expense account that bears the loss. */
  accountId: string;
  reason: string;
  /** Defaults to the organization's current day. */
  date?: Date;
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

/**
 * Writes off what a customer will never pay. The invoice is settled by that much as if it were paid,
 * but the amount is an expense: neither cash nor lower sales.
 */
export class WriteOffService {
  /** The accounts a write-off can be posted to. */
  accounts(orgId: string) {
    return db.finAccount.findMany({
      where: { orgId, type: 'EXPENSE', isActive: true },
      select: { id: true, code: true, name: true },
      orderBy: { code: 'asc' },
    });
  }

  async create(orgId: string, input: WriteOffInput, actorId: string) {
    const amount = assertMoneyAmount(input.amount, 'The amount to write off');
    return db.$transaction(async (tx) => {
      const invoice = await tx.salesInvoice.findFirst({ where: { id: input.invoiceId, orgId } });
      if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
      if (invoice.status === 'DRAFT') {
        throw new DomainError('This invoice has not been issued. Cancel the draft instead', 'CONFLICT');
      }
      if (!['SENT', 'PARTIAL', 'OVERDUE'].includes(invoice.status)) {
        throw new DomainError('Nothing is left to pay on this invoice', 'CONFLICT');
      }
      const balance = openBalance(invoice);
      if (amount.greaterThan(balance)) {
        throw new DomainError(`Only ${balance.toFixed(2)} is left to pay on this invoice`);
      }
      const account = await tx.finAccount.findFirst({
        where: { id: input.accountId, orgId, type: 'EXPENSE', isActive: true },
        select: { id: true, code: true, name: true },
      });
      if (!account) throw new DomainError('Choose an active expense account', 'NOT_FOUND');
      const date = await correctionDate(tx, orgId, invoice, input.date);

      const writeOff = await tx.salesWriteOff.create({
        data: { orgId, invoiceId: invoice.id, accountId: account.id, amount, date, reason: input.reason, createdBy: actorId },
      });
      await settleInvoice(tx, invoice, { writtenOffAmount: invoice.writtenOffAmount.plus(amount) });
      const receivables = (await getAccountsByCode(tx, orgId, ['1100'])).get('1100')!;
      await postJournal(tx, {
        orgId,
        createdBy: actorId,
        date,
        description: `Write off ${invoice.invoiceNumber}`,
        referenceType: 'SALES_WRITE_OFF',
        referenceId: writeOff.id,
        lines: [
          { accountId: account.id, debit: amount, description: 'Receivable written off' },
          { accountId: receivables.id, credit: amount, description: 'Accounts receivable' },
        ],
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesInvoice',
        entityId: invoice.id,
        action: 'WRITE_OFF',
        newValues: { amount: amount.toNumber(), account: `${account.code} ${account.name}`, reason: input.reason },
      });
      return writeOff;
    }, transactionOptions);
  }

  /** Undoes a write-off, for example because the customer pays after all: the amount is owed again. */
  async undo(orgId: string, id: string, reason: string, actorId: string) {
    return db.$transaction(async (tx) => {
      const writeOff = await tx.salesWriteOff.findFirst({ where: { id, orgId }, include: { invoice: true } });
      if (!writeOff) throw new DomainError('Write-off not found', 'NOT_FOUND');
      if (writeOff.cancelledOn) throw new DomainError('This write-off has already been undone', 'CONFLICT');
      const { invoice, amount } = writeOff;
      await settleInvoice(tx, invoice, { writtenOffAmount: invoice.writtenOffAmount.minus(amount) });
      const journal = await tx.finJournal.findFirst({
        where: { orgId, referenceType: 'SALES_WRITE_OFF', referenceId: id, status: 'POSTED' },
        select: { id: true },
      });
      if (journal) await reverseJournal(tx, orgId, journal.id, actorId, `Write-off of ${invoice.invoiceNumber} undone`);
      const undone = await tx.salesWriteOff.update({
        where: { id },
        data: {
          // The day reverseJournal gives the reversal.
          cancelledOn: laterDay(await businessDateFor(tx, orgId), writeOff.date),
          cancelledBy: actorId,
          cancellationReason: reason,
        },
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesInvoice',
        entityId: invoice.id,
        action: 'UNDO_WRITE_OFF',
        newValues: { amount: amount.toNumber(), reason },
      });
      return undone;
    }, transactionOptions);
  }
}
