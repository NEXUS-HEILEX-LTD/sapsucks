import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { assertVendorCanBeRetired } from './retirement';

const d = (value: number) => new Prisma.Decimal(value);
const quantityReceivedRef = { modelName: 'PurOrderLine', name: 'quantityReceived' };

function makeTx() {
  return {
    purOrder: { count: vi.fn().mockResolvedValue(0) },
    purOrderLine: { fields: { quantityReceived: quantityReceivedRef } },
    purBill: { count: vi.fn().mockResolvedValue(0) },
    finPayment: { findMany: vi.fn().mockResolvedValue([]) },
  };
}

describe('assertVendorCanBeRetired', () => {
  it('allows a vendor without open documents', async () => {
    const tx = makeTx();

    await expect(
      assertVendorCanBeRetired(tx as never, 'org-1', 'vendor-1', 'deactivating')
    ).resolves.toBeUndefined();
    expect(tx.purOrder.count).toHaveBeenCalledWith({
      where: {
        orgId: 'org-1',
        vendorId: 'vendor-1',
        OR: [
          { status: { in: ['DRAFT', 'PENDING', 'APPROVED', 'SENT', 'PARTIAL'] } },
          // Received goods that are still to be billed.
          { lines: { some: { quantityBilled: { lt: quantityReceivedRef } } } },
        ],
      },
    });
    expect(tx.purBill.count).toHaveBeenCalledWith({
      where: {
        orgId: 'org-1',
        vendorId: 'vendor-1',
        status: { in: ['DRAFT', 'RECEIVED', 'PARTIAL', 'OVERDUE'] },
      },
    });
    expect(tx.finPayment.findMany).toHaveBeenCalledWith({
      where: { orgId: 'org-1', type: 'VENDOR_PAYMENT', entityId: 'vendor-1', reversedAt: null },
      select: {
        amount: true,
        applications: { select: { amount: true } },
        refunds: { select: { amount: true } },
      },
    });
  });

  it('says what is open', async () => {
    const tx = makeTx();
    tx.purOrder.count.mockResolvedValue(1);
    tx.purBill.count.mockResolvedValue(2);
    tx.finPayment.findMany.mockResolvedValue([
      // 30 of this prepayment is neither applied nor refunded.
      { amount: d(100), applications: [{ amount: d(60) }], refunds: [{ amount: d(10) }] },
      { amount: d(50), applications: [{ amount: d(50) }], refunds: [] },
      { amount: d(20), applications: [], refunds: [{ amount: d(20) }] },
    ]);

    await expect(
      assertVendorCanBeRetired(tx as never, 'org-1', 'vendor-1', 'deactivating')
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message:
        'This vendor has open documents: 1 purchase order, 2 bills, 1 payment with an unapplied ' +
        'balance. Close or cancel them before deactivating.',
    });
  });

  it('counts settled payments as closed', async () => {
    const tx = makeTx();
    tx.purBill.count.mockResolvedValue(1);
    tx.finPayment.findMany.mockResolvedValue([
      { amount: d(50), applications: [{ amount: d(20) }, { amount: d(30) }], refunds: [] },
    ]);

    await expect(
      assertVendorCanBeRetired(tx as never, 'org-1', 'vendor-1', 'deleting')
    ).rejects.toThrow(
      'This vendor has open documents: 1 bill. Close or cancel them before deleting.'
    );
  });
});
