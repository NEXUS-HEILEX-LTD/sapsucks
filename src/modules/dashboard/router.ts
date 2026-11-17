import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { getEffectivePermissions, hasPermission } from '@/core/permissions';
import { db } from '@/shared/db/client';
import { roundMoney, toDecimal, type Decimal } from '@/shared/money';
import { refreshAutomaticStatuses } from '@/shared/db/automatic-statuses';
import { businessDateFor } from '@/shared/db/erp';
import { endOfDayInTimeZone, organizationTimeZone, startOfDayInTimeZone } from '@/shared/business-date';
import { organizationSettings } from '@/shared/db/organization-defaults';

/** On-hand quantity at moving-average cost across all warehouses, in cents. */
async function inventoryValue(orgId: string): Promise<Decimal> {
  const [row] = await db.$queryRaw<Array<{ value: Prisma.Decimal | null }>>(Prisma.sql`
    SELECT SUM(stock."quantity" * product."cost") AS "value"
    FROM "inv_stock" AS stock
    JOIN "inv_products" AS product ON product."id" = stock."product_id"
    WHERE stock."org_id" = ${orgId}
  `);
  return roundMoney(row?.value ?? 0);
}

/** Net sales of issued invoices per issue month (YYYY-MM), oldest first. */
async function monthlyNetSales(orgId: string, fromDate?: Date, toDate?: Date) {
  const rows = await db.$queryRaw<Array<{ month: string; value: Prisma.Decimal }>>(Prisma.sql`
    SELECT to_char(date_trunc('month', "issue_date"), 'YYYY-MM') AS "month", SUM("subtotal") AS "value"
    FROM "sales_invoices"
    WHERE "org_id" = ${orgId}
      AND "status" NOT IN ('DRAFT', 'CANCELLED')
      ${fromDate ? Prisma.sql`AND "issue_date" >= CAST(${fromDate.toISOString()} AS timestamptz) AT TIME ZONE 'UTC'` : Prisma.empty}
      ${toDate ? Prisma.sql`AND "issue_date" <= CAST(${toDate.toISOString()} AS timestamptz) AT TIME ZONE 'UTC'` : Prisma.empty}
    GROUP BY 1
    ORDER BY 1
  `);
  return rows.map((row) => ({ month: row.month, value: toDecimal(row.value) }));
}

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
      // The range is in calendar days; instants (order creation) fall in a day by the
      // organization's clock.
      const timeZone = organizationTimeZone(await organizationSettings(db, orgId));
      const createdWithin = input.fromDate || input.toDate
        ? {
            ...(input.fromDate ? { gte: startOfDayInTimeZone(input.fromDate, timeZone) } : {}),
            ...(input.toDate ? { lte: endOfDayInTimeZone(input.toDate, timeZone) } : {}),
          }
        : undefined;
      const issuedInvoices: Prisma.SalesInvoiceWhereInput = {
        orgId,
        status: { notIn: ['DRAFT', 'CANCELLED'] },
        ...(date ? { issueDate: date } : {}),
      };
      const [
        invoiceTotals,
        revenueTrend,
        overdueInvoices,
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
        stockValue,
      ] = await Promise.all([
        canReadInvoices
          ? db.salesInvoice.aggregate({ where: issuedInvoices, _sum: { subtotal: true }, _count: { _all: true } })
          : Promise.resolve({ _sum: { subtotal: null }, _count: { _all: 0 } }),
        canReadInvoices ? monthlyNetSales(orgId, input.fromDate, input.toDate) : Promise.resolve([]),
        canReadInvoices
          ? db.salesInvoice.count({ where: { orgId, status: 'OVERDUE' } })
          : Promise.resolve(0),
        canReadOrders
          ? db.salesOrder.count({ where: { orgId, ...(createdWithin ? { createdAt: createdWithin } : {}) } })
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
        canReadStock ? inventoryValue(orgId) : Promise.resolve(toDecimal(0)),
      ]);
      return {
        netSales: canReadInvoices ? toDecimal(invoiceTotals._sum.subtotal) : null,
        cashCollected: canReadPayments ? toDecimal(customerPayments._sum.amount) : null,
        invoiceCount: canReadInvoices ? invoiceTotals._count._all : null,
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
        inventoryValue: canReadStock ? stockValue : null,
        lowStockCount: canReadStock ? lowStock : null,
        pendingPurchaseOrders: canReadPurchaseOrders ? pendingPurchaseOrders : null,
        // All invoices overdue now, not only those issued in the selected period.
        overdueInvoices: canReadInvoices ? overdueInvoices : null,
        revenueTrend: canReadInvoices ? revenueTrend : null,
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
