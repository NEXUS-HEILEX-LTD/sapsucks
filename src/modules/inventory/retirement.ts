import type { Prisma } from '@prisma/client';
import type { TransactionClient } from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';

/** Sales and purchase document states in which a product or warehouse is still needed. */
export const OPEN_QUOTE_STATUSES = ['DRAFT', 'SENT', 'ACCEPTED'] as const;
export const OPEN_SALES_ORDER_STATUSES = ['DRAFT', 'CONFIRMED', 'PROCESSING', 'SHIPPED'] as const;
export const OPEN_INVOICE_STATUSES = ['DRAFT'] as const;
export const OPEN_PURCHASE_ORDER_STATUSES = ['DRAFT', 'PENDING', 'APPROVED', 'SENT', 'PARTIAL'] as const;

/**
 * Sales orders that still need their products: orders not yet shipped, and shipped or delivered
 * orders without an active invoice (invoicing them requires active products).
 */
export function salesOrdersNeedingProducts(orgId: string): Prisma.SalesOrderWhereInput {
  return {
    orgId,
    OR: [
      { status: { in: ['DRAFT', 'CONFIRMED', 'PROCESSING'] } },
      { status: { in: ['SHIPPED', 'DELIVERED'] }, invoices: { none: { status: { not: 'CANCELLED' } } } },
    ],
  };
}

function blockedMessage(subject: string, action: string, reasons: string[]): string {
  return `${subject} cannot be ${action} while it has ${reasons.join(', ')}. ` +
    'Clear the stock and finish or cancel those documents first.';
}

/**
 * A product that is deleted or deactivated disappears from pickers and fails the active-product
 * checks of stock and document workflows, so it must not have stock, reservations or open
 * documents that still need those workflows.
 *
 * Call refreshAutomaticStatuses before the transaction: a quote past its valid-until date counts
 * as open until it is marked as expired. The customer and vendor checks work the same way.
 */
export async function assertProductCanBeRetired(
  tx: TransactionClient,
  orgId: string,
  productId: string,
  action: 'deleted' | 'deactivated'
): Promise<void> {
  const [stock, reservation, quote, salesOrder, invoice, purchaseOrder] = await Promise.all([
    tx.invStock.findFirst({ where: { orgId, productId, quantity: { gt: 0 } }, select: { id: true } }),
    tx.invStock.findFirst({ where: { orgId, productId, reserved: { gt: 0 } }, select: { id: true } }),
    tx.salesQuoteLine.findFirst({
      where: { productId, quote: { orgId, status: { in: [...OPEN_QUOTE_STATUSES] } } },
      select: { quote: { select: { quoteNumber: true } } },
    }),
    tx.salesOrderLine.findFirst({
      where: { productId, order: salesOrdersNeedingProducts(orgId) },
      select: { order: { select: { orderNumber: true } } },
    }),
    tx.salesInvoiceLine.findFirst({
      where: { productId, invoice: { orgId, status: { in: [...OPEN_INVOICE_STATUSES] } } },
      select: { invoice: { select: { invoiceNumber: true } } },
    }),
    tx.purOrderLine.findFirst({
      where: { productId, order: { orgId, status: { in: [...OPEN_PURCHASE_ORDER_STATUSES] } } },
      select: { order: { select: { orderNumber: true } } },
    }),
  ]);

  const reasons = [
    stock ? 'stock on hand' : null,
    reservation ? 'reserved stock' : null,
    quote ? `an open quote (${quote.quote.quoteNumber})` : null,
    salesOrder ? `an open sales order (${salesOrder.order.orderNumber})` : null,
    invoice ? `a draft invoice (${invoice.invoice.invoiceNumber})` : null,
    purchaseOrder ? `an open purchase order (${purchaseOrder.order.orderNumber})` : null,
  ].filter((reason): reason is string => reason !== null);
  if (reasons.length > 0) {
    throw new DomainError(blockedMessage('This product', action, reasons), 'CONFLICT');
  }
}

/** The warehouse counterpart of assertProductCanBeRetired. */
export async function assertWarehouseCanBeRetired(
  tx: TransactionClient,
  orgId: string,
  warehouseId: string,
  action: 'deleted' | 'deactivated'
): Promise<void> {
  const [stock, reservation, salesOrder, purchaseOrder] = await Promise.all([
    tx.invStock.findFirst({ where: { orgId, warehouseId, quantity: { gt: 0 } }, select: { id: true } }),
    tx.invStock.findFirst({ where: { orgId, warehouseId, reserved: { gt: 0 } }, select: { id: true } }),
    tx.salesOrder.findFirst({
      where: { orgId, warehouseId, status: { in: [...OPEN_SALES_ORDER_STATUSES] } },
      select: { orderNumber: true },
    }),
    tx.purOrder.findFirst({
      where: { orgId, warehouseId, status: { in: [...OPEN_PURCHASE_ORDER_STATUSES] } },
      select: { orderNumber: true },
    }),
  ]);

  const reasons = [
    stock ? 'stock on hand' : null,
    reservation ? 'reserved stock' : null,
    salesOrder ? `an open sales order (${salesOrder.orderNumber})` : null,
    purchaseOrder ? `an open purchase order (${purchaseOrder.orderNumber})` : null,
  ].filter((reason): reason is string => reason !== null);
  if (reasons.length > 0) {
    throw new DomainError(blockedMessage('This warehouse', action, reasons), 'CONFLICT');
  }
}
