import { beforeEach, describe, expect, it, vi } from 'vitest';

const { tx, db, erp } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    organization: { update: vi.fn() },
  };
  return {
    tx,
    db: {
      $transaction: vi.fn((...[callback]: [(client: typeof tx) => unknown, unknown?]) => callback(tx)),
      organization: { findUniqueOrThrow: vi.fn() },
      finJournal: { findMany: vi.fn(), count: vi.fn() },
      salesInvoice: { findMany: vi.fn(), count: vi.fn() },
      auditLog: { findMany: vi.fn(), count: vi.fn() },
    },
    erp: { businessDateFor: vi.fn(), writeAudit: vi.fn() },
  };
});

vi.mock('@/shared/db/client', () => ({ db }));
vi.mock('@/shared/db/erp', () => erp);

import { BooksService } from './service';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

describe('BooksService', () => {
  const orgId = 'org-a';
  const actorId = 'user-a';
  const service = new BooksService();
  const lockedThrough = (value: string | null) => {
    tx.$queryRaw.mockResolvedValue([{ lockedThrough: value && day(value) }]);
    db.organization.findUniqueOrThrow.mockResolvedValue({ booksLockedThrough: value && day(value) });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    erp.businessDateFor.mockResolvedValue(day('2026-11-17'));
    lockedThrough('2026-09-30');
  });

  it('moves the lock forward and records the old and new dates', async () => {
    // Any time of the day means that day.
    await expect(service.close(orgId, actorId, new Date('2026-10-31T17:00:00.000Z')))
      .resolves.toEqual({ lockedThrough: day('2026-10-31') });

    expect(tx.organization.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: orgId },
      data: { booksLockedThrough: day('2026-10-31') },
    }));
    expect(erp.writeAudit).toHaveBeenCalledWith(tx, {
      orgId,
      userId: actorId,
      entityType: 'Organization',
      entityId: orgId,
      action: 'CLOSE_BOOKS',
      oldValues: { booksLockedThrough: '2026-09-30' },
      newValues: { booksLockedThrough: '2026-10-31' },
    });
  });

  it('waits for postings in progress before it reads and changes the lock', async () => {
    await service.close(orgId, actorId, day('2026-10-31'));

    const [query] = tx.$queryRaw.mock.calls[0] as [{ sql: string; values: unknown[] }];
    expect(query.sql).toMatch(/FROM "organizations" WHERE "id" = \? FOR UPDATE/);
    expect(query.values).toEqual([orgId]);
    expect(tx.$queryRaw.mock.invocationCallOrder[0])
      .toBeLessThan(tx.organization.update.mock.invocationCallOrder[0]);
    expect(db.$transaction.mock.calls[0][1]).toEqual({ isolationLevel: 'ReadCommitted' });
  });

  it('can lock through today, but not through a future date', async () => {
    await expect(service.close(orgId, actorId, day('2026-11-18')))
      .rejects.toThrow('The books cannot be locked through a future date; today is 2026-11-17');
    expect(tx.organization.update).not.toHaveBeenCalled();

    await expect(service.close(orgId, actorId, day('2026-11-17'))).resolves.toBeDefined();
  });

  it.each(['2026-09-30', '2026-08-31'])('never moves the lock to %s by closing: that needs reopening', async (through) => {
    await expect(service.close(orgId, actorId, day(through))).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'The books are already locked through 2026-09-30; choose a later date',
    });
    expect(tx.organization.update).not.toHaveBeenCalled();
    expect(erp.writeAudit).not.toHaveBeenCalled();
  });

  it('closes the books for the first time', async () => {
    lockedThrough(null);

    await service.close(orgId, actorId, day('2026-10-31'));

    expect(erp.writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({
      oldValues: { booksLockedThrough: null },
      newValues: { booksLockedThrough: '2026-10-31' },
    }));
  });

  it.each([['2026-08-31'], [null]])('reopens back to %s and records it', async (through) => {
    await expect(service.reopen(orgId, actorId, through && day(through) || null))
      .resolves.toEqual({ lockedThrough: through && day(through) });

    expect(tx.organization.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { booksLockedThrough: through && day(through) },
    }));
    expect(erp.writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: 'REOPEN_BOOKS',
      oldValues: { booksLockedThrough: '2026-09-30' },
      newValues: { booksLockedThrough: through },
    }));
  });

  it('only moves the lock back by reopening', async () => {
    await expect(service.reopen(orgId, actorId, day('2026-09-30'))).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'The books are locked through 2026-09-30; choose an earlier date to reopen a period',
    });
    lockedThrough(null);
    await expect(service.reopen(orgId, actorId, null)).rejects.toThrow('The books are not locked');
    expect(tx.organization.update).not.toHaveBeenCalled();
  });

  it('finds the drafts dated after the current lock, through the whole last day of the period', async () => {
    db.finJournal.findMany.mockResolvedValue([{ id: 'journal-1' }]);
    db.finJournal.count.mockResolvedValue(12);
    db.salesInvoice.findMany.mockResolvedValue([]);
    db.salesInvoice.count.mockResolvedValue(0);

    await expect(service.draftsInPeriod(orgId, day('2026-10-31'))).resolves.toEqual({
      journals: { total: 12, data: [{ id: 'journal-1' }] },
      invoices: { total: 0, data: [] },
    });

    const period = { gte: day('2026-10-01'), lt: day('2026-11-01') };
    expect(db.finJournal.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orgId, status: 'DRAFT', date: period },
    }));
    expect(db.salesInvoice.count).toHaveBeenCalledWith({ where: { orgId, status: 'DRAFT', issueDate: period } });
  });

  it('lists the changes of the lock only, with both dates', async () => {
    db.auditLog.findMany.mockResolvedValue([{
      id: 'event-1',
      timestamp: new Date('2026-11-02T09:00:00.000Z'),
      user: { name: 'Example Accountant' },
      oldValues: { booksLockedThrough: null },
      newValues: { booksLockedThrough: '2026-09-30' },
    }]);
    db.auditLog.count.mockResolvedValue(1);

    await expect(service.history(orgId, { page: 1, pageSize: 20 })).resolves.toMatchObject({
      total: 1,
      data: [{
        id: 'event-1',
        changedAt: new Date('2026-11-02T09:00:00.000Z'),
        changedBy: 'Example Accountant',
        from: null,
        to: '2026-09-30',
      }],
    });
    expect(db.auditLog.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        orgId,
        entityType: 'Organization',
        entityId: orgId,
        action: { in: ['CLOSE_BOOKS', 'REOPEN_BOOKS'] },
      },
    }));
  });
});
