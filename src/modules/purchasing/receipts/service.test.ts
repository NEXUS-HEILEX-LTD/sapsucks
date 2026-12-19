import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const inventoryMocks = vi.hoisted(() => ({
  assertInventoryOwnership: vi.fn(),
  applyOnHandDelta: vi.fn(),
}));

const accountingMocks = vi.hoisted(() => ({
  businessDateFor: vi.fn(async () => new Date('2026-11-17T00:00:00.000Z')),
  getAccountsByCode: vi.fn(),
  postJournal: vi.fn(),
  reverseJournal: vi.fn(),
  writeAudit: vi.fn(),
}));

vi.mock('@/modules/inventory/stock/operations', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('@/modules/inventory/stock/operations')
  >();
  return {
    ...actual,
    assertInventoryOwnership: inventoryMocks.assertInventoryOwnership,
    applyOnHandDelta: inventoryMocks.applyOnHandDelta,
  };
});

const mocks = vi.hoisted(() => {
  const tx = {
    purOrder: { findUnique: vi.fn(), update: vi.fn() },
    user: { findFirst: vi.fn() },
    purReceipt: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
    },
    purOrderLine: { update: vi.fn() },
    invProduct: { findMany: vi.fn(), update: vi.fn() },
    invStock: { findMany: vi.fn() },
    invMovement: { findFirst: vi.fn(), aggregate: vi.fn() },
    finJournal: { findUnique: vi.fn() },
  };
  return {
    tx,
    transaction: vi.fn(async (callback: (value: typeof tx) => unknown) =>
      callback(tx)
    ),
  };
});

vi.mock('@/shared/db/client', () => ({
  db: { $transaction: mocks.transaction },
}));

vi.mock('@/modules/finance/posting', () => ({
  getAccountsByCode: accountingMocks.getAccountsByCode,
  postJournal: accountingMocks.postJournal,
  reverseJournal: accountingMocks.reverseJournal,
}));

vi.mock('@/shared/db/erp', () => ({
  businessDateFor: accountingMocks.businessDateFor,
  writeAudit: accountingMocks.writeAudit,
}));

import { ReceiptService } from './service';

const d = (value: number) => new Prisma.Decimal(value);

