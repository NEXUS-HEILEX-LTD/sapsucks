import { Prisma } from '@prisma/client';
import { isoDay } from '@/shared/business-date';
import type { TransactionClient } from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';
import { booksLockedThrough } from '@/modules/finance/posting';

/**
 * A company that moves in from another system chooses a cut-over date: the last day it kept its books
 * there. What was open or on hand at the end of that day is posted here on that day, against one
 * equity account. All other balances are entered with manual journals against the same account, which
 * then holds the company's equity, until the accountant moves that to the accounts it belongs to.
 */

export interface Actor {
  id: string;
  orgId: string;
}

/** Something that keeps an entry from being saved: its place in the list, and the field at fault. */
export interface OpeningProblem<Field> {
  index: number;
  field: Field;
  message: string;
}

/** Far more than any real amount, and few enough digits that sums and JSON numbers stay exact. */
export const MAX_AMOUNT = 99_999_999_999;

/** Entering or undoing thousands of opening balances takes longer than the 5 seconds Prisma allows. */
export const bulkTransaction = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  maxWait: 10_000,
  timeout: 120_000,
} as const;

/**
 * The account for opening balances: the only system account among the 39xx codes. Its code is 3900,
 * or the next free one in an organization that had a 3900 of its own.
 */
export async function findOpeningAccount(client: TransactionClient, orgId: string) {
  return client.finAccount.findFirst({
    where: { orgId, isSystem: true, type: 'EQUITY', code: { startsWith: '39' } },
    select: { id: true, code: true, name: true },
  });
}

export async function openingAccountId(tx: TransactionClient, orgId: string): Promise<string> {
  const account = await findOpeningAccount(tx, orgId);
  if (!account) {
    throw new DomainError('The account for opening balances is missing; save the cut-over date again to add it', 'CONFLICT');
  }
  return account.id;
}

/**
 * Adds the account if it is missing. That happens only to an organization that signed up through an
 * instance of the previous version while this one was being deployed.
 */
export async function ensureOpeningAccount(tx: TransactionClient, orgId: string): Promise<void> {
  if (await findOpeningAccount(tx, orgId)) return;
  const taken = await tx.finAccount.findMany({ where: { orgId, code: { startsWith: '39' } }, select: { code: true } });
  const codes = new Set(taken.map((account) => account.code));
  let code = 3900;
  while (codes.has(String(code))) code += 1;
  await tx.finAccount.create({
    data: { orgId, code: String(code), name: 'Opening Balances', type: 'EQUITY', isSystem: true },
  });
}

export const CHOOSE_CUT_OVER_DATE = 'Choose the cut-over date under Finance → Opening balances first';

/** The cut-over date, on which opening balances are entered; refuses if that isn't possible now. */
export async function dateForOpeningEntries(tx: TransactionClient, orgId: string): Promise<Date> {
  const { openingDate } = await tx.organization.findUniqueOrThrow({
    where: { id: orgId },
    select: { openingDate: true },
  });
  if (!openingDate) throw new DomainError(CHOOSE_CUT_OVER_DATE, 'CONFLICT');
  const lockedThrough = await booksLockedThrough(tx, orgId);
  if (lockedThrough && openingDate <= lockedThrough) {
    throw new DomainError(
      `The books are locked through ${isoDay(lockedThrough)}, and opening balances are posted on the ` +
        `cut-over date, ${isoDay(openingDate)}. Ask an administrator to reopen the period first.`,
      'CONFLICT'
    );
  }
  return openingDate;
}
