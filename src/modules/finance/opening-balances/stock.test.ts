import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const erp = vi.hoisted(() => ({ writeAudits: vi.fn() }));
const posting = vi.hoisted(() => ({
  booksLockedThrough: vi.fn(async () => null),
  getAccountsByCode: vi.fn(async () => new Map([['1200', { id: 'inventory' }]])),
  postJournals: vi.fn(),
  reverseJournals: vi.fn(),
}));
const { tx } = vi.hoisted(() => ({
  tx: {
    organization: { findUniqueOrThrow: vi.fn() },
    finAccount: { findFirst: vi.fn() },
    invProduct: { findMany: vi.fn() },
    invWarehouse: { findMany: vi.fn() },
    invStock: { findMany: vi.fn(), createMany: vi.fn() },
    invMovement: { createMany: vi.fn() },
    invOpeningStock: { findMany: vi.fn(), createManyAndReturn: vi.fn() },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  },
}));
vi.mock('@/shared/db/erp', () => erp);
vi.mock('@/modules/finance/posting', () => posting);
vi.mock('@/shared/db/client', () => ({ db: {} }));

import { enterOpeningStock, openingStockProblems, type OpeningStock } from './stock';

const CUT_OVER = new Date('2026-12-31T00:00:00.000Z');
const actor = { id: 'user-1', orgId: 'org-1' };
const entry = (changes: Partial<OpeningStock> = {}): OpeningStock => ({
  productId: 'lamp', warehouseId: 'main', quantity: 10, unitCost: 2.5, ...changes,
});

/** Finds the rows with the ids that are asked for, as the database does. */
const finds = <T extends { id: string }>(rows: T[]) => async ({ where }: { where: { id: { in: string[] } } }) =>
  rows.filter(({ id }) => where.id.in.includes(id));

beforeEach(() => {
  vi.clearAllMocks();
  tx.organization.findUniqueOrThrow.mockResolvedValue({ openingDate: CUT_OVER });
  tx.finAccount.findFirst.mockResolvedValue({ id: 'opening', code: '3900' });
  tx.invProduct.findMany.mockImplementation(finds([{ id: 'lamp', sku: 'LAMP-01', cost: new Prisma.Decimal(1) }]));
  tx.invWarehouse.findMany.mockImplementation(finds([{ id: 'main', code: 'MAIN' }, { id: 'shop', code: 'SHOP' }]));
  tx.invStock.findMany.mockResolvedValue([]);
  tx.invOpeningStock.findMany.mockResolvedValue([]);
  tx.$queryRaw.mockResolvedValue([]);
});

describe('the rules for opening stock', () => {
  const problems = async (entries: Array<Partial<OpeningStock>>) =>
    (await openingStockProblems(tx as never, 'org-1', entries)).map(({ index, field, message }) => [index, field, message]);

  it.each([
    [{ quantity: 0 }, 'quantity', 'The quantity must be greater than zero'],
    [{ quantity: '-1' }, 'quantity', 'The quantity must be greater than zero'],
    [{ quantity: '1.00001' }, 'quantity', 'The quantity cannot have more than 4 decimals'],
    [{ quantity: 1e12, unitCost: 0 }, 'quantity', 'The quantity is too large'],
    [{ unitCost: '-0.01' }, 'unitCost', 'The unit cost cannot be negative'],
    [{ unitCost: '2.50001' }, 'unitCost', 'The unit cost cannot have more than 4 decimals'],
    // Each is fine alone, but together they are worth more than can be stored.
    [{ quantity: 10_000_000, unitCost: 10_000_000 }, 'unitCost', 'The unit cost is too large'],
  ])('refuses %j', async (changes, field, message) => {
    await expect(problems([entry(), entry(changes)])).resolves.toEqual([[1, field, message]]);
  });

  it('accepts four decimals, and stock that cost nothing', async () => {
    await expect(problems([entry({ quantity: '0.0001', unitCost: '0.0001' }), entry({ unitCost: 0 })])).resolves.toEqual([]);
  });

  it('explains why a product with other movements is refused, and says it once', async () => {
    tx.$queryRaw.mockResolvedValue([{ productId: 'lamp' }]);
    tx.invOpeningStock.findMany.mockResolvedValue([{ productId: 'lamp', warehouseId: 'main' }]);

    await expect(problems([entry()])).resolves.toEqual([[0, 'productId',
      'LAMP-01 already has stock movements here, and its quantity and cost come from them. ' +
        'Opening stock has to be the first thing entered for a product; use a stock adjustment to correct its quantity instead',
    ]]);
  });

  it('refuses a second entry for the same warehouse only', async () => {
    tx.invOpeningStock.findMany.mockResolvedValue([{ productId: 'lamp', warehouseId: 'main' }]);

    await expect(problems([entry(), entry({ warehouseId: 'shop' }), { productId: 'lamp' }])).resolves.toEqual([
      [0, 'productId', 'Opening stock of LAMP-01 has already been entered for this warehouse'],
    ]);
  });
});