describe('ReceiptService', () => {
  let service: ReceiptService;
  const order = {
    id: 'po-1',
    orgId: 'org-1',
    orderNumber: 'PO-100',
    warehouseId: 'warehouse-1',
    status: 'SENT',
    lines: [
      {
        id: 'line-1',
        productId: 'product-1',
        quantity: d(5),
        quantityReceived: d(2),
        unitCost: d(8),
        receiptLines: [{ quantityReceived: d(2), unitCost: d(8), accruedValue: d(16) }],
      },
    ],
  };
  const reversibleReceipt = {
    id: 'receipt-1',
    orgId: 'org-1',
    warehouseId: 'warehouse-1',
    createdAt: new Date('2026-01-15T01:00:00Z'),
    reversedAt: null,
    orderStatusBefore: 'SENT',
    order: {
      ...order,
      status: 'RECEIVED',
      lines: [{ ...order.lines[0], quantityReceived: d(5), quantityBilled: d(0) }],
    },
    lines: [
      {
        id: 'receipt-line-1',
        orderLineId: 'line-1',
        productId: 'product-1',
        quantityReceived: d(3),
        unitCost: d(8),
        productCostBefore: d(10),
        productCostAfter: d(9.6842),
        accruedValue: d(24),
        orderLine: {
          ...order.lines[0],
          quantityReceived: d(5),
          quantityBilled: d(0),
          accrualRounding: d(0),
          receiptLines: [
            ...order.lines[0].receiptLines,
            { quantityReceived: d(3), unitCost: d(8), accruedValue: d(24) },
          ],
          billLines: [],
        },
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    service = new ReceiptService();
    mocks.tx.purOrder.findUnique.mockResolvedValue(order);
    mocks.tx.user.findFirst.mockResolvedValue({ id: 'user-1' });
    mocks.tx.purReceipt.create.mockResolvedValue({ id: 'receipt-1' });
    mocks.tx.purOrder.update.mockResolvedValue({ ...order, status: 'RECEIVED' });
    mocks.tx.purReceipt.findUniqueOrThrow.mockResolvedValue({ id: 'receipt-1' });
    mocks.tx.invProduct.findMany.mockResolvedValue([
      { id: 'product-1', cost: d(10) },
    ]);
    mocks.tx.invStock.findMany.mockResolvedValue([
      { productId: 'product-1', quantity: d(16) },
    ]);
    accountingMocks.getAccountsByCode.mockResolvedValue(
      new Map([
        ['1200', { id: 'inventory-account' }],
        ['2200', { id: 'grni-account' }],
      ])
    );
    mocks.tx.invMovement.findFirst.mockResolvedValue(null);
    mocks.tx.invMovement.aggregate.mockResolvedValue({ _sum: { quantity: null } });
  });

  it('values each received line in cents, as a bill for the same lines will', async () => {
    mocks.tx.purOrder.findUnique.mockResolvedValue({
      ...order,
      lines: [
        { id: 'line-1', productId: 'product-1', quantity: d(10), quantityReceived: d(0), unitCost: new Prisma.Decimal('1.3333'), receiptLines: [] },
        { id: 'line-2', productId: 'product-2', quantity: d(10), quantityReceived: d(0), unitCost: new Prisma.Decimal('1.3333'), receiptLines: [] },
      ],
    });
    mocks.tx.invProduct.findMany.mockResolvedValue([
      { id: 'product-1', cost: d(0) },
      { id: 'product-2', cost: d(0) },
    ]);
    mocks.tx.invStock.findMany.mockResolvedValue([]);

    await service.create('org-1', 'user-1', {
      orderId: 'po-1',
      lines: [
        { orderLineId: 'line-1', quantity: 1 },
        { orderLineId: 'line-2', quantity: 1 },
      ],
    });

    // Each line is 1.3333 -> 1.33, so the accrual is 2.66, the same as the two cent-rounded
    // bill lines that will clear it. Rounding the receipt total once gave round(2.6666) = 2.67
    // and left 0.01 in goods received not invoiced.
    const journal = accountingMocks.postJournal.mock.calls[0][1];
    expect(journal.lines[0].debit.toFixed(2)).toBe('2.66');
    expect(journal.lines[1].credit.toFixed(2)).toBe('2.66');
    // Each line keeps its part, for whatever happens to it later.
    expect(mocks.tx.purReceipt.create.mock.calls[0][0].data.lines.create)
      .toMatchObject([{ accruedValue: 1.33 }, { accruedValue: 1.33 }]);
  });

  it('values goods by what the receipts still in effect posted', async () => {
    // Of two receipts of one unit at 0.125 (0.13, then 0.12), only the second is still in effect.
    const unitCost = new Prisma.Decimal('0.125');
    mocks.tx.purOrder.findUnique.mockResolvedValue({
      ...order,
      lines: [{
        ...order.lines[0],
        quantityReceived: d(1),
        unitCost,
        receiptLines: [{ quantityReceived: d(1), unitCost, accruedValue: d(0.12) }],
      }],
    });

    await service.create('org-1', 'user-1', {
      orderId: 'po-1',
      lines: [{ orderLineId: 'line-1', quantity: 1 }],
    });

    // Two units are worth 0.25.
    expect(accountingMocks.postJournal.mock.calls[0][1].lines[0].debit.toFixed(2)).toBe('0.13');
  });

  it('atomically receives stock, updates moving-average cost, accrues GRNI, and closes the PO', async () => {
    const receivedAt = new Date('2026-01-15T00:00:00Z');
    const result = await service.create('org-1', 'user-1', {
      orderId: 'po-1',
      receivedAt,
      lines: [{ orderLineId: 'line-1', quantity: 3 }],
    });

    expect(result).toEqual({
      receipt: { id: 'receipt-1' },
      order: expect.objectContaining({ status: 'RECEIVED' }),
    });
    expect(mocks.tx.purReceipt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId: 'org-1',
        orderId: 'po-1',
        warehouseId: 'warehouse-1',
        receivedBy: 'user-1',
      }),
    });
    expect(mocks.tx.purOrderLine.update).toHaveBeenCalledWith({
      where: { id: 'line-1' },
      data: { quantityReceived: expect.any(Prisma.Decimal) },
    });
    expect(inventoryMocks.applyOnHandDelta).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        orgId: 'org-1',
        warehouseId: 'warehouse-1',
        productId: 'product-1',
        type: 'IN',
      })
    );
    expect(mocks.tx.purOrder.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'RECEIVED' } })
    );
    expect(mocks.tx.invProduct.update).toHaveBeenCalledWith({
      where: { id: 'product-1', orgId: 'org-1' },
      data: { cost: expect.any(Prisma.Decimal) },
    });
    const movingAverage = mocks.tx.invProduct.update.mock.calls[0][0].data.cost;
    expect(movingAverage.toNumber()).toBe(9.6842);
    expect(accountingMocks.getAccountsByCode).toHaveBeenCalledWith(
      mocks.tx,
      'org-1',
      ['1200', '2200']
    );
    expect(accountingMocks.postJournal).toHaveBeenCalledWith(mocks.tx, {
      orgId: 'org-1',
      createdBy: 'user-1',
      date: receivedAt,
      description: 'Receive purchase order PO-100',
      referenceType: 'PURCHASE_RECEIPT',
      referenceId: 'receipt-1',
      lines: [
        {
          accountId: 'inventory-account',
          debit: 24,
          description: 'Inventory received',
        },
        {
          accountId: 'grni-account',
          credit: 24,
          description: 'Goods received not invoiced',
        },
      ],
    });
    expect(accountingMocks.writeAudit).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        entityType: 'PurReceipt',
        entityId: 'receipt-1',
        userId: 'user-1',
      })
    );
  });

  it('rejects overreceipt before any receipt or stock write', async () => {
    await expect(
      service.create('org-1', 'user-1', {
        orderId: 'po-1',
        lines: [{ orderLineId: 'line-1', quantity: 4 }],
      })
    ).rejects.toMatchObject({
      message: expect.stringContaining('Receipt exceeds remaining quantity'),
      code: 'CONFLICT',
    });

    expect(mocks.tx.purReceipt.create).not.toHaveBeenCalled();
    expect(inventoryMocks.applyOnHandDelta).not.toHaveBeenCalled();
  });

  it('rejects a receipt warehouse different from the purchase order', async () => {
    await expect(
      service.create('org-1', 'user-1', {
        orderId: 'po-1',
        warehouseId: 'warehouse-2',
        lines: [{ orderLineId: 'line-1', quantity: 1 }],
      })
    ).rejects.toThrow('Receipt warehouse must match');
  });

  it('reverses the latest unbilled receipt, stock, cost layer, PO state, and journal atomically', async () => {
    mocks.tx.purReceipt.findFirst
      .mockResolvedValueOnce(reversibleReceipt)
      .mockResolvedValueOnce({ id: 'receipt-1' });
    mocks.tx.user.findFirst.mockResolvedValue({ id: 'user-1' });
    mocks.tx.invProduct.findMany.mockResolvedValue([
      { id: 'product-1', cost: d(9.6842) },
    ]);
    mocks.tx.invStock.findMany.mockResolvedValue([
      { productId: 'product-1', quantity: d(19), reserved: d(1) },
    ]);
    mocks.tx.finJournal.findUnique.mockResolvedValue({ id: 'journal-1' });
    mocks.tx.purReceipt.findUniqueOrThrow.mockResolvedValue({
      id: 'receipt-1',
      reversedAt: new Date(),
    });
    mocks.tx.purOrder.update.mockResolvedValue({ ...order, status: 'PARTIAL' });

    const result = await service.reverse(
      'org-1',
      'user-1',
      'receipt-1',
      'Damaged shipment'
    );

    expect(result.order).toEqual(expect.objectContaining({ status: 'PARTIAL' }));
    expect(mocks.tx.purOrder.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'PARTIAL' } })
    );
    expect(mocks.tx.purOrderLine.update).toHaveBeenCalledWith({
      where: { id: 'line-1' },
      data: { quantityReceived: d(2), accrualRounding: d(0) },
    });
    expect(inventoryMocks.applyOnHandDelta).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        productId: 'product-1',
        type: 'OUT',
        reference: expect.objectContaining({
          referenceType: 'PURCHASE_RECEIPT_REVERSAL',
          referenceId: 'receipt-1',
        }),
      })
    );
    expect(mocks.tx.invProduct.update).toHaveBeenCalledWith({
      where: { id: 'product-1', orgId: 'org-1' },
      data: { cost: d(10) },
    });
    expect(accountingMocks.reverseJournal).toHaveBeenCalledWith(
      mocks.tx,
      'org-1',
      'journal-1',
      'user-1',
      'Purchase receipt reversed: Damaged shipment'
    );
    expect(mocks.tx.purReceipt.update).toHaveBeenCalledWith({
      where: { id: 'receipt-1', orgId: 'org-1' },
      data: {
        reversedAt: expect.any(Date),
        reversedBy: 'user-1',
        reversalReason: 'Damaged shipment',
      },
    });
    expect(accountingMocks.writeAudit).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({ action: 'REVERSE', entityId: 'receipt-1' })
    );
  });

  it.each(['APPROVED', 'SENT'])('returns the order to %s once nothing is received any more', async (statusBefore) => {
    // Another receipt began receiving, so it recorded the status before that; it was reversed first.
    const line = reversibleReceipt.lines[0];
    mocks.tx.purReceipt.findFirst
      .mockResolvedValueOnce({
        ...reversibleReceipt,
        orderStatusBefore: 'PARTIAL',
        order: { ...reversibleReceipt.order, status: 'PARTIAL' },
        lines: [{
          ...line,
          orderLine: {
            ...line.orderLine,
            quantityReceived: d(3),
            receiptLines: [{ quantityReceived: d(3), unitCost: d(8), accruedValue: d(24) }],
          },
        }],
      })
      .mockResolvedValueOnce({ id: 'receipt-1' })
      .mockResolvedValueOnce({ orderStatusBefore: statusBefore });
    mocks.tx.invProduct.findMany.mockResolvedValue([{ id: 'product-1', cost: d(9.6842) }]);
    mocks.tx.invStock.findMany.mockResolvedValue([
      { productId: 'product-1', quantity: d(3), reserved: d(0) },
    ]);
    mocks.tx.finJournal.findUnique.mockResolvedValue({ id: 'journal-1' });

    await service.reverse('org-1', 'user-1', 'receipt-1', 'Wrong supplier');

    expect(mocks.tx.purReceipt.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { orgId: 'org-1', orderId: 'po-1', orderStatusBefore: { in: ['APPROVED', 'SENT'] } },
      })
    );
    expect(mocks.tx.purOrder.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: statusBefore } })
    );
  });

  describe('when the goods that remain are all billed', () => {
    const unitCost = new Prisma.Decimal('0.125');
    /** One unit was received at 0.13 and one at 0.12; a bill for one of them took out `cleared`. */
    const receiptOfLastUnit = (cleared: number) => ({
      ...reversibleReceipt,
      order: { ...reversibleReceipt.order, orderNumber: 'PO-100' },
      lines: [{
        ...reversibleReceipt.lines[0],
        quantityReceived: d(1),
        unitCost,
        accruedValue: d(0.12),
        orderLine: {
          ...reversibleReceipt.lines[0].orderLine,
          unitCost,
          quantityReceived: d(2),
          quantityBilled: d(1),
          receiptLines: [
            { quantityReceived: d(1), unitCost, accruedValue: d(0.13) },
            { quantityReceived: d(1), unitCost, accruedValue: d(0.12) },
          ],
          billLines: [{ total: d(0.13), clearedValue: d(cleared) }],
        },
      }],
    });
    const reverse = async (cleared: number) => {
      mocks.tx.purReceipt.findFirst
        .mockResolvedValueOnce(receiptOfLastUnit(cleared))
        .mockResolvedValueOnce({ id: 'receipt-1' });
      mocks.tx.invProduct.findMany.mockResolvedValue([{ id: 'product-1', cost: d(9.6842) }]);
      mocks.tx.invStock.findMany.mockResolvedValue([{ productId: 'product-1', quantity: d(2), reserved: d(0) }]);
      mocks.tx.finJournal.findUnique.mockResolvedValue({ id: 'journal-1' });
      accountingMocks.reverseJournal.mockResolvedValue({ id: 'journal-2', date: new Date('2027-01-05T00:00:00.000Z') });
      accountingMocks.getAccountsByCode.mockResolvedValue(
        new Map([['2200', { id: 'grni-account' }], ['5100', { id: 'rounding-account' }]])
      );
      await service.reverse('org-1', 'user-1', 'receipt-1', 'Damaged');
    };

    it.each([
      [0.12, 'grni-account', 'rounding-account', 0.01],
      [0.14, 'rounding-account', 'grni-account', -0.01],
    ])('settles the cent left in 2200 against 5100 when the bill cleared %d', async (cleared, debited, credited, moved) => {
      await reverse(cleared);

      expect(accountingMocks.postJournal).toHaveBeenCalledTimes(1);
      expect(accountingMocks.postJournal).toHaveBeenCalledWith(mocks.tx, {
        orgId: 'org-1',
        createdBy: 'user-1',
        // The same day as the reversal.
        date: new Date('2027-01-05T00:00:00.000Z'),
        description: 'Purchase rounding difference for PO-100',
        referenceType: 'PURCHASE_RECEIPT_REVERSAL',
        referenceId: 'receipt-1',
        lines: [
          { accountId: debited, debit: 0.01, description: 'Purchase rounding difference' },
          { accountId: credited, credit: 0.01, description: 'Purchase rounding difference' },
        ],
      });
      expect(mocks.tx.purOrderLine.update).toHaveBeenCalledWith({
        where: { id: 'line-1' },
        data: { quantityReceived: d(1), accrualRounding: d(moved) },
      });
    });

    it('posts only the reversal when nothing is left over', async () => {
      await reverse(0.13);

      expect(accountingMocks.reverseJournal).toHaveBeenCalledTimes(1);
      expect(accountingMocks.postJournal).not.toHaveBeenCalled();
    });
  });

  it('refuses to reverse a receipt whose journal is missing, unless it posted nothing', async () => {
    const withValue = (accruedValue: number) => ({
      ...reversibleReceipt,
      lines: [{ ...reversibleReceipt.lines[0], accruedValue: d(accruedValue) }],
    });
    mocks.tx.invProduct.findMany.mockResolvedValue([{ id: 'product-1', cost: d(9.6842) }]);
    mocks.tx.invStock.findMany.mockResolvedValue([{ productId: 'product-1', quantity: d(19), reserved: d(0) }]);
    mocks.tx.finJournal.findUnique.mockResolvedValue(null);
    mocks.tx.purReceipt.findFirst
      .mockResolvedValueOnce(withValue(0.01))
      .mockResolvedValueOnce({ id: 'receipt-1' })
      .mockResolvedValueOnce(withValue(0))
      .mockResolvedValueOnce({ id: 'receipt-1' });

    await expect(service.reverse('org-1', 'user-1', 'receipt-1', 'Damaged')).rejects.toThrow('Receipt journal was not found');
    expect(inventoryMocks.applyOnHandDelta).not.toHaveBeenCalled();
    await expect(service.reverse('org-1', 'user-1', 'receipt-1', 'Damaged')).resolves.toBeDefined();
    expect(accountingMocks.reverseJournal).not.toHaveBeenCalled();
  });

  it('rejects reversal when removing the receipt would touch billed quantity', async () => {
    mocks.tx.purReceipt.findFirst.mockResolvedValue({
      ...reversibleReceipt,
      lines: [
        {
          ...reversibleReceipt.lines[0],
          orderLine: {
            ...reversibleReceipt.lines[0].orderLine,
            quantityBilled: d(3),
          },
        },
      ],
    });
    mocks.tx.user.findFirst.mockResolvedValue({ id: 'user-1' });

    await expect(
      service.reverse('org-1', 'user-1', 'receipt-1', 'Wrong quantity')
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(inventoryMocks.applyOnHandDelta).not.toHaveBeenCalled();
    expect(accountingMocks.reverseJournal).not.toHaveBeenCalled();
  });

  it('rejects reversal when a later moving-average receipt layer exists', async () => {
    mocks.tx.purReceipt.findFirst
      .mockResolvedValueOnce(reversibleReceipt)
      .mockResolvedValueOnce({ id: 'receipt-2' });
    mocks.tx.user.findFirst.mockResolvedValue({ id: 'user-1' });
    mocks.tx.invProduct.findMany.mockResolvedValue([
      { id: 'product-1', cost: d(9.6842) },
    ]);
    mocks.tx.invStock.findMany.mockResolvedValue([
      { productId: 'product-1', quantity: d(19), reserved: d(0) },
    ]);
    mocks.tx.finJournal.findUnique.mockResolvedValue({ id: 'journal-1' });

    await expect(
      service.reverse('org-1', 'user-1', 'receipt-1', 'Wrong receipt')
    ).rejects.toThrow('later receipt cost layer');
    expect(inventoryMocks.applyOnHandDelta).not.toHaveBeenCalled();
  });

  it('rejects reversal after a later valued stock movement', async () => {
    mocks.tx.purReceipt.findFirst
      .mockResolvedValueOnce(reversibleReceipt)
      .mockResolvedValueOnce({ id: 'receipt-1' });
    mocks.tx.user.findFirst.mockResolvedValue({ id: 'user-1' });
    mocks.tx.invProduct.findMany.mockResolvedValue([
      { id: 'product-1', cost: d(9.6842) },
    ]);
    mocks.tx.invStock.findMany.mockResolvedValue([
      { productId: 'product-1', quantity: d(19), reserved: d(0) },
    ]);
    // A later shipment of 2 units that was not reversed.
    mocks.tx.invMovement.findFirst.mockResolvedValue({ id: 'sale-movement' });
    mocks.tx.invMovement.aggregate.mockResolvedValue({ _sum: { quantity: d(-2) } });
    mocks.tx.finJournal.findUnique.mockResolvedValue({ id: 'journal-1' });

    await expect(
      service.reverse('org-1', 'user-1', 'receipt-1', 'Wrong receipt')
    ).rejects.toMatchObject({
      message: 'Later stock movements of this product must be reversed first',
      code: 'CONFLICT',
    });
    expect(inventoryMocks.applyOnHandDelta).not.toHaveBeenCalled();
    expect(accountingMocks.reverseJournal).not.toHaveBeenCalled();
  });

  it('reverses an earlier receipt once the later movements of its product are reversed', async () => {
    mocks.tx.purReceipt.findFirst
      .mockResolvedValueOnce(reversibleReceipt)
      .mockResolvedValueOnce({ id: 'receipt-1' });
    mocks.tx.invProduct.findMany.mockResolvedValue([
      { id: 'product-1', cost: d(9.6842) },
    ]);
    mocks.tx.invStock.findMany.mockResolvedValue([
      { productId: 'product-1', quantity: d(19), reserved: d(0) },
    ]);
    mocks.tx.finJournal.findUnique.mockResolvedValue({ id: 'journal-1' });
    mocks.tx.purReceipt.findUniqueOrThrow.mockResolvedValue({ id: 'receipt-1' });
    // Receipt 2 of the same product came later and was reversed. Its receipt and reversal
    // movements still exist, which used to block this reversal for good, but they net to zero,
    // so restoring receipt 1's cost snapshot is exact again.
    mocks.tx.invMovement.findFirst.mockResolvedValue({ id: 'receipt-2-in' });
    mocks.tx.invMovement.aggregate.mockResolvedValue({ _sum: { quantity: d(0) } });

    await service.reverse('org-1', 'user-1', 'receipt-1', 'Wrong supplier');

    // Valued movements of every warehouse count; transfers only move stock between them.
    expect(mocks.tx.invMovement.aggregate).toHaveBeenCalledWith({
      where: {
        orgId: 'org-1',
        productId: 'product-1',
        createdAt: { gt: reversibleReceipt.createdAt },
        type: { in: ['IN', 'OUT', 'ADJUSTMENT'] },
        NOT: { referenceType: 'PURCHASE_RECEIPT', referenceId: 'receipt-1' },
      },
      _sum: { quantity: true },
    });
    expect(mocks.tx.purOrderLine.update).toHaveBeenCalledWith({
      where: { id: 'line-1' },
      data: { quantityReceived: d(2), accrualRounding: d(0) },
    });
    expect(inventoryMocks.applyOnHandDelta).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({ productId: 'product-1', delta: d(-3), type: 'OUT' })
    );
    expect(mocks.tx.invProduct.update).toHaveBeenCalledWith({
      where: { id: 'product-1', orgId: 'org-1' },
      data: { cost: d(10) },
    });
    expect(accountingMocks.reverseJournal).toHaveBeenCalledWith(
      mocks.tx,
      'org-1',
      'journal-1',
      'user-1',
      'Purchase receipt reversed: Wrong supplier'
    );
  });

  it('dates a receipt without a received date on the organization\'s calendar day', async () => {
    await service.create('org-1', 'user-1', {
      orderId: 'po-1',
      lines: [{ orderLineId: 'line-1', quantity: 1 }],
    });

    expect(mocks.tx.purReceipt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ receivedAt: new Date('2026-11-17T00:00:00.000Z') }),
    });
    expect(accountingMocks.postJournal).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({ date: new Date('2026-11-17T00:00:00.000Z') })
    );
  });
});
