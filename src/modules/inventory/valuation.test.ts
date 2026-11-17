import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { tx } = vi.hoisted(() => ({
  tx: {
    finAccount: { findFirst: vi.fn() },
    finJournalLine: { aggregate: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
const posting = vi.hoisted(() => ({
  getAccountsByCode: vi.fn(async () => new Map([['1200', { id: 'inventory' }], ['5100', { id: 'adjustments' }]])),
  postJournal: vi.fn(async () => ({ id: 'journal-1', journalNumber: 'JE-000001' })),
}));
vi.mock('@/shared/db/client', () => ({
  db: { $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)) },
}));
vi.mock('@/modules/finance/posting', () => posting);
vi.mock('@/shared/db/erp', () => ({ writeAudit: vi.fn() }));

import { INVENTORY_POSTING_TYPES, revalueInventory } from './valuation';

function valuation(debit: number, credit: number, stockValue: number) {
  tx.finAccount.findFirst.mockResolvedValue({ id: 'inventory' });
  tx.finJournalLine.aggregate.mockResolvedValue({
    _sum: { debit: new Prisma.Decimal(debit), credit: new Prisma.Decimal(credit) },
  });
  tx.$queryRaw.mockResolvedValue([{ value: new Prisma.Decimal(stockValue) }]);
}

describe('inventory valuation adjustment', () => {
  beforeEach(() => vi.clearAllMocks());

  it('revalues inventory up to its moving-average value against inventory adjustments', async () => {
    valuation(19999.98, 0, 20000.004);

    const result = await revalueInventory('org-a', 'user-a');

    expect(result.adjustment.toFixed(2)).toBe('0.02');
    expect(posting.postJournal).toHaveBeenCalledWith(tx, expect.objectContaining({
      referenceType: 'INVENTORY_REVALUATION',
      lines: [
        { accountId: 'inventory', debit: new Prisma.Decimal('0.02'), description: 'Inventory revalued up' },
        { accountId: 'adjustments', credit: new Prisma.Decimal('0.02'), description: 'Inventory valuation gain' },
      ],
    }));
    // Only inventory postings (and their reversals) count as posted stock values.
    expect(tx.finJournalLine.aggregate).toHaveBeenCalledWith({
      where: {
        accountId: 'inventory',
        journal: {
          orgId: 'org-a',
          status: { in: ['POSTED', 'REVERSED'] },
          OR: [
            { referenceType: { in: INVENTORY_POSTING_TYPES } },
            { reversalOf: { referenceType: { in: INVENTORY_POSTING_TYPES } } },
          ],
        },
      },
      _sum: { debit: true, credit: true },
    });
  });

  it('refuses to post when there is no drift', async () => {
    valuation(10, 6.67, 3.33);

    await expect(revalueInventory('org-a', 'user-a')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(posting.postJournal).not.toHaveBeenCalled();
  });
});
