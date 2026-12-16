import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const helpers = vi.hoisted(() => ({
  assertBaseCurrency: vi.fn(),
  assertCustomer: vi.fn(),
  assertProducts: vi.fn(),
  assertWarehouse: vi.fn(),
  nextDocumentNumber: vi.fn(),
  writeAudit: vi.fn(),
}));

const posting = vi.hoisted(() => ({
  getAccountsByCode: vi.fn(),
  postJournal: vi.fn(),
  reverseJournal: vi.fn(),
}));

const inventory = vi.hoisted(() => ({
  applyOnHandDelta: vi.fn(),
}));

const { tx } = vi.hoisted(() => ({
  tx: {
    salesOrder: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    salesOrderLine: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
    },
    salesQuote: { findFirst: vi.fn(), updateMany: vi.fn() },
    invProduct: { findMany: vi.fn(), update: vi.fn() },
    invStock: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    invMovement: { create: vi.fn() },
    finJournal: { findMany: vi.fn() },
    organization: { findUnique: vi.fn(async () => ({ settings: { taxRate: 0 } })) },
    invWarehouse: { findFirst: vi.fn() },
  },
}));

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    salesOrder: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
    salesQuote: { findFirst: vi.fn() },
    invWarehouse: { findFirst: vi.fn() },
    organization: { findUnique: vi.fn(async () => ({ settings: {} })) },
  },
}));

vi.mock('@/shared/db/erp', () => helpers);
vi.mock('@/modules/finance/posting', () => posting);
vi.mock('@/modules/inventory/stock/operations', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/modules/inventory/stock/operations')>();
  return { ...original, applyOnHandDelta: inventory.applyOnHandDelta };
});

import { db } from '@/shared/db/client';
import { OrderService } from './service';
import { prismaDecimals } from '@/test/decimals';

