import { afterAll, describe, expect, it } from 'vitest';
import { withDatabaseBefore } from './migrations';
import { databaseAvailable, removeCreatedOrganizations } from './support';

afterAll(removeCreatedOrganizations);

describe.skipIf(!databaseAvailable)('Migration 20261219150000_opening_invoices_and_bills', () => {
  it('gives every organization the account, and keeps invoices, bills and their numbers', async () => {
    await withDatabaseBefore('20261219150000_opening_invoices_and_bills', async ({ client, migrate }) => {
      // The second organization has accounts of its own where the new one would go.
      for (const id of ['org-1', 'org-2']) {
        await client.$executeRaw`INSERT INTO "organizations" ("id", "name", "slug", "updated_at") VALUES (${id}, ${id}, ${id}, NOW())`;
      }
      const addAccount = (id: string, orgId: string, code: string, type: string) => client.$executeRaw`
        INSERT INTO "fin_accounts" ("id", "org_id", "code", "name", "type", "updated_at")
        VALUES (${id}, ${orgId}, ${code}, 'Own account', CAST(${type} AS "AccountType"), NOW())`;
      await addAccount('a', 'org-1', '3000', 'EQUITY');
      await addAccount('b', 'org-2', '3900', 'EXPENSE');
      await addAccount('c', 'org-2', '3901', 'EQUITY');
      await client.$executeRaw`INSERT INTO "sales_customers" ("id", "org_id", "name", "updated_at") VALUES ('customer', 'org-1', 'Customer', NOW())`;
      await client.$executeRaw`INSERT INTO "sales_orders" ("id", "org_id", "customer_id", "order_number", "updated_at") VALUES ('order', 'org-1', 'customer', 'SO-1', NOW())`;
      const addInvoice = (id: string, number: string) => client.$executeRaw`
        INSERT INTO "sales_invoices" ("id", "org_id", "customer_id", "order_id", "invoice_number", "due_date", "updated_at")
        VALUES (${id}, 'org-1', 'customer', 'order', ${number}, '2099-01-01', '2026-12-01')`;
      await addInvoice('1', 'INV-000001');
      // As one value, because PostgreSQL refuses to run a prepared SELECT * after a column was added.
      const invoices = async () => (await client.$queryRaw<Array<{ row: object }>>`
        SELECT to_jsonb(invoice) AS "row" FROM "sales_invoices" AS invoice`).map(({ row }) => row);
      const [before] = await invoices();

      await migrate();

      const accounts = await client.$queryRaw<Array<Record<string, unknown>>>`
        SELECT "id", "org_id", "code", "name", "type"::text, "is_system", "is_active" FROM "fin_accounts" WHERE "name" <> 'Own account' ORDER BY "org_id"`;
      const account = { id: expect.stringMatching(/^c[0-9a-f]{24}$/), name: 'Opening Balances', type: 'EQUITY', is_system: true, is_active: true };
      expect(accounts).toEqual([{ ...account, org_id: 'org-1', code: '3900' }, { ...account, org_id: 'org-2', code: '3902' }]);
      expect(await invoices()).toEqual([{ ...before, opening_date: null }]);

      // An invoice still needs its order, unless it is an opening invoice, which has none.
      const addOpening = (id: string, number: string, orderId: string | null = null, openingDate: string | null = '2026-12-31') => client.$executeRaw`
        INSERT INTO "sales_invoices" ("id", "org_id", "customer_id", "order_id", "opening_date", "invoice_number", "issue_date", "due_date", "updated_at")
        VALUES (${id}, 'org-1', 'customer', ${orderId}, CAST(${openingDate} AS date), ${number}, '2026-11-01', '2099-01-01', NOW())`;
      await expect(addOpening('2', 'A', null, null)).rejects.toThrow(/sales_invoices_order_or_opening/);
      await expect(addOpening('2', 'A', 'order')).rejects.toThrow(/sales_invoices_order_or_opening/);

      // Both kinds may use the same number, but each kind only once, except after a cancellation.
      await addOpening('2', 'INV-000001');
      await addOpening('3', 'INV-000002');
      await addInvoice('4', 'INV-000002');
      const duplicate = /23505/;
      await expect(addInvoice('5', 'INV-000001')).rejects.toThrow(duplicate);
      await expect(addOpening('5', 'INV-000001')).rejects.toThrow(duplicate);
      await client.$executeRaw`UPDATE "sales_invoices" SET "status" = 'CANCELLED' WHERE "id" IN ('1', '2')`;
      await expect(addInvoice('5', 'INV-000001')).rejects.toThrow(duplicate);
      expect(await addOpening('5', 'INV-000001')).toBe(1);
    });
  }, 60_000);
});
