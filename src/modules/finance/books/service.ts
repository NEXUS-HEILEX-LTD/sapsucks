import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { addDays, calendarDay, isoDay, settingsObject } from '@/shared/business-date';
import { businessDateFor, writeAudit, type TransactionClient } from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';
import { pageArgs, pageResult } from '@/shared/listing';

/** How many of the drafts in a period are listed by name; the totals count all of them. */
const LISTED_DRAFTS = 10;

type LockChange = 'CLOSE_BOOKS' | 'REOPEN_BOOKS';
const LOCK_CHANGES: LockChange[] = ['CLOSE_BOOKS', 'REOPEN_BOOKS'];

/**
 * The day the books are locked through, for changing it. FOR UPDATE waits for every posting in
 * progress (see assertBooksOpen), so once the new day is saved nothing is still to be committed
 * under the old one, and it lets one change of the day happen at a time.
 */
async function claimLockDate(tx: TransactionClient, orgId: string): Promise<Date | null> {
  const [organization] = await tx.$queryRaw<Array<{ lockedThrough: Date | null }>>(Prisma.sql`
    SELECT "books_locked_through" AS "lockedThrough" FROM "organizations" WHERE "id" = ${orgId} FOR UPDATE
  `);
  if (!organization) throw new DomainError('Organization not found', 'NOT_FOUND');
  return organization.lockedThrough;
}

async function saveLockDate(
  tx: TransactionClient,
  change: { orgId: string; actorId: string; action: LockChange; from: Date | null; to: Date | null }
) {
  await tx.organization.update({
    where: { id: change.orgId },
    data: { booksLockedThrough: change.to },
    select: { id: true },
  });
  await writeAudit(tx, {
    orgId: change.orgId,
    userId: change.actorId,
    entityType: 'Organization',
    entityId: change.orgId,
    action: change.action,
    oldValues: { booksLockedThrough: change.from && isoDay(change.from) },
    newValues: { booksLockedThrough: change.to && isoDay(change.to) },
  });
  return { lockedThrough: change.to };
}

// Each statement must see what the transactions it waited for have committed.
const transactionOptions = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted } as const;

export class BooksService {
  async status(orgId: string) {
    const { booksLockedThrough } = await db.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { booksLockedThrough: true },
    });
    return { lockedThrough: booksLockedThrough };
  }

  /** Locks the books through a later day than they are now, today at the latest. */
  async close(orgId: string, actorId: string, through: Date) {
    const day = calendarDay(through);
    return db.$transaction(async (tx) => {
      const current = await claimLockDate(tx, orgId);
      const today = await businessDateFor(tx, orgId);
      if (day > today) {
        throw new DomainError(`The books cannot be locked through a future date; today is ${isoDay(today)}`);
      }
      if (current && day <= current) {
        throw new DomainError(
          `The books are already locked through ${isoDay(current)}; choose a later date`,
          'CONFLICT'
        );
      }
      return saveLockDate(tx, { orgId, actorId, action: 'CLOSE_BOOKS', from: current, to: day });
    }, transactionOptions);
  }

  /** Moves the lock back to an earlier day, or removes it when no day is given. */
  async reopen(orgId: string, actorId: string, through: Date | null) {
    const day = through && calendarDay(through);
    return db.$transaction(async (tx) => {
      const current = await claimLockDate(tx, orgId);
      if (!current) throw new DomainError('The books are not locked', 'CONFLICT');
      if (day && day >= current) {
        throw new DomainError(
          `The books are locked through ${isoDay(current)}; choose an earlier date to reopen a period`,
          'CONFLICT'
        );
      }
      return saveLockDate(tx, { orgId, actorId, action: 'REOPEN_BOOKS', from: current, to: day });
    }, transactionOptions);
  }

  /**
   * Drafts dated in the period that locking through `through` would close, after the current lock.
   * They can't be posted on those dates once it is locked. Invoices count too: they are posted on
   * the date they were created.
   */
  async draftsInPeriod(orgId: string, through: Date) {
    const { lockedThrough } = await this.status(orgId);
    const period = {
      ...(lockedThrough ? { gte: addDays(lockedThrough, 1) } : {}),
      lt: addDays(calendarDay(through), 1),
    };
    const journals: Prisma.FinJournalWhereInput = { orgId, status: 'DRAFT', date: period };
    const invoices: Prisma.SalesInvoiceWhereInput = { orgId, status: 'DRAFT', issueDate: period };
    const [journalRows, journalTotal, invoiceRows, invoiceTotal] = await Promise.all([
      db.finJournal.findMany({
        where: journals,
        select: { id: true, journalNumber: true, date: true, description: true },
        orderBy: [{ date: 'asc' }, { journalNumber: 'asc' }],
        take: LISTED_DRAFTS,
      }),
      db.finJournal.count({ where: journals }),
      db.salesInvoice.findMany({
        where: invoices,
        select: { id: true, invoiceNumber: true, issueDate: true, customer: { select: { name: true } } },
        orderBy: [{ issueDate: 'asc' }, { invoiceNumber: 'asc' }],
        take: LISTED_DRAFTS,
      }),
      db.salesInvoice.count({ where: invoices }),
    ]);
    return {
      journals: { total: journalTotal, data: journalRows },
      invoices: { total: invoiceTotal, data: invoiceRows },
    };
  }

  /** Every change of the lock, newest first: when, by whom, and from which day to which. */
  async history(orgId: string, options: { page: number; pageSize: number }) {
    const where: Prisma.AuditLogWhereInput = {
      orgId,
      entityType: 'Organization',
      entityId: orgId,
      action: { in: LOCK_CHANGES },
    };
    const [events, total] = await Promise.all([
      db.auditLog.findMany({
        where,
        include: { user: { select: { name: true } } },
        orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
        ...pageArgs(options),
      }),
      db.auditLog.count({ where }),
    ]);
    const lockDate = (values: Prisma.JsonValue) =>
      (settingsObject(values).booksLockedThrough as string | null | undefined) ?? null;
    const data = events.map((event) => ({
      id: event.id,
      changedAt: event.timestamp,
      changedBy: event.user?.name ?? null,
      from: lockDate(event.oldValues),
      to: lockDate(event.newValues),
    }));
    return pageResult(data, total, options);
  }
}
