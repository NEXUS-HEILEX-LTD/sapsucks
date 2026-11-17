import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { getEffectivePermissions, hasPermission } from '@/core/permissions';
import { db } from '@/shared/db/client';
import { roundMoney, sumDecimals, toDecimal, type Decimal } from '@/shared/money';
import { refreshAutomaticStatuses } from '@/shared/db/automatic-statuses';
import { businessDateFor } from '@/shared/db/erp';

/**
 * Active products with a reorder level whose available quantity across all warehouses (on hand
 * less reserved; none recorded counts as zero) is at or below that level.
 */
async function countLowStockProducts(orgId: string): Promise<number> {
  const [row] = await db.$queryRaw<Array<{ count: number }>>(Prisma.sql`
    SELECT COUNT(*)::int AS "count"
    FROM "inv_products" AS product
    LEFT JOIN (
      SELECT "product_id", SUM("available") AS "available"
      FROM "inv_stock"
      WHERE "org_id" = ${orgId}
      GROUP BY "product_id"
    ) AS stock ON stock."product_id" = product."id"
    WHERE product."org_id" = ${orgId}
      AND product."deleted_at" IS NULL
      AND product."is_active"
      AND product."reorder_level" IS NOT NULL
      AND COALESCE(stock."available", 0) <= product."reorder_level"
  `);
  return row?.count ?? 0;
}

