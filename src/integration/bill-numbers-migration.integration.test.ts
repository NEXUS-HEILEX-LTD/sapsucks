import { afterAll, describe, expect, it } from 'vitest';
import { withDatabaseBefore } from './migrations';
import { databaseAvailable, removeCreatedOrganizations } from './support';

afterAll(removeCreatedOrganizations);

describe.skipIf(!databaseAvailable)('Migration 20261214120000_bill_numbers_per_vendor', () => {
  it('keeps existing bills and then lets two vendors, but not one vendor, use the same number', async () => {
    await withDatabaseBefore('20261214120000_bill_numbers_per_vendor', async ({ client, migrate }) => {
      // Acme and Bolt supply the first organization, Cog the second; each has one purchase order.
      const organizations = { acme: 'org-1', bolt: 'org-1', cog: 'org-2' };
      for (const id of ['org-1', 'org-2']) {
        await client.$executeRaw`INSERT INTO "organizations" ("id", "name", "slug", "updated_at") VALUES (${id}, ${id}, ${id}, NOW())`;
        await client.$executeRaw`INSERT INTO "inv_warehouses" ("id", "org_id", "name", "code", "updated_at") VALUES (${id}, ${id}, 'Main', 'MAIN', NOW())`;
      }
      for (const [vendor, orgId] of Object.entries(organizations)) {
        await client.$executeRaw`INSERT INTO "pur_vendors" ("id", "org_id", "code", "name", "updated_at") VALUES (${vendor}, ${orgId}, ${vendor}, ${vendor}, NOW())`;
        await client.$executeRaw`INSERT INTO "pur_orders" ("id", "org_id", "vendor_id", "warehouse_id", "order_number", "updated_at") VALUES (${vendor}, ${orgId}, ${vendor}, ${orgId}, ${vendor}, NOW())`;
      }
      const addBill = (id: string, vendor: keyof typeof organizations, billNumber: string) => client.$executeRaw`
        INSERT INTO "pur_bills" ("id", "org_id", "vendor_id", "order_id", "bill_number", "total", "due_date", "updated_at")
        VALUES (${id}, ${organizations[vendor]}, ${vendor}, ${vendor}, ${billNumber}, 12.5, '2099-01-01', '2026-12-01')`;
      const bills = () => client.$queryRaw`SELECT * FROM "pur_bills" ORDER BY "id"`;
      const duplicate = /23505/;

      await addBill('1', 'acme', 'INV-1001');
      await addBill('2', 'bolt', 'INV-2001');
      await addBill('3', 'cog', 'INV-1001');
      // The old index refused a number used anywhere in the organization, so there can't be
      // duplicates at one vendor for the new index to fail on.
      await expect(addBill('4', 'acme', 'INV-1001')).rejects.toThrow(duplicate);
      await expect(addBill('4', 'bolt', 'INV-1001')).rejects.toThrow(duplicate);
      const before = await bills();

      await migrate();

      expect(await bills()).toEqual(before);
      expect(await addBill('4', 'bolt', 'INV-1001')).toBe(1);
      await expect(addBill('5', 'acme', 'INV-1001')).rejects.toThrow(duplicate);
      await expect(addBill('5', 'bolt', 'INV-1001')).rejects.toThrow(duplicate);
    });
  }, 60_000);
});
