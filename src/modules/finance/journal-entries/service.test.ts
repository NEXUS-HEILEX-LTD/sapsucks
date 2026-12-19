import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const posting = vi.hoisted(() => ({ assertBooksOpen: vi.fn(), postJournal: vi.fn(), reverseJournal: vi.fn() }));
const { tx, writeAudit, assertAccounts } = vi.hoisted(() => ({
  tx: {
    finJournal: {
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    finJournalLine: { deleteMany: vi.fn(), createMany: vi.fn() },
    finAccount: {
      findMany: vi.fn(async (): Promise<Array<{ code: string; name: string }>> => []),
      findFirst: vi.fn(async (): Promise<{ code: string; name: string } | null> => null),
    },
  },
  writeAudit: vi.fn(),
  assertAccounts: vi.fn(),
}));

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    finJournal: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  },
}));

vi.mock('@/shared/db/erp', () => ({ writeAudit, assertAccounts }));
vi.mock('@/modules/finance/posting', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/modules/finance/posting')>()),
  ...posting,
}));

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

  it('says which listed journals can be reversed by hand', async () => {
    const journal = (id: string, fields: object) => ({ id, status: 'POSTED', referenceType: null, reversalOf: null, ...fields });
    vi.mocked(db.finJournal.findMany).mockResolvedValue([
      journal('manual', {}),
      journal('own reference', { referenceType: 'LEASE' }),
      journal('reversal of manual', { referenceType: 'JOURNAL_REVERSAL', reversalOf: { referenceType: null } }),
      journal('draft', { status: 'DRAFT' }),
      journal('already reversed', { status: 'REVERSED' }),
      journal('invoice', { referenceType: 'SALES_INVOICE' }),
      journal('reversal of invoice', { referenceType: 'JOURNAL_REVERSAL', reversalOf: { referenceType: 'SALES_INVOICE' } }),
    ] as never);
    vi.mocked(db.finJournal.count).mockResolvedValue(7);

    const { data } = await service.list(orgId, { page: 1, pageSize: 20 });

    expect(data.filter((row) => row.reversible).map((row) => row.id)).toEqual(['manual', 'own reference', 'reversal of manual']);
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

  const savedDraft = {
    id: 'journal-1',
    status: 'DRAFT',
    date: new Date('2026-11-02T00:00:00.000Z'),
    updatedAt: new Date('2026-11-03T10:00:00.000Z'),
    lines: [{ id: 'line-1' }],
  };

  it('posts only a tenant-owned draft and audits the transition', async () => {
    tx.finJournal.findFirst.mockResolvedValue(savedDraft);
    tx.finJournal.findUniqueOrThrow.mockResolvedValue({ id: 'journal-1', status: 'POSTED' });

    await expect(service.post(orgId, 'journal-1', actorId)).resolves.toMatchObject({ status: 'POSTED' });

    expect(tx.finJournal.findFirst).toHaveBeenCalledWith({
      where: { id: 'journal-1', orgId },
      include: { lines: true },
    });
    expect(tx.finJournal.updateMany).toHaveBeenCalledWith({
      where: { id: 'journal-1', orgId, status: 'DRAFT', updatedAt: savedDraft.updatedAt },
      data: { status: 'POSTED', postedAt: expect.any(Date) },
    });
    expect(writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'POST', entityId: 'journal-1', userId: actorId })
    );
  });

  it('refuses to post an already posted journal', async () => {
    tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1', status: 'POSTED', lines: [] });

    await expect(service.post(orgId, 'journal-1', actorId)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(tx.finJournal.updateMany).not.toHaveBeenCalled();
  });

  it('refuses to post a draft dated in a locked period', async () => {
    tx.finJournal.findFirst.mockResolvedValue(savedDraft);
    posting.assertBooksOpen.mockRejectedValueOnce(new Error('The books are locked'));

    await expect(service.post(orgId, 'journal-1', actorId)).rejects.toThrow('The books are locked');

    expect(posting.assertBooksOpen).toHaveBeenCalledWith(tx, orgId, savedDraft.date, 'Change the date of the draft');
    expect(tx.finJournal.updateMany).not.toHaveBeenCalled();
  });

  it('does not post a draft that changed after it was checked', async () => {
    // For example: another user gave it a date in a locked period.
    tx.finJournal.findFirst.mockResolvedValue(savedDraft);
    tx.finJournal.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.post(orgId, 'journal-1', actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'This draft changed while it was being posted; check it and try again',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  describe('draft editing', () => {
    const draft = {
      id: 'journal-1',
      orgId,
      status: 'DRAFT',
      journalNumber: 'JE-000001',
      referenceType: null,
      referenceId: null,
      date: new Date('2026-08-27T00:00:00.000Z'),
      totalDebits: new Prisma.Decimal(100),
    };

    it('replaces the lines of a draft and its header totals together', async () => {
      tx.finJournal.findFirst.mockResolvedValue(draft);
      tx.finJournal.findUniqueOrThrow.mockResolvedValue({ ...draft, totalDebits: new Prisma.Decimal(175.5) });

      await service.update(orgId, 'journal-1', actorId, {
        description: 'Corrected',
        lines: [
          { accountId: 'cash', debit: 150 },
          { accountId: 'expense', debit: 25.5 },
          { accountId: 'equity', credit: 175.5 },
        ],
      });

      expect(assertAccounts).toHaveBeenCalledWith(tx, orgId, ['cash', 'expense', 'equity']);
      expect(tx.finJournalLine.deleteMany).toHaveBeenCalledWith({ where: { journalId: 'journal-1' } });
      expect(tx.finJournalLine.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ journalId: 'journal-1', lineNumber: 1, accountId: 'cash', debit: 150, credit: 0 }),
          expect.objectContaining({ lineNumber: 2, accountId: 'expense', debit: 25.5 }),
          expect.objectContaining({ lineNumber: 3, accountId: 'equity', debit: 0, credit: 175.5 }),
        ],
      });
      // The header is written only while the journal is still a draft, before its lines change.
      expect(tx.finJournal.updateMany).toHaveBeenCalledWith({
        where: { id: 'journal-1', orgId, status: 'DRAFT' },
        data: expect.objectContaining({ description: 'Corrected', totalDebits: 175.5, totalCredits: 175.5 }),
      });
      expect(tx.finJournal.updateMany.mock.invocationCallOrder[0])
        .toBeLessThan(tx.finJournalLine.deleteMany.mock.invocationCallOrder[0]);
      expect(writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'UPDATE', entityId: 'journal-1' }));
    });

    it('rejects unbalanced replacement lines before touching the database', async () => {
      await expect(service.update(orgId, 'journal-1', actorId, {
        lines: [{ accountId: 'cash', debit: 1 }, { accountId: 'equity', credit: 2 }],
      })).rejects.toThrow('must balance');
      expect(tx.finJournal.findFirst).not.toHaveBeenCalled();
    });

    it.each(['POSTED', 'REVERSED'])('never edits or deletes a %s journal', async (status) => {
      tx.finJournal.findFirst.mockResolvedValue({ ...draft, status });

      await expect(service.update(orgId, 'journal-1', actorId, { description: 'x' })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      await expect(service.delete(orgId, 'journal-1', actorId)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(tx.finJournal.updateMany).not.toHaveBeenCalled();
      expect(tx.finJournal.deleteMany).not.toHaveBeenCalled();
    });

    it('keeps the reference type and ID paired and unreserved', async () => {
      tx.finJournal.findFirst.mockResolvedValue(draft);

      await expect(service.update(orgId, 'journal-1', actorId, { referenceType: 'MANUAL' })).rejects.toThrow(
        'must be provided together'
      );
      await expect(
        service.update(orgId, 'journal-1', actorId, { referenceType: 'sales_invoice', referenceId: 'x' })
      ).rejects.toThrow('reserved');
    });

    it('deletes a draft and records it', async () => {
      tx.finJournal.findFirst.mockResolvedValue(draft);

      await service.delete(orgId, 'journal-1', actorId);

      expect(tx.finJournal.deleteMany).toHaveBeenCalledWith({ where: { id: 'journal-1', orgId, status: 'DRAFT' } });
      expect(writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({
        action: 'DELETE',
        oldValues: expect.objectContaining({ journalNumber: 'JE-000001' }),
      }));
    });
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

  describe('control accounts', () => {
    const receivables = [{ code: '1100', name: 'Accounts Receivable' }];

    it('refuses a manual journal that posts to a control account', async () => {
      tx.finAccount.findMany.mockResolvedValueOnce(receivables);

      await expect(service.create(orgId, actorId, {
        date: new Date('2026-08-27T00:00:00.000Z'),
        description: 'Write off',
        lines: [
          { accountId: 'expense', debit: 10 },
          { accountId: 'receivables', credit: 10 },
        ],
      })).rejects.toThrow(
        '1100 Accounts Receivable is a control account; post to it through invoices, credit notes, write-offs and customer payments, not a manual journal'
      );
      expect(tx.finAccount.findMany).toHaveBeenCalledWith({
        where: { orgId, id: { in: ['expense', 'receivables'] }, code: { in: ['1100', '1200', '2000'] } },
        select: { code: true, name: true },
        orderBy: { code: 'asc' },
      });
      expect(posting.postJournal).not.toHaveBeenCalled();
    });

    it('checks replacement lines of a draft', async () => {
      tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1', status: 'DRAFT', referenceType: null, referenceId: null });
      tx.finAccount.findMany.mockResolvedValueOnce([{ code: '2000', name: 'Accounts Payable' }]);

      await expect(service.update(orgId, 'journal-1', actorId, {
        lines: [{ accountId: 'payables', debit: 5 }, { accountId: 'cash', credit: 5 }],
      })).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(tx.finJournalLine.deleteMany).not.toHaveBeenCalled();
    });

    it('re-checks a draft saved earlier when it is posted', async () => {
      tx.finJournal.findFirst.mockResolvedValue({
        id: 'journal-1',
        orgId,
        status: 'DRAFT',
        lines: [{ accountId: 'inventory' }, { accountId: 'equity' }],
      });
      tx.finAccount.findMany.mockResolvedValueOnce([{ code: '1200', name: 'Inventory' }]);

      await expect(service.post(orgId, 'journal-1', actorId)).rejects.toThrow('1200 Inventory is a control account');
      expect(tx.finJournal.updateMany).not.toHaveBeenCalled();
    });
  });

  it('does not post a draft whose account was deactivated after it was saved', async () => {
    tx.finJournal.findFirst.mockResolvedValue({
      id: 'journal-1',
      orgId,
      status: 'DRAFT',
      lines: [{ accountId: 'misc' }, { accountId: 'cash' }],
    });
    tx.finAccount.findFirst.mockResolvedValueOnce({ code: '6100', name: 'Misc' });

    await expect(service.post(orgId, 'journal-1', actorId)).rejects.toThrow(
      'Account 6100 Misc is inactive; reactivate it or edit the draft before posting'
    );
    expect(tx.finAccount.findFirst).toHaveBeenCalledWith({
      where: { orgId, id: { in: ['misc', 'cash'] }, isActive: false },
      select: { code: true, name: true },
    });
    expect(tx.finJournal.updateMany).not.toHaveBeenCalled();
  });

  it('refuses to edit or delete a journal posted after it was read', async () => {
    tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1', orgId, status: 'DRAFT', totalDebits: new Prisma.Decimal(1), date: new Date() });
    tx.finJournal.updateMany.mockResolvedValueOnce({ count: 0 });
    tx.finJournal.deleteMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.update(orgId, 'journal-1', actorId, {
      lines: [{ accountId: 'cash', debit: 1 }, { accountId: 'equity', credit: 1 }],
    })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Only draft journals can be edited' });
    expect(tx.finJournalLine.deleteMany).not.toHaveBeenCalled();
    await expect(service.delete(orgId, 'journal-1', actorId)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each(['journal_reversal', 'INVENTORY_REVALUATION', 'sales_order'])(
    'reserves the system reference type %s for business workflows',
    async (referenceType) => {
      tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1', orgId, status: 'DRAFT', totalDebits: new Prisma.Decimal(1), date: new Date() });

      await expect(service.update(orgId, 'journal-1', actorId, { referenceType, referenceId: 'target' }))
        .rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('reserved') });
    }
  );

  it('does not post a draft saved with a reserved reference type', async () => {
    tx.finJournal.findFirst.mockResolvedValue({
      id: 'journal-1', orgId, status: 'DRAFT', referenceType: 'JOURNAL_REVERSAL', lines: [{ accountId: 'cash' }],
    });

    await expect(service.post(orgId, 'journal-1', actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('reserved'),
    });
  });
});