export const dashboardRouter = createTRPCRouter({
  summary: permissionProcedure('dashboard.read')
    .input(z.object({ fromDate: z.date().optional(), toDate: z.date().optional() }).default({}))
    .query(async ({ ctx, input }) => {
      const orgId = ctx.user.orgId;
      await refreshAutomaticStatuses(orgId);
      const effectivePermissions = getEffectivePermissions(ctx.user.role, ctx.user.permissions);
      const can = (permission: string) => hasPermission(effectivePermissions, permission);
      const canReadInvoices = can('sales.invoices.read');
      const canReadOrders = can('sales.orders.read');
      const canReadQuotes = can('sales.quotes.read');
      const canReadCustomers = can('sales.customers.read');
      const canReadProducts = can('inventory.products.read');
      const canReadStock = can('inventory.stock.read');
      const canReadPayments = can('finance.payments.read');
      const canReadReceivables = can('finance.receivables.read');
      const canReadPayables = can('finance.payables.read');
      const canReadPurchaseOrders = can('purchasing.purchase-orders.read');
      // Due dates are calendar days; overdue means due before today in the organization's zone.
      const today = await businessDateFor(db, orgId);
      const dueSoon = new Date(today.getTime() + 30 * 86_400_000);
      const date = input.fromDate || input.toDate
        ? { ...(input.fromDate ? { gte: input.fromDate } : {}), ...(input.toDate ? { lte: input.toDate } : {}) }
        : undefined;
      const [
        invoices,
        orderCount,
        openOrderCount,
        quotesAwaitingResponse,
        customers,
        products,
        customerPayments,
        openAr,
        overdueAr,
        openAp,
        billsDueSoon,
        pendingPurchaseOrders,
        lowStock,
        stock,
      ] = await Promise.all([
        canReadInvoices ? db.salesInvoice.findMany({
          where: { orgId, status: { notIn: ['DRAFT', 'CANCELLED'] }, ...(date ? { issueDate: date } : {}) },
          select: { issueDate: true, subtotal: true, status: true },
          orderBy: { issueDate: 'asc' },
        }) : Promise.resolve([]),
        canReadOrders
          ? db.salesOrder.count({ where: { orgId, ...(date ? { createdAt: date } : {}) } })
          : Promise.resolve(0),
        canReadOrders
          ? db.salesOrder.count({ where: { orgId, status: { in: ['CONFIRMED', 'PROCESSING'] } } })
          : Promise.resolve(0),
        canReadQuotes
          ? db.salesQuote.count({ where: { orgId, status: 'SENT' } })
          : Promise.resolve(0),
        canReadCustomers
          ? db.salesCustomer.count({ where: { orgId, deletedAt: null, isActive: true } })
          : Promise.resolve(0),
        canReadProducts
          ? db.invProduct.count({ where: { orgId, deletedAt: null, isActive: true } })
          : Promise.resolve(0),
        canReadPayments ? db.finPayment.aggregate({
          where: {
            orgId,
            type: 'CUSTOMER_PAYMENT',
            reversedAt: null,
            ...(date ? { date } : {}),
          },
          _sum: { amount: true },
        }) : Promise.resolve({ _sum: { amount: null } }),
        canReadReceivables
          ? db.finArEntry.aggregate({ where: { orgId, balance: { gt: 0 } }, _sum: { balance: true } })
          : Promise.resolve({ _sum: { balance: null } }),
        canReadReceivables
          ? db.finArEntry.aggregate({ where: { orgId, balance: { gt: 0 }, dueDate: { lt: today } }, _sum: { balance: true } })
          : Promise.resolve({ _sum: { balance: null } }),
        canReadPayables
          ? db.finApEntry.aggregate({ where: { orgId, balance: { gt: 0 } }, _sum: { balance: true } })
          : Promise.resolve({ _sum: { balance: null } }),
        canReadPayables
          ? db.finApEntry.count({ where: { orgId, balance: { gt: 0 }, dueDate: { lte: dueSoon } } })
          : Promise.resolve(0),
        canReadPurchaseOrders
          ? db.purOrder.count({ where: { orgId, status: { in: ['PENDING', 'APPROVED', 'SENT', 'PARTIAL'] } } })
          : Promise.resolve(0),
        canReadStock ? countLowStockProducts(orgId) : Promise.resolve(0),
        canReadStock
          ? db.invStock.findMany({ where: { orgId }, include: { product: { select: { cost: true } } } })
          : Promise.resolve([]),
      ]);
      const monthly = new Map<string, Decimal>();
      for (const invoice of invoices) {
        const key = invoice.issueDate.toISOString().slice(0, 7);
        monthly.set(key, sumDecimals([monthly.get(key), invoice.subtotal]));
      }
      return {
        netSales: canReadInvoices ? sumDecimals(invoices.map((invoice) => invoice.subtotal)) : null,
        cashCollected: canReadPayments ? toDecimal(customerPayments._sum.amount) : null,
        invoiceCount: canReadInvoices ? invoices.length : null,
        orderCount: canReadOrders ? orderCount : null,
        openOrderCount: canReadOrders ? openOrderCount : null,
        ordersToFulfill: canReadOrders ? openOrderCount : null,
        quotesAwaitingResponse: canReadQuotes ? quotesAwaitingResponse : null,
        customers: canReadCustomers ? customers : null,
        products: canReadProducts ? products : null,
        openReceivables: canReadReceivables ? toDecimal(openAr._sum.balance) : null,
        overdueReceivables: canReadReceivables ? toDecimal(overdueAr._sum.balance) : null,
        openPayables: canReadPayables ? toDecimal(openAp._sum.balance) : null,
        billsDueSoon: canReadPayables ? billsDueSoon : null,
        inventoryValue: canReadStock
          ? roundMoney(sumDecimals(stock.map((item) => item.quantity.times(item.product.cost))))
          : null,
        lowStockCount: canReadStock ? lowStock : null,
        pendingPurchaseOrders: canReadPurchaseOrders ? pendingPurchaseOrders : null,
        overdueInvoices: canReadInvoices
          ? invoices.filter((invoice) => invoice.status === 'OVERDUE').length
          : null,
        revenueTrend: canReadInvoices
          ? [...monthly.entries()].map(([month, value]) => ({ month, value }))
          : null,
      };
    }),
  activity: permissionProcedure('audit.read')
    .input(z.object({ limit: z.number().int().min(1).max(100).default(20) }).default({ limit: 20 }))
    .query(({ ctx, input }) => db.auditLog.findMany({
      where: { orgId: ctx.user.orgId },
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { timestamp: 'desc' },
      take: input.limit,
    })),
});
