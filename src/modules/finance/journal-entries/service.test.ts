import { describe, it, expect, vi, beforeEach } from 'vitest';
import { JournalEntryService } from './service';

vi.mock('@/shared/db/client', () => ({
  db: {
    finJournalEntry: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
    finJournalLine: {
      createMany: vi.fn(),
    },
    $transaction: vi.fn((callback) => callback({
      finJournalEntry: {
        create: vi.fn(),
        update: vi.fn(),
      },
      finJournalLine: {
        createMany: vi.fn(),
      },
    })),
  },
}));

import { db } from '@/shared/db/client';

describe('JournalEntryService', () => {
  let service: JournalEntryService;
  const orgId = 'org-123';

  beforeEach(() => {
    service = new JournalEntryService();
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('creates a journal entry with balanced lines', async () => {
      const input = {
        date: new Date('2024-12-01'),
        description: 'Cash sale',
        lines: [
          { accountId: 'acc-cash', debit: 1000, credit: 0 },
          { accountId: 'acc-revenue', debit: 0, credit: 1000 },
        ],
      };

      const mockEntry = {
        id: 'je-1',
        orgId,
        entryNumber: 'JE-0001',
        status: 'DRAFT',
        ...input,
      };

      vi.mocked(db.$transaction).mockImplementation(async (callback: any) => {
        return mockEntry;
      });

      const result = await service.create(orgId, input);

      expect(result.entryNumber).toBe('JE-0001');
      expect(result.status).toBe('DRAFT');
    });

    it('throws error for unbalanced entry', async () => {
      const input = {
        date: new Date('2024-12-01'),
        description: 'Unbalanced entry',
        lines: [
          { accountId: 'acc-cash', debit: 1000, credit: 0 },
          { accountId: 'acc-revenue', debit: 0, credit: 500 }, // Unbalanced!
        ],
      };

      await expect(service.create(orgId, input)).rejects.toThrow('Entry must be balanced');
    });

    it('throws error for entries with no lines', async () => {
      const input = {
        date: new Date('2024-12-01'),
        description: 'Empty entry',
        lines: [],
      };

      await expect(service.create(orgId, input)).rejects.toThrow('At least two lines required');
    });
  });

  describe('getById', () => {
    it('returns journal entry with lines', async () => {
      const mockEntry = {
        id: 'je-1',
        entryNumber: 'JE-0001',
        lines: [
          { accountId: 'acc-cash', debit: 1000, credit: 0 },
          { accountId: 'acc-revenue', debit: 0, credit: 1000 },
        ],
      };

      vi.mocked(db.finJournalEntry.findUnique).mockResolvedValue(mockEntry as any);

      const result = await service.getById(orgId, 'je-1');

      expect(result?.entryNumber).toBe('JE-0001');
      expect(db.finJournalEntry.findUnique).toHaveBeenCalledWith({
        where: { id: 'je-1', orgId },
        include: { lines: { include: { account: true } } },
      });
    });
  });

  describe('getByNumber', () => {
    it('returns journal entry by number', async () => {
      const mockEntry = {
        id: 'je-1',
        entryNumber: 'JE-0001',
      };

      vi.mocked(db.finJournalEntry.findUnique).mockResolvedValue(mockEntry as any);

      const result = await service.getByNumber(orgId, 'JE-0001');

      expect(result?.entryNumber).toBe('JE-0001');
    });
  });

  describe('list', () => {
    it('returns paginated journal entries', async () => {
      const mockEntries = [
        { id: 'je-1', entryNumber: 'JE-0001' },
        { id: 'je-2', entryNumber: 'JE-0002' },
      ];

      vi.mocked(db.finJournalEntry.findMany).mockResolvedValue(mockEntries as any);
      vi.mocked(db.finJournalEntry.count).mockResolvedValue(2);

      const result = await service.list(orgId, { page: 1, pageSize: 20 });

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it('filters by status', async () => {
      vi.mocked(db.finJournalEntry.findMany).mockResolvedValue([]);
      vi.mocked(db.finJournalEntry.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, status: 'POSTED' });

      expect(db.finJournalEntry.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: 'POSTED' }),
        })
      );
    });

    it('filters by date range', async () => {
      vi.mocked(db.finJournalEntry.findMany).mockResolvedValue([]);
      vi.mocked(db.finJournalEntry.count).mockResolvedValue(0);

      const fromDate = new Date('2024-01-01');
      const toDate = new Date('2024-12-31');

      await service.list(orgId, { page: 1, pageSize: 20, fromDate, toDate });

      expect(db.finJournalEntry.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            date: { gte: fromDate, lte: toDate },
          }),
        })
      );
    });
  });

  describe('post', () => {
    it('changes status to POSTED', async () => {
      const mockPosted = {
        id: 'je-1',
        status: 'POSTED',
        postedAt: new Date(),
      };

      vi.mocked(db.finJournalEntry.update).mockResolvedValue(mockPosted as any);

      const result = await service.post(orgId, 'je-1');

      expect(result.status).toBe('POSTED');
      expect(db.finJournalEntry.update).toHaveBeenCalledWith({
        where: { id: 'je-1', orgId },
        data: { status: 'POSTED', postedAt: expect.any(Date) },
      });
    });
  });

  describe('void', () => {
    it('changes status to VOIDED', async () => {
      const mockVoided = {
        id: 'je-1',
        status: 'VOIDED',
        voidedAt: new Date(),
      };

      vi.mocked(db.finJournalEntry.update).mockResolvedValue(mockVoided as any);

      const result = await service.void(orgId, 'je-1', 'Error in entry');

      expect(result.status).toBe('VOIDED');
      expect(db.finJournalEntry.update).toHaveBeenCalledWith({
        where: { id: 'je-1', orgId },
        data: {
          status: 'VOIDED',
          voidedAt: expect.any(Date),
          voidReason: 'Error in entry',
        },
      });
    });
  });
});
