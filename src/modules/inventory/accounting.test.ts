import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const posting = vi.hoisted(() => ({
  getAccountsByCode: vi.fn(),
  postJournal: vi.fn(),
}));

vi.mock('@/modules/finance/posting', () => posting);

import { postInventoryAdjustmentJournal } from './accounting';

const d = (value: number) => new Prisma.Decimal(value);

describe('postInventoryAdjustmentJournal', () => {
  const tx = {} as never;

  beforeEach(() => {
    vi.clearAllMocks();
    posting.getAccountsByCode.mockResolvedValue(
      new Map([
        ['1200', { id: 'inventory-account' }],
        ['5100', { id: 'adjustment-expense-account' }],
      ])
    );
  });

  it('posts gains and losses between inventory and adjustment expense', async () => {
    await postInventoryAdjustmentJournal(tx, {
      orgId: 'org-1',
      actorId: 'user-1',
      referenceId: 'adjustment-1',
      referenceType: 'INVENTORY_ADJUSTMENT',
      description: 'Cycle count',
      values: [
        { delta: d(2), unitCost: d(5) },
        { delta: d(-3), unitCost: d(4) },
      ],
    });

    expect(posting.getAccountsByCode).toHaveBeenCalledWith(
      tx,
      'org-1',
      ['1200', '5100']
    );
    expect(posting.postJournal).toHaveBeenCalledWith(tx, {
      orgId: 'org-1',
      createdBy: 'user-1',
      date: undefined,
      description: 'Cycle count',
      referenceType: 'INVENTORY_ADJUSTMENT',
      referenceId: 'adjustment-1',
      lines: [
        {
          accountId: 'inventory-account',
          debit: 10,
          description: 'Inventory gain',
        },
        {
          accountId: 'inventory-account',
          credit: 12,
          description: 'Inventory loss',
        },
        {
          accountId: 'adjustment-expense-account',
          debit: 12,
          description: 'Inventory adjustment expense',
        },
        {
          accountId: 'adjustment-expense-account',
          credit: 10,
          description: 'Inventory adjustment gain',
        },
      ],
    });
  });

  it('does not create a zero-value journal', async () => {
    await expect(
      postInventoryAdjustmentJournal(tx, {
        orgId: 'org-1',
        actorId: 'user-1',
        referenceId: 'adjustment-1',
        referenceType: 'INVENTORY_ADJUSTMENT',
        description: 'Zero-cost count',
        values: [{ delta: d(2), unitCost: d(0) }],
      })
    ).resolves.toBeNull();

    expect(posting.getAccountsByCode).not.toHaveBeenCalled();
    expect(posting.postJournal).not.toHaveBeenCalled();
  });
});
