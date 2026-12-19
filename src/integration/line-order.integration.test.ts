import { afterAll, describe, expect, it } from 'vitest';
import { db } from '@/shared/db/client';
import { createBusiness, DUE_DATE } from './business';
import { withDatabaseBefore } from './migrations';
import { databaseAvailable, removeCreatedOrganizations } from './support';

afterAll(removeCreatedOrganizations);

describe.skipIf(!databaseAvailable)('lines of sales documents', () => {
  it('stay in the order they were entered, from the quote to the invoice', async () => {
    const { caller, customer, product, warehouse } = await createBusiness('Lines');
    const entered = [5, 1, 4, 2, 3];
    const lines = entered.map((quantity) => ({ productId: product.id, quantity, unitPrice: 10 }));
    const quantities = (document: { lines: Array<{ quantity: unknown }> }) => document.lines.map((line) => Number(line.quantity));

    const quote = await caller.sales.quotes.create({ customerId: customer.id, lines });
    // Ids are no guide to the order: here they run backwards.
    await db.$executeRaw`UPDATE "sales_quote_lines" SET "id" = 'line-' || ${quote.id} || (9 - "line_number") WHERE "quote_id" = ${quote.id}`;
    expect(quantities(await caller.sales.quotes.getById({ id: quote.id }))).toEqual(entered);
    await caller.sales.quotes.updateStatus({ id: quote.id, status: 'SENT' });
    await caller.sales.quotes.updateStatus({ id: quote.id, status: 'ACCEPTED' });

    const order = await caller.sales.orders.createFromQuote({ quoteId: quote.id, warehouseId: warehouse.id });
    expect(quantities(order)).toEqual(entered);
    await db.$executeRaw`UPDATE "sales_order_lines" SET "id" = 'line-' || ${order.id} || (9 - "line_number") WHERE "order_id" = ${order.id}`;
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });

    const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: DUE_DATE });
    expect(quantities(invoice)).toEqual(entered);
    await db.$executeRaw`UPDATE "sales_invoice_lines" SET "id" = 'line-' || ${invoice.id} || (9 - "line_number") WHERE "invoice_id" = ${invoice.id}`;
    expect(quantities(await caller.sales.invoices.getById({ id: invoice.id }))).toEqual(entered);

    // Editing a draft numbers its new lines afresh.
    const draft = await caller.sales.orders.create({ customerId: customer.id, warehouseId: warehouse.id, lines });
    expect(quantities(await caller.sales.orders.update({ id: draft.id, lines: [...lines].reverse() }))).toEqual([...entered].reverse());
  });

  it('are numbered by the migration in the order they were listed before', async () => {
    await withDatabaseBefore('20261219130000_sales_line_numbers', async ({ client, migrate }) => {
      await client.$executeRaw`INSERT INTO "organizations" ("id", "name", "slug", "updated_at") VALUES ('org', 'Org', 'org', NOW())`;
      await client.$executeRaw`INSERT INTO "sales_customers" ("id", "org_id", "name", "updated_at") VALUES ('customer', 'org', 'Customer', NOW())`;
      await client.$executeRaw`INSERT INTO "inv_products" ("id", "org_id", "sku", "name", "updated_at") VALUES ('product', 'org', 'P', 'Product', NOW())`;
      for (const id of ['quote-1', 'quote-2']) {
        await client.$executeRaw`INSERT INTO "sales_quotes" ("id", "org_id", "customer_id", "quote_number", "updated_at") VALUES (${id}, 'org', 'customer', ${id}, NOW())`;
      }
      for (const [id, quote] of [['c', 'quote-1'], ['a', 'quote-1'], ['d', 'quote-2'], ['b', 'quote-1']]) {
        await client.$executeRaw`INSERT INTO "sales_quote_lines" ("id", "quote_id", "product_id", "quantity", "unit_price", "total") VALUES (${id}, ${quote}, 'product', 1, 1, 1)`;
      }

      await migrate();

      expect(await client.$queryRaw`SELECT "id", "line_number" AS "number" FROM "sales_quote_lines" ORDER BY "id"`).toEqual([
        { id: 'a', number: 1 }, { id: 'b', number: 2 }, { id: 'c', number: 3 }, { id: 'd', number: 1 },
      ]);
    });
  }, 60_000);
});