describe('OrderService', () => {
  const orgId = 'org-a';
  const actorId = 'user-a';
  let service: OrderService;

  beforeEach(() => {
    service = new OrderService();
    vi.clearAllMocks();
    helpers.assertBaseCurrency.mockResolvedValue('USD');
    helpers.nextDocumentNumber.mockResolvedValue('SO-000007');
    posting.getAccountsByCode.mockResolvedValue(prismaDecimals(
      new Map([
        ['1200', { id: 'inventory-account' }],
        ['5000', { id: 'cogs-account' }],
      ])
    ));
    tx.finJournal.findMany.mockResolvedValue([]);
    tx.invStock.findMany.mockResolvedValue([]);
    tx.invProduct.update.mockResolvedValue({});
  });

  it('creates a validated order with discounted and taxed totals in one transaction', async () => {
    tx.salesOrder.create.mockResolvedValue(prismaDecimals({ id: 'order-1', orderNumber: 'SO-000007', total: 194.4 }));

    await service.create(
      orgId,
      {
        customerId: 'customer-1',
        warehouseId: 'warehouse-1',
        taxRate: 8,
        lines: [{ productId: 'product-1', quantity: 2, unitPrice: 100, discount: 10 }],
      },
      actorId
    );

    expect(helpers.assertCustomer).toHaveBeenCalledWith(tx, orgId, 'customer-1');
    expect(helpers.assertProducts).toHaveBeenCalledWith(tx, orgId, ['product-1']);
    expect(helpers.assertWarehouse).toHaveBeenCalledWith(tx, orgId, 'warehouse-1');
    expect(tx.salesOrder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId,
        orderNumber: 'SO-000007',
        subtotal: 180,
        taxAmount: 14.4,
        total: 194.4,
      }),
      include: expect.any(Object),
    });
    expect(helpers.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'CREATE', entityId: 'order-1', userId: actorId })
    );
  });

  it('converts only an accepted quote from the same tenant and customer', async () => {
    tx.salesQuote.findFirst.mockResolvedValue(prismaDecimals({
      id: 'quote-1',
      customerId: 'customer-1',
      status: 'ACCEPTED',
      currency: 'USD',
      taxRate: 0,
      lines: [{ productId: 'product-1', quantity: 1, unitPrice: 25, discount: 0 }],
    }));
    tx.salesQuote.updateMany.mockResolvedValue({ count: 1 });
    tx.salesOrder.create.mockResolvedValue({ id: 'order-1' });

    await service.create(
      orgId,
      {
        customerId: 'customer-1',
        quoteId: 'quote-1',
        warehouseId: 'warehouse-1',
        lines: [{ productId: 'product-1', quantity: 1, unitPrice: 25 }],
      },
      actorId
    );

    expect(tx.salesQuote.findFirst).toHaveBeenCalledWith({ where: { id: 'quote-1', orgId }, include: { lines: true } });
    expect(tx.salesQuote.updateMany).toHaveBeenCalledWith({
      where: { id: 'quote-1', orgId, status: 'ACCEPTED' },
      data: { status: 'CONVERTED' },
    });
    expect(helpers.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'CONVERT_FROM_QUOTE' })
    );
  });

  it('rejects a quote from another tenant before creating an order', async () => {
    tx.salesQuote.findFirst.mockResolvedValue(null);

    await expect(
      service.create(orgId, {
        customerId: 'customer-1',
        quoteId: 'quote-from-org-b',
        warehouseId: 'warehouse-1',
        lines: [{ productId: 'product-1', quantity: 1, unitPrice: 25 }],
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(tx.salesOrder.create).not.toHaveBeenCalled();
  });

  it('rejects conversion when quote and order customers differ', async () => {
    tx.salesQuote.findFirst.mockResolvedValue(prismaDecimals({
      id: 'quote-1',
      customerId: 'customer-2',
      status: 'ACCEPTED',
      currency: 'USD',
      taxRate: 0,
      lines: [{ productId: 'product-1', quantity: 1, unitPrice: 25, discount: 0 }],
    }));

    await expect(
      service.create(orgId, {
        customerId: 'customer-1',
        quoteId: 'quote-1',
        warehouseId: 'warehouse-1',
        lines: [{ productId: 'product-1', quantity: 1, unitPrice: 25 }],
      })
    ).rejects.toThrow('Order customer must match');
  });

  it('uses tenant-scoped lookups for IDs and document numbers', async () => {
    vi.mocked(db.salesOrder.findFirst).mockResolvedValue(prismaDecimals({ id: 'order-1' } as never));
    vi.mocked(db.salesOrder.findUnique).mockResolvedValue(prismaDecimals({ id: 'order-1' } as never));

    await service.getById(orgId, 'order-1');
    await service.getByNumber(orgId, 'SO-000007');

    expect(db.salesOrder.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'order-1', orgId } })
    );
    expect(db.salesOrder.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId_orderNumber: { orgId, orderNumber: 'SO-000007' } } })
    );
  });

  it('reserves available stock when a draft order is confirmed', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      orgId,
      orderNumber: 'SO-000007',
      status: 'DRAFT',
      warehouseId: 'warehouse-1',
      lines: [{ id: 'line-1', productId: 'product-1', quantity: 3, quantityReserved: 0 }],
    }));
    tx.invStock.findUnique.mockResolvedValue(prismaDecimals({
      id: 'stock-1',
      quantity: 10,
      reserved: 2,
      available: 8,
    }));
    tx.invStock.updateMany.mockResolvedValue({ count: 1 });
    tx.salesOrder.update.mockResolvedValue(prismaDecimals({ id: 'order-1', status: 'CONFIRMED' }));

    await service.updateStatus(orgId, 'order-1', 'CONFIRMED', actorId);

    expect(tx.invStock.findUnique).toHaveBeenCalledWith({
      where: {
        orgId_productId_warehouseId: {
          orgId,
          productId: 'product-1',
          warehouseId: 'warehouse-1',
        },
      },
    });
    expect(tx.invStock.updateMany).toHaveBeenCalledWith({
      where: { id: 'stock-1', orgId, available: { gte: 3 } },
      data: { reserved: { increment: 3 }, available: { decrement: 3 } },
    });
    expect(tx.invMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ orgId, type: 'RESERVE', quantity: 3, referenceId: 'order-1' }),
    });
    expect(tx.salesOrderLine.update).toHaveBeenCalledWith({
      where: { id: 'line-1' },
      data: { quantityReserved: 3 },
    });
  });

  it('rolls the transition back conceptually when stock is insufficient', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      orderNumber: 'SO-000007',
      status: 'DRAFT',
      warehouseId: 'warehouse-1',
      lines: [{ id: 'line-1', productId: 'product-1', quantity: 9, quantityReserved: 0 }],
    }));
    tx.invStock.findUnique.mockResolvedValue(prismaDecimals({ id: 'stock-1', quantity: 10, reserved: 2, available: 8 }));

    await expect(service.updateStatus(orgId, 'order-1', 'CONFIRMED', actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(tx.invStock.updateMany).not.toHaveBeenCalled();
    expect(tx.salesOrder.update).not.toHaveBeenCalled();
  });

  it('releases reservations when an open order is cancelled', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      orderNumber: 'SO-000007',
      status: 'CONFIRMED',
      warehouseId: 'warehouse-1',
      lines: [{ id: 'line-1', productId: 'product-1', quantity: 3, quantityReserved: 3 }],
    }));
    tx.invStock.findUnique.mockResolvedValue(prismaDecimals({ id: 'stock-1', quantity: 10, reserved: 3, available: 7 }));
    tx.invStock.updateMany.mockResolvedValue({ count: 1 });
    tx.salesOrder.update.mockResolvedValue(prismaDecimals({ id: 'order-1', status: 'CANCELLED' }));

    await service.updateStatus(orgId, 'order-1', 'CANCELLED', actorId);

    expect(tx.invStock.updateMany).toHaveBeenCalledWith({
      where: { id: 'stock-1', orgId, reserved: { gte: 3 } },
      data: { reserved: { decrement: 3 }, available: { increment: 3 } },
    });
    expect(tx.invMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'UNRESERVE', quantity: 3 }),
    });
    expect(tx.salesOrderLine.update).toHaveBeenCalledWith({
      where: { id: 'line-1' },
      data: { quantityReserved: 0 },
    });
  });

  it('ships only fully reserved stock and records the fulfillment movement', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      orderNumber: 'SO-000007',
      status: 'CONFIRMED',
      warehouseId: 'warehouse-1',
      lines: [{ id: 'line-1', productId: 'product-1', quantity: 3, quantityReserved: 3 }],
    }));
    tx.invStock.findUnique.mockResolvedValue(prismaDecimals({ id: 'stock-1', quantity: 10, reserved: 3, available: 7 }));
    tx.invStock.updateMany.mockResolvedValue({ count: 1 });
    tx.invProduct.findMany.mockResolvedValue(prismaDecimals([{ id: 'product-1', cost: 5 }]));
    tx.salesOrder.update.mockResolvedValue(prismaDecimals({ id: 'order-1', status: 'SHIPPED' }));

    await service.updateStatus(orgId, 'order-1', 'SHIPPED', actorId);

    expect(tx.invStock.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'stock-1',
        orgId,
        quantity: { gte: 3 },
        reserved: { gte: 3 },
      },
      data: { quantity: { decrement: 3 }, reserved: { decrement: 3 } },
    });
    expect(tx.invMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'OUT', quantity: -3, quantityBefore: 10, quantityAfter: 7 }),
    });
    expect(tx.salesOrderLine.update).toHaveBeenCalledWith({
      where: { id: 'line-1' },
      data: { quantityReserved: 0, quantityFulfilled: 3, fulfillmentUnitCost: 5 },
    });
    expect(posting.postJournal).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        referenceType: 'SALES_ORDER_SHIPMENT',
        referenceId: 'order-1',
        lines: [
          { accountId: 'cogs-account', debit: 15, description: 'Cost of goods sold' },
          { accountId: 'inventory-account', credit: 15, description: 'Inventory relieved' },
        ],
      })
    );
  });

  it('reverses an uninvoiced shipment using its original journal and re-reserves returned stock', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      orgId,
      orderNumber: 'SO-000007',
      status: 'SHIPPED',
      warehouseId: 'warehouse-1',
      lines: [{
        id: 'line-1',
        productId: 'product-1',
        quantity: 3,
        quantityReserved: 0,
        quantityFulfilled: 3,
        fulfillmentUnitCost: 5,
      }],
      invoices: [],
    }));
    tx.finJournal.findMany.mockResolvedValue(prismaDecimals([{
      id: 'shipment-journal-1',
      status: 'POSTED',
      referenceId: 'order-1',
    }]));
    tx.invProduct.findMany.mockResolvedValue(prismaDecimals([{ id: 'product-1', cost: 5 }]));
    tx.invStock.findMany.mockResolvedValue(prismaDecimals([{ productId: 'product-1', quantity: 7 }]));
    tx.salesOrder.updateMany.mockResolvedValue({ count: 1 });
    inventory.applyOnHandDelta.mockResolvedValue(prismaDecimals({
      id: 'stock-1',
      quantity: 10,
      reserved: 0,
      available: 10,
    }));
    tx.invStock.updateMany.mockResolvedValue({ count: 1 });
    tx.salesOrder.findUniqueOrThrow.mockResolvedValue(prismaDecimals({ id: 'order-1', status: 'CONFIRMED' }));

    const result = await service.reverseShipment(
      orgId,
      'order-1',
      ' Carrier pickup was recorded in error ',
      actorId
    );

    expect(result).toEqual({ id: 'order-1', status: 'CONFIRMED' });
    expect(tx.finJournal.findMany).toHaveBeenCalledWith({
      where: {
        orgId,
        referenceType: 'SALES_ORDER_SHIPMENT',
        OR: [
          { referenceId: 'order-1' },
          { referenceId: { startsWith: 'order-1:shipment:' } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true, referenceId: true },
    });
    expect(tx.salesOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'order-1', orgId, status: 'SHIPPED' },
      data: { status: 'CONFIRMED', fulfilledAt: null },
    });
    expect(inventory.applyOnHandDelta).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        orgId,
        warehouseId: 'warehouse-1',
        productId: 'product-1',
        type: 'IN',
        reference: {
          referenceType: 'SALES_ORDER_SHIPMENT_REVERSAL',
          referenceId: 'order-1',
          reason: 'Carrier pickup was recorded in error',
        },
      })
    );
    expect(String(inventory.applyOnHandDelta.mock.calls[0][1].delta)).toBe('3');
    expect(tx.invStock.updateMany).toHaveBeenCalledWith({
      where: { id: 'stock-1', orgId, available: { gte: 3 } },
      data: { reserved: { increment: 3 }, available: { decrement: 3 } },
    });
    expect(tx.invMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'RESERVE',
        quantity: 3,
        referenceType: 'SALES_ORDER',
        referenceId: 'order-1',
      }),
    });
    expect(tx.salesOrderLine.update).toHaveBeenCalledWith({
      where: { id: 'line-1' },
      data: { quantityReserved: 3, quantityFulfilled: 0, fulfillmentUnitCost: null },
    });
    expect(posting.reverseJournal).toHaveBeenCalledWith(
      tx,
      orgId,
      'shipment-journal-1',
      actorId,
      'Sales order shipment reversed: Carrier pickup was recorded in error'
    );
    expect(helpers.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        orgId,
        userId: actorId,
        entityId: 'order-1',
        action: 'REVERSE_SHIPMENT',
      })
    );
    expect(tx.invProduct.update).toHaveBeenCalledWith({
      where: { id: 'product-1', orgId },
      data: { cost: expect.objectContaining({ toNumber: expect.any(Function) }) },
    });
    expect(tx.invProduct.update.mock.calls[0][0].data.cost.toNumber()).toBe(5);
  });

  it('reverses a zero-cost shipment that intentionally has no COGS journal', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      orgId,
      orderNumber: 'SO-000007',
      status: 'SHIPPED',
      warehouseId: 'warehouse-1',
      lines: [{
        id: 'line-1',
        productId: 'product-1',
        quantity: 2,
        quantityReserved: 0,
        quantityFulfilled: 2,
        fulfillmentUnitCost: 0,
      }],
      invoices: [],
    }));
    tx.finJournal.findMany.mockResolvedValue([]);
    tx.invProduct.findMany.mockResolvedValue(prismaDecimals([{ id: 'product-1', cost: 0 }]));
    tx.invStock.findMany.mockResolvedValue([]);
    tx.salesOrder.updateMany.mockResolvedValue({ count: 1 });
    inventory.applyOnHandDelta.mockResolvedValue(prismaDecimals({
      id: 'stock-1',
      quantity: 2,
      reserved: 0,
      available: 2,
    }));
    tx.invStock.updateMany.mockResolvedValue({ count: 1 });
    tx.salesOrder.findUniqueOrThrow.mockResolvedValue(prismaDecimals({ id: 'order-1', status: 'CONFIRMED' }));

    await service.reverseShipment(orgId, 'order-1', 'Correct zero-cost shipment', actorId);

    expect(posting.reverseJournal).not.toHaveBeenCalled();
    expect(tx.salesOrderLine.update).toHaveBeenCalledWith({
      where: { id: 'line-1' },
      data: { quantityReserved: 2, quantityFulfilled: 0, fulfillmentUnitCost: null },
    });
    expect(helpers.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'REVERSE_SHIPMENT',
        newValues: expect.objectContaining({ journalId: null }),
      })
    );
  });

  it('recalculates moving-average cost when valued stock arrived after shipment', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      orgId,
      orderNumber: 'SO-000007',
      status: 'SHIPPED',
      warehouseId: 'warehouse-1',
      lines: [{
        id: 'line-1',
        productId: 'product-1',
        quantity: 4,
        quantityReserved: 0,
        quantityFulfilled: 4,
        fulfillmentUnitCost: 10,
      }],
      invoices: [],
    }));
    tx.finJournal.findMany.mockResolvedValue(prismaDecimals([{
      id: 'shipment-journal-1',
      status: 'POSTED',
      referenceId: 'order-1',
    }]));
    // Twenty units currently valued at $12 plus four returned units at their
    // original $10 shipment cost produces 24 units at $11.6667.
    tx.invProduct.findMany.mockResolvedValue(prismaDecimals([{ id: 'product-1', cost: 12 }]));
    tx.invStock.findMany.mockResolvedValue(prismaDecimals([{ productId: 'product-1', quantity: 20 }]));
    tx.salesOrder.updateMany.mockResolvedValue({ count: 1 });
    inventory.applyOnHandDelta.mockResolvedValue(prismaDecimals({
      id: 'stock-1', quantity: 24, reserved: 0, available: 24,
    }));
    tx.invStock.updateMany.mockResolvedValue({ count: 1 });
    tx.salesOrder.findUniqueOrThrow.mockResolvedValue(prismaDecimals({ id: 'order-1', status: 'CONFIRMED' }));

    await service.reverseShipment(orgId, 'order-1', 'Correct shipment', actorId);

    expect(tx.invProduct.update.mock.calls[0][0].data.cost.toNumber()).toBe(11.6667);
    expect(helpers.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        newValues: expect.objectContaining({ returnedInventoryValue: 40 }),
      })
    );
  });

  it('rejects reversal of delivered, invoiced, or already reversed shipments before stock changes', async () => {
    tx.salesOrder.findFirst.mockResolvedValueOnce(prismaDecimals({
      id: 'order-1',
      status: 'DELIVERED',
      warehouseId: 'warehouse-1',
      lines: [],
      invoices: [],
    }));
    await expect(
      service.reverseShipment(orgId, 'order-1', 'Delivery correction', actorId)
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    tx.salesOrder.findFirst.mockResolvedValueOnce(prismaDecimals({
      id: 'order-1',
      status: 'SHIPPED',
      warehouseId: 'warehouse-1',
      lines: [{
        id: 'line-1',
        productId: 'product-1',
        quantity: 3,
        quantityReserved: 0,
        quantityFulfilled: 3,
        fulfillmentUnitCost: 5,
      }],
      invoices: [{ id: 'invoice-1', status: 'SENT', paymentApplications: [] }],
    }));
    await expect(
      service.reverseShipment(orgId, 'order-1', 'Invoice exists', actorId)
    ).rejects.toThrow('Cancel the active invoice');

    tx.salesOrder.findFirst.mockResolvedValueOnce(prismaDecimals({
      id: 'order-1',
      status: 'SHIPPED',
      warehouseId: 'warehouse-1',
      lines: [{
        id: 'line-1',
        productId: 'product-1',
        quantity: 3,
        quantityReserved: 0,
        quantityFulfilled: 3,
        fulfillmentUnitCost: 5,
      }],
      invoices: [],
    }));
    tx.finJournal.findMany.mockResolvedValueOnce(prismaDecimals([{
      id: 'shipment-journal-1',
      status: 'REVERSED',
      referenceId: 'order-1',
    }]));
    await expect(
      service.reverseShipment(orgId, 'order-1', 'Duplicate request', actorId)
    ).rejects.toThrow('already been reversed');

    expect(inventory.applyOnHandDelta).not.toHaveBeenCalled();
    expect(posting.reverseJournal).not.toHaveBeenCalled();
    expect(tx.salesOrder.updateMany).not.toHaveBeenCalled();
  });

  it('reverses a zero-cost re-shipment although the earlier costed shipment\'s journal is reversed', async () => {
    // Shipped at cost 5 (journal posted), reversed (journal reversed), shipped again at cost 0
    // (no journal): the reversed journal belongs to the earlier shipment, not this one.
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      orgId,
      orderNumber: 'SO-000007',
      status: 'SHIPPED',
      warehouseId: 'warehouse-1',
      lines: [{
        id: 'line-1',
        productId: 'product-1',
        quantity: 2,
        quantityReserved: 0,
        quantityFulfilled: 2,
        fulfillmentUnitCost: 0,
      }],
      invoices: [],
    }));
    tx.finJournal.findMany.mockResolvedValue(prismaDecimals([{
      id: 'shipment-journal-1',
      status: 'REVERSED',
      referenceId: 'order-1',
    }]));
    tx.invProduct.findMany.mockResolvedValue(prismaDecimals([{ id: 'product-1', cost: 0 }]));
    tx.invStock.findMany.mockResolvedValue([]);
    tx.salesOrder.updateMany.mockResolvedValue({ count: 1 });
    inventory.applyOnHandDelta.mockResolvedValue(prismaDecimals({
      id: 'stock-1',
      quantity: 2,
      reserved: 0,
      available: 2,
    }));
    tx.invStock.updateMany.mockResolvedValue({ count: 1 });
    tx.salesOrder.findUniqueOrThrow.mockResolvedValue(prismaDecimals({ id: 'order-1', status: 'CONFIRMED' }));

    await expect(service.reverseShipment(orgId, 'order-1', 'Wrong carrier', actorId)).resolves.toEqual({
      id: 'order-1',
      status: 'CONFIRMED',
    });

    expect(tx.salesOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'order-1', orgId, status: 'SHIPPED' },
      data: { status: 'CONFIRMED', fulfilledAt: null },
    });
    expect(posting.reverseJournal).not.toHaveBeenCalled();
    expect(helpers.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'REVERSE_SHIPMENT',
        newValues: expect.objectContaining({ journalId: null }),
      })
    );
  });

  it('blocks shipment reversal while a cancelled invoice still has an active payment', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      status: 'SHIPPED',
      warehouseId: 'warehouse-1',
      lines: [{
        id: 'line-1',
        productId: 'product-1',
        quantity: 3,
        quantityReserved: 0,
        quantityFulfilled: 3,
        fulfillmentUnitCost: 5,
      }],
      invoices: [{
        id: 'invoice-1',
        status: 'CANCELLED',
        paymentApplications: [{ payment: { id: 'payment-1', reversedAt: null } }],
      }],
    }));

    await expect(
      service.reverseShipment(orgId, 'order-1', 'Payment exists', actorId)
    ).rejects.toThrow('Reverse active customer payments');
    expect(tx.finJournal.findMany).not.toHaveBeenCalled();
    expect(inventory.applyOnHandDelta).not.toHaveBeenCalled();
  });

  it('uses a new canonical journal reference when a corrected order is shipped again', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      orderNumber: 'SO-000007',
      status: 'CONFIRMED',
      warehouseId: 'warehouse-1',
      lines: [{ id: 'line-1', productId: 'product-1', quantity: 3, quantityReserved: 3 }],
    }));
    tx.invStock.findUnique.mockResolvedValue(prismaDecimals({
      id: 'stock-1',
      quantity: 10,
      reserved: 3,
      available: 7,
    }));
    tx.invStock.updateMany.mockResolvedValue({ count: 1 });
    tx.invProduct.findMany.mockResolvedValue(prismaDecimals([{ id: 'product-1', cost: 5 }]));
    tx.finJournal.findMany.mockResolvedValue(prismaDecimals([{
      referenceId: 'order-1',
      status: 'REVERSED',
    }]));
    tx.salesOrder.update.mockResolvedValue(prismaDecimals({ id: 'order-1', status: 'SHIPPED' }));

    await service.updateStatus(orgId, 'order-1', 'SHIPPED', actorId);

    expect(posting.postJournal).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        referenceType: 'SALES_ORDER_SHIPMENT',
        referenceId: 'order-1:shipment:2',
      })
    );
  });

  it('rejects status transitions outside the workflow', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      status: 'DRAFT',
      warehouseId: null,
      lines: [],
    }));

    await expect(service.updateStatus(orgId, 'order-1', 'DELIVERED', actorId)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(tx.salesOrder.update).not.toHaveBeenCalled();
  });

  it('replaces draft lines and recalculates totals atomically', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({ id: 'order-1', status: 'DRAFT', taxRate: 10 }));
    tx.salesOrder.updateMany.mockResolvedValue({ count: 1 });
    tx.salesOrder.findUniqueOrThrow.mockResolvedValue(prismaDecimals({ id: 'order-1', total: 104.5 }));

    await service.updateLines(
      orgId,
      'order-1',
      [
        { productId: 'product-1', quantity: 3, unitPrice: 15 },
        { productId: 'product-2', quantity: 1, unitPrice: 50 },
      ],
      actorId
    );

    expect(tx.salesOrderLine.deleteMany).toHaveBeenCalledWith({ where: { orderId: 'order-1' } });
    // The totals are written only while the order is a draft, before the lines change.
    expect(tx.salesOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'order-1', orgId, status: 'DRAFT' },
      data: { subtotal: 95, taxAmount: 9.5, total: 104.5 },
    });
    expect(tx.salesOrder.updateMany.mock.invocationCallOrder[0])
      .toBeLessThan(tx.salesOrderLine.deleteMany.mock.invocationCallOrder[0]);
  });

  it('refuses to replace the lines of an order confirmed after it was read', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({ id: 'order-1', status: 'DRAFT', taxRate: 0 }));
    tx.salesOrder.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.updateLines(orgId, 'order-1', [{ productId: 'product-1', quantity: 1, unitPrice: 5 }], actorId))
      .rejects.toMatchObject({ code: 'CONFLICT', message: 'Only draft orders can be edited' });
    await expect(service.update(orgId, 'order-1', { lines: [{ productId: 'product-1', quantity: 1, unitPrice: 5 }] }, actorId))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(tx.salesOrderLine.deleteMany).not.toHaveBeenCalled();
  });

  it('edits a draft order header and lines in one update', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1', status: 'DRAFT', customerId: 'customer-1', quoteId: null, taxRate: 10, subtotal: 10, total: 11,
    }));
    tx.salesOrder.updateMany.mockResolvedValue({ count: 1 });
    tx.salesOrder.findUniqueOrThrow.mockResolvedValue(prismaDecimals({ id: 'order-1', customerId: 'customer-2', total: 31.5 }));

    await service.update(orgId, 'order-1', {
      customerId: 'customer-2',
      taxRate: 5,
      lines: [{ productId: 'product-1', quantity: 2, unitPrice: 15 }],
    }, actorId);

    expect(helpers.assertCustomer).toHaveBeenCalledWith(tx, orgId, 'customer-2');
    expect(helpers.assertProducts).toHaveBeenCalledWith(tx, orgId, ['product-1']);
    expect(tx.salesOrderLine.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ orderId: 'order-1', productId: 'product-1', quantity: 2, total: 30 })],
    });
    expect(tx.salesOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'order-1', orgId, status: 'DRAFT' },
      data: expect.objectContaining({
        customerId: 'customer-2',
        taxRate: 5,
        subtotal: 30,
        taxAmount: 1.5,
        total: 31.5,
      }),
    }));
  });

  it('keeps the customer of an order converted from a quote', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1', status: 'DRAFT', customerId: 'customer-1', quoteId: 'quote-1', taxRate: 0, subtotal: 10, total: 10,
    }));

    await expect(service.update(orgId, 'order-1', { customerId: 'customer-2' }, actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(tx.salesOrder.update).not.toHaveBeenCalled();
  });

  it('refuses to edit an order that is no longer a draft', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({ id: 'order-1', status: 'CONFIRMED', taxRate: 0, subtotal: 10, total: 10 }));

    await expect(service.update(orgId, 'order-1', { notes: 'late' }, actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('edits drafts in serializable transactions, so concurrent partial edits cannot mix their totals', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1', status: 'DRAFT', customerId: 'customer-1', quoteId: null, taxRate: 10, subtotal: 100, total: 110,
    }));
    tx.salesOrder.updateMany.mockResolvedValue({ count: 1 });
    tx.salesOrder.findUniqueOrThrow.mockResolvedValue(prismaDecimals({ id: 'order-1', customerId: 'customer-1', total: 120 }));

    // Each edit computes totals from the row it read; at READ COMMITTED these two could store
    // subtotal 200 (new lines) with tax rate 20 and total 120 (retaxed old subtotal).
    await service.updateLines(orgId, 'order-1', [{ productId: 'product-1', quantity: 2, unitPrice: 100 }], actorId);
    await service.update(orgId, 'order-1', { taxRate: 20 }, actorId);

    const serializable = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
    expect(db.$transaction).toHaveBeenNthCalledWith(1, expect.any(Function), serializable);
    expect(db.$transaction).toHaveBeenNthCalledWith(2, expect.any(Function), serializable);
  });

  it('counts each listed order\'s active invoices, so the list can tell which ones are invoiced', async () => {
    vi.mocked(db.salesOrder.findMany).mockResolvedValue([]);
    vi.mocked(db.salesOrder.count).mockResolvedValue(0);

    await service.list(orgId, { page: 1, pageSize: 20 });

    expect(db.salesOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({
        _count: { select: { lines: true, invoices: { where: { status: { not: 'CANCELLED' } } } } },
      }),
    }));
  });

  it('breaks ties in the newest-first list by id so pages never overlap', async () => {
    vi.mocked(db.salesOrder.findMany).mockResolvedValue([]);
    vi.mocked(db.salesOrder.count).mockResolvedValue(0);

    await service.list(orgId, { page: 2, pageSize: 20 });

    expect(db.salesOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 20,
      take: 20,
    }));
  });
});