describe('entering opening stock', () => {
  it('debits inventory and credits opening balances with the value of each entry, if it has any', async () => {
    tx.invOpeningStock.createManyAndReturn.mockResolvedValue([
      { id: 'entry-2', productId: 'lamp', warehouseId: 'shop' }, { id: 'entry-1', productId: 'lamp', warehouseId: 'main' },
    ]);

    await expect(enterOpeningStock(tx as never, actor, [entry({ quantity: 3, unitCost: '0.335' }), entry({ warehouseId: 'shop', unitCost: 0 })]))
      .resolves.toEqual(['entry-1', 'entry-2']);

    expect(tx.invOpeningStock.createManyAndReturn.mock.calls[0][0].data).toEqual([
      { orgId: 'org-1', productId: 'lamp', warehouseId: 'main', openingDate: CUT_OVER, quantity: 3, unitCost: 0.335, value: 1.01, costBefore: 1 },
      { orgId: 'org-1', productId: 'lamp', warehouseId: 'shop', openingDate: CUT_OVER, quantity: 10, unitCost: 0, value: 0, costBefore: 1 },
    ]);
    expect(posting.postJournals).toHaveBeenCalledWith(tx, {
      orgId: 'org-1',
      createdBy: 'user-1',
      date: CUT_OVER,
      journals: [{
        description: 'Opening balance: 3 LAMP-01 in MAIN',
        referenceType: 'OPENING_INVENTORY',
        referenceId: 'entry-1',
        lines: [
          { accountId: 'inventory', debit: 1.01, description: 'Inventory' },
          { accountId: 'opening', credit: 1.01, description: 'Opening balance' },
        ],
      }],
    });
  });

  it('remembers the cost from before the first opening stock of a product', async () => {
    tx.invOpeningStock.findMany.mockResolvedValue([{ productId: 'lamp', warehouseId: 'shop', costBefore: new Prisma.Decimal('0.75') }]);
    tx.invOpeningStock.createManyAndReturn.mockResolvedValue([{ id: 'entry-1', productId: 'lamp', warehouseId: 'main' }]);

    await enterOpeningStock(tx as never, actor, [entry()]);

    expect(tx.invOpeningStock.createManyAndReturn.mock.calls[0][0].data[0].costBefore.toString()).toBe('0.75');
  });

  it.each([
    ['Product not found', { productId: 'other' }],
    ['Warehouse not found', { warehouseId: 'other' }],
  ])('refuses records that are inactive, deleted or of another organization: %s', async (message, changes) => {
    await expect(enterOpeningStock(tx as never, actor, [entry(), entry(changes)])).rejects.toMatchObject({ code: 'NOT_FOUND', message });

    for (const table of [tx.invProduct, tx.invWarehouse].slice(0, message === 'Product not found' ? 1 : 2)) {
      expect(table.findMany.mock.calls[0][0].where).toMatchObject({ orgId: 'org-1', isActive: true, deletedAt: null });
    }
    expect(tx.invOpeningStock.createManyAndReturn).not.toHaveBeenCalled();
  });
});
