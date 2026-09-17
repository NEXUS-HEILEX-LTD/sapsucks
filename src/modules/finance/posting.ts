import type { JournalStatus } from '@prisma/client';
import { decimal, DomainError, money } from '@/shared/domain';
import {
  assertAccounts,
  nextDocumentNumber,
  type TransactionClient,
  writeAudit,
} from '@/shared/db/erp';

export interface PostingLine {
  accountId: string;
  debit?: number;
  credit?: number;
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
  }
) {
  const lines = input.lines
    .map((line) => {
      const debit = line.debit ?? 0;
      const credit = line.credit ?? 0;
      if (!Number.isFinite(debit) || !Number.isFinite(credit)) {
        throw new DomainError('Journal amounts must be finite numbers');
      }
      return { ...line, debit: money(debit), credit: money(credit) };
    })
    .filter((line) => line.debit !== 0 || line.credit !== 0);
  if (lines.length < 2) throw new DomainError('A journal requires at least two non-zero lines');
  for (const line of lines) {
    if ((line.debit ?? 0) < 0 || (line.credit ?? 0) < 0) {
      throw new DomainError('Journal amounts cannot be negative');
    }
    if (((line.debit ?? 0) > 0) === ((line.credit ?? 0) > 0)) {
      throw new DomainError('Each journal line must contain either a debit or a credit');
    }
  }
  const debitCents = lines.reduce((sum, line) => sum + Math.round(line.debit * 100), 0);
  const creditCents = lines.reduce((sum, line) => sum + Math.round(line.credit * 100), 0);
  if (debitCents !== creditCents) {
    throw new DomainError('Journal debits and credits must balance');
  }
  const totalDebits = debitCents / 100;
  const totalCredits = creditCents / 100;
  await assertAccounts(tx, input.orgId, lines.map((line) => line.accountId));
  const journalNumber = await nextDocumentNumber(tx, input.orgId, 'FIN_JOURNAL', 'JE');
  const status = input.status ?? 'POSTED';
  const journal = await tx.finJournal.create({
    data: {
      orgId: input.orgId,
      journalNumber,
      date: input.date ?? new Date(),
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
    newValues: { journalNumber, totalDebits, totalCredits },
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
  const reversal = await postJournal(tx, {
    orgId,
    createdBy,
    date: new Date(),
    description: `Reversal of ${original.journalNumber}: ${reason}`,
    referenceType: 'JOURNAL_REVERSAL',
    referenceId: original.id,
    reversalOfId: original.id,
    lines: original.lines.map((line) => ({
      accountId: line.accountId,
      debit: decimal(line.credit),
      credit: decimal(line.debit),
      description: line.description ?? undefined,
    })),
  });
  await tx.finJournal.update({
    where: { id: original.id },
    data: { status: 'REVERSED', reversedAt: new Date() },
  });
  return reversal;
}
