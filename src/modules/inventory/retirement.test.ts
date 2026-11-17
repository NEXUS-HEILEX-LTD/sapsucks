import { describe, expect, it, vi } from 'vitest';
import { assertProductCanBeRetired, assertWarehouseCanBeRetired } from './retirement';

function makeTx() {
  return {
    invStock: { findFirst: vi.fn().mockResolvedValue(null) },
    salesQuoteLine: { findFirst: vi.fn().mockResolvedValue(null) },
    salesOrderLine: { findFirst: vi.fn().mockResolvedValue(null) },
    salesInvoiceLine: { findFirst: vi.fn().mockResolvedValue(null) },
    purOrderLine: { findFirst: vi.fn().mockResolvedValue(null) },
    salesOrder: { findFirst: vi.fn().mockResolvedValue(null) },
    purOrder: { findFirst: vi.fn().mockResolvedValue(null) },
  };
}

describe('assertProductCanBeRetired', () => {
  it('allows a product without stock, reservations or open documents', async () => {
    const tx = makeTx();

    await expect(assertProductCanBeRetired(tx as never, 'org-1', 'product-1', 'deleted')).resolves.toBeUndefined();
    expect(tx.invStock.findFirst).toHaveBeenCalledWith({
      where: { orgId: 'org-1', productId: 'product-1', quantity: { gt: 0 } },
      select: { id: true },
    });
    expect(tx.invStock.findFirst).toHaveBeenCalledWith({
      where: { orgId: 'org-1', productId: 'product-1', reserved: { gt: 0 } },
      select: { id: true },
    });
    expect(tx.salesOrderLine.findFirst).toHaveBeenCalledWith({
      where: {
        productId: 'product-1',
        // Shipped or delivered orders still need the product until they are invoiced.
        order: {
          orgId: 'org-1',
          OR: [
            { status: { in: ['DRAFT', 'CONFIRMED', 'PROCESSING'] } },
            { status: { in: ['SHIPPED', 'DELIVERED'] }, invoices: { none: { status: { not: 'CANCELLED' } } } },
          ],
        },
      },
      select: { order: { select: { orderNumber: true } } },
    });
    expect(tx.purOrderLine.findFirst).toHaveBeenCalledWith({
      where: {
        productId: 'product-1',
        order: { orgId: 'org-1', status: { in: ['DRAFT', 'PENDING', 'APPROVED', 'SENT', 'PARTIAL'] } },
      },
      select: { order: { select: { orderNumber: true } } },
    });
  });

  it('names every reason that blocks retiring a product', async () => {
    const tx = makeTx();
    tx.invStock.findFirst
      .mockResolvedValueOnce({ id: 'stock-1' })
      .mockResolvedValueOnce({ id: 'stock-1' });
    tx.salesQuoteLine.findFirst.mockResolvedValue({ quote: { quoteNumber: 'QT-000001' } });
    tx.salesOrderLine.findFirst.mockResolvedValue({ order: { orderNumber: 'SO-000002' } });
    tx.salesInvoiceLine.findFirst.mockResolvedValue({ invoice: { invoiceNumber: 'INV-000003' } });
    tx.purOrderLine.findFirst.mockResolvedValue({ order: { orderNumber: 'PO-000004' } });

    await expect(
      assertProductCanBeRetired(tx as never, 'org-1', 'product-1', 'deleted')
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining(
        'stock on hand, reserved stock, an open quote (QT-000001), an open sales order (SO-000002), ' +
        'a draft invoice (INV-000003), an open purchase order (PO-000004)'
      ),
    });
  });

  it('blocks deactivation for reserved stock alone', async () => {
    const tx = makeTx();
    tx.invStock.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'stock-1' });

    await expect(
      assertProductCanBeRetired(tx as never, 'org-1', 'product-1', 'deactivated')
    ).rejects.toThrow('This product cannot be deactivated while it has reserved stock.');
  });
});

describe('assertWarehouseCanBeRetired', () => {
  it('allows an empty warehouse without open documents', async () => {
    const tx = makeTx();

    await expect(assertWarehouseCanBeRetired(tx as never, 'org-1', 'wh-1', 'deleted')).resolves.toBeUndefined();
    expect(tx.salesOrder.findFirst).toHaveBeenCalledWith({
      where: { orgId: 'org-1', warehouseId: 'wh-1', status: { in: ['DRAFT', 'CONFIRMED', 'PROCESSING', 'SHIPPED'] } },
      select: { orderNumber: true },
    });
    expect(tx.purOrder.findFirst).toHaveBeenCalledWith({
      where: { orgId: 'org-1', warehouseId: 'wh-1', status: { in: ['DRAFT', 'PENDING', 'APPROVED', 'SENT', 'PARTIAL'] } },
      select: { orderNumber: true },
    });
  });

  it('blocks a warehouse with stock and an open purchase order', async () => {
    const tx = makeTx();
    tx.invStock.findFirst.mockResolvedValueOnce({ id: 'stock-1' }).mockResolvedValueOnce(null);
    tx.purOrder.findFirst.mockResolvedValue({ orderNumber: 'PO-000009' });

    await expect(
      assertWarehouseCanBeRetired(tx as never, 'org-1', 'wh-1', 'deleted')
    ).rejects.toThrow(
      'This warehouse cannot be deleted while it has stock on hand, an open purchase order (PO-000009).'
    );
  });
});
