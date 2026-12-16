import { OPEN_PURCHASE_ORDER_STATUSES } from '@/modules/inventory/retirement';
import type { TransactionClient } from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';
import { sumDecimals } from '@/shared/money';

/** Bill states that still need to be paid, or cancelled. */
export const OPEN_BILL_STATUSES = ['DRAFT', 'RECEIVED', 'PARTIAL', 'OVERDUE'] as const;

function counted(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Bills can be created for, and paid to, active vendors only. So a vendor must not be deactivated
 * or deleted while it has open purchase orders, received goods that are not billed yet (including
 * on orders cancelled after a partial receipt, which can still be billed), open bills or payments
 * with an unapplied balance.
 */
export async function assertVendorCanBeRetired(
  tx: TransactionClient,
  orgId: string,
  vendorId: string,
  action: 'deactivating' | 'deleting'
): Promise<void> {
  const [orders, bills, payments] = await Promise.all([
    tx.purOrder.count({
      where: {
        orgId,
        vendorId,
        OR: [
          { status: { in: [...OPEN_PURCHASE_ORDER_STATUSES] } },
          { lines: { some: { quantityBilled: { lt: tx.purOrderLine.fields.quantityReceived } } } },
        ],
      },
    }),
    tx.purBill.count({
      where: { orgId, vendorId, status: { in: [...OPEN_BILL_STATUSES] } },
    }),
    tx.finPayment.findMany({
      where: { orgId, type: 'VENDOR_PAYMENT', entityId: vendorId, reversedAt: null },
      select: {
        amount: true,
        applications: { select: { amount: true } },
        refunds: { select: { amount: true } },
      },
    }),
  ]);
  const unappliedPayments = payments.filter((payment) =>
    payment.amount
      .minus(sumDecimals(payment.applications.map((application) => application.amount)))
      .minus(sumDecimals(payment.refunds.map((refund) => refund.amount)))
      .greaterThan(0)
  ).length;

  const open = [
    orders > 0 ? counted(orders, 'purchase order', 'purchase orders') : null,
    bills > 0 ? counted(bills, 'bill', 'bills') : null,
    unappliedPayments > 0
      ? counted(
          unappliedPayments,
          'payment with an unapplied balance',
          'payments with unapplied balances'
        )
      : null,
  ].filter((item): item is string => item !== null);
  if (open.length > 0) {
    throw new DomainError(
      `This vendor has open documents: ${open.join(', ')}. Close or cancel them before ${action}.`,
      'CONFLICT'
    );
  }
}
