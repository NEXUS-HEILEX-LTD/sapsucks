import { beforeEach, describe, expect, it, vi } from 'vitest';

const posting = vi.hoisted(() => ({ postJournal: vi.fn(), reverseJournal: vi.fn() }));
const { tx, writeAudit } = vi.hoisted(() => ({
  tx: { finJournal: { findFirst: vi.fn(), update: vi.fn() } },
  writeAudit: vi.fn(),
}));

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    finJournal: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  },
}));

vi.mock('@/shared/db/erp', () => ({ writeAudit }));
vi.mock('@/modules/finance/posting', () => posting);

import { db } from '@/shared/db/client';
import { JournalEntryService } from './service';

describe('JournalEntryService', () => {
  const orgId = 'org-a';
  const actorId = 'user-a';
  let service: JournalEntryService;

  beforeEach(() => {
    service = new JournalEntryService();
    vi.clearAllMocks();
  });

  it('delegates draft creation to the canonical posting engine', async () => {
    const date = new Date('2026-08-27T00:00:00.000Z');
    const input = {
      date,
      description: 'Accrual',
      referenceType: 'MANUAL',
      referenceId: 'source-1',
      lines: [
        { accountId: 'expense', debit: 100 },
        { accountId: 'payable', credit: 100 },
      ],
    };
    posting.postJournal.mockResolvedValue({ id: 'journal-1', status: 'DRAFT' });

    const result = await service.create(orgId, actorId, input);

    expect(result).toMatchObject({ id: 'journal-1', status: 'DRAFT' });
    expect(posting.postJournal).toHaveBeenCalledWith(tx, {
      orgId,
      createdBy: actorId,
      date,
      description: 'Accrual',
      referenceType: 'MANUAL',
      referenceId: 'source-1',
      status: 'DRAFT',
      lines: input.lines,
    });
  });

  it.each(['PURCHASE_RECEIPT', 'OPENING_INVENTORY'])(
    'blocks manual creation with the domain-owned %s reference',
    async (referenceType) => {
      await expect(
        service.create(orgId, actorId, {
          date: new Date('2026-08-27T00:00:00.000Z'),
          description: 'Spoofed operational journal',
          referenceType,
          referenceId: 'owned-reference',
          lines: [
            { accountId: 'inventory', debit: 100 },
            { accountId: 'offset', credit: 100 },
          ],
        })
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(posting.postJournal).not.toHaveBeenCalled();
    }
  );

  it('does not disclose a journal from another tenant', async () => {
    vi.mocked(db.finJournal.findFirst).mockResolvedValue(null);

    await expect(service.getById(orgId, 'journal-from-org-b')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.finJournal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'journal-from-org-b', orgId } })
    );
  });

  it('uses the tenant compound key for journal-number lookup', async () => {
    vi.mocked(db.finJournal.findUnique).mockResolvedValue({ id: 'journal-1' } as never);

    await service.getByNumber(orgId, 'JE-000001');

    expect(db.finJournal.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId_journalNumber: { orgId, journalNumber: 'JE-000001' } } })
    );
  });

  it('builds tenant-scoped account, date, status, and search filters', async () => {
    vi.mocked(db.finJournal.findMany).mockResolvedValue([]);
    vi.mocked(db.finJournal.count).mockResolvedValue(31);
    const fromDate = new Date('2026-01-01');
    const toDate = new Date('2026-06-30');

    const result = await service.list(orgId, {
      page: 2,
      pageSize: 25,
      status: 'POSTED',
      accountId: 'account-1',
      fromDate,
      toDate,
      search: 'accrual',
    });

    expect(db.finJournal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId,
          status: 'POSTED',
          lines: { some: { accountId: 'account-1' } },
          date: { gte: fromDate, lte: toDate },
        }),
        skip: 25,
        take: 25,
      })
    );
    expect(result.totalPages).toBe(2);
  });

  it('posts only a tenant-owned draft and audits the transition', async () => {
    tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1', status: 'DRAFT', lines: [{ id: 'line-1' }] });
    tx.finJournal.update.mockResolvedValue({ id: 'journal-1', status: 'POSTED' });

    await service.post(orgId, 'journal-1', actorId);

    expect(tx.finJournal.findFirst).toHaveBeenCalledWith({
      where: { id: 'journal-1', orgId },
      include: { lines: true },
    });
    expect(tx.finJournal.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'POSTED', postedAt: expect.any(Date) } })
    );
    expect(writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'POST', entityId: 'journal-1', userId: actorId })
    );
  });

  it('refuses to post an already posted journal', async () => {
    tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1', status: 'POSTED', lines: [] });

    await expect(service.post(orgId, 'journal-1', actorId)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(tx.finJournal.update).not.toHaveBeenCalled();
  });

  it('delegates reversal with tenant, actor, and reason intact', async () => {
    tx.finJournal.findFirst.mockResolvedValue({ referenceType: 'MANUAL' });
    posting.reverseJournal.mockResolvedValue({ id: 'journal-reversal' });

    const result = await service.reverse(orgId, 'journal-1', 'Duplicate entry', actorId);

    expect(result).toEqual({ id: 'journal-reversal' });
    expect(posting.reverseJournal).toHaveBeenCalledWith(
      tx,
      orgId,
      'journal-1',
      actorId,
      'Duplicate entry'
    );
  });

  it.each([
    'PURCHASE_RECEIPT',
    'INVENTORY_ADJUSTMENT',
    'OPENING_INVENTORY',
    'STOCK_ADJUSTMENT',
  ])(
    'blocks direct reversal of %s journals',
    async (referenceType) => {
      tx.finJournal.findFirst.mockResolvedValue({ referenceType });

      await expect(
        service.reverse(orgId, 'journal-1', 'Bypass domain workflow', actorId)
      ).rejects.toMatchObject({ code: 'CONFLICT' });

      expect(posting.reverseJournal).not.toHaveBeenCalled();
    }
  );
});
