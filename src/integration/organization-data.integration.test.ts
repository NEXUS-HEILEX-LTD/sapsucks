import { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as downloadExport } from '@/app/api/organization/export/route';
import { hashInviteCode } from '@/core/auth/registration-invite';
import { reopenOrganization } from '@/modules/admin/organization-closing';
import { countOrganizationRows, deleteClosedOrganization } from '@/modules/admin/organization-deletion';
import { exportOrganization } from '@/modules/admin/organization-export';
import { db } from '@/shared/db/client';
import { createBusiness, DUE_DATE } from './business';
import { databaseAvailable, removeCreatedOrganizations } from './support';

afterAll(removeCreatedOrganizations);

type Organization = Awaited<ReturnType<typeof busyOrganization>>;

/** An organization with at least one row in every table, nearly all made the way its users would. */
async function busyOrganization(label: string) {
  const business = await createBusiness(label);
  const { caller, orgId, runId, warehouse, product, customer, vendor } = business;
  const date = new Date('2026-11-02T00:00:00.000Z');

  await caller.admin.users.create({
    email: `viewer-${runId}@integration.example`,
    name: 'Viewer',
    password: 'Integration-Viewer-Password-2026!',
    role: 'VIEWER',
  });
  const priceList = await caller.sales.pricing.priceLists.create({ name: 'Standard', isDefault: true });
  await caller.sales.pricing.prices.set({ priceListId: priceList.id, productId: product.id, unitPrice: 20 });
  await caller.sales.customers.update({ id: customer.id, priceListId: priceList.id });
  await caller.inventory.adjustments.create({
    warehouseId: warehouse.id, reason: 'CYCLE_COUNT', lines: [{ productId: product.id, newQuantity: 7 }],
  });

  const purchaseOrder = await business.approvedPurchaseOrder();
  await business.receive(purchaseOrder);
  const bill = await business.bill(purchaseOrder);
  await caller.finance.payments.createVendor({
    vendorId: vendor.id, amount: 4, method: 'ACH', date, applications: [{ billId: bill.id, amount: 4 }],
  });

  const quote = await caller.sales.quotes.create({
    customerId: customer.id, lines: [{ productId: product.id, quantity: 2, unitPrice: 20.25 }],
  });
  await caller.sales.quotes.updateStatus({ id: quote.id, status: 'SENT' });
  await caller.sales.quotes.updateStatus({ id: quote.id, status: 'ACCEPTED' });
  const order = await caller.sales.orders.createFromQuote({ quoteId: quote.id, warehouseId: warehouse.id });
  await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
  await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
  const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: DUE_DATE });
  await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
  const payment = await caller.finance.payments.createCustomer({
    customerId: customer.id, amount: 50, method: 'ACH', date, applications: [{ invoiceId: invoice.id, amount: 40 }],
  });
  const [{ id: expenses }] = await caller.sales.invoices.writeOffAccounts();
  await caller.sales.invoices.writeOff({ invoiceId: invoice.id, amount: 0.5, accountId: expenses, reason: 'Never paid' });
  await caller.finance.payments.refund({ id: payment.id, amount: 9.5, method: 'ACH' });
  await caller.sales.creditNotes.create({
    invoiceId: invoice.id, reason: 'Broken', lines: [{ invoiceLineId: invoice.lines[0].id, quantity: 1, warehouseId: warehouse.id }],
  });

  // What it brought over from its previous system has no order and no lines.
  await caller.finance.openingBalances.setCutOverDate({ date });
  const open = { issueDate: date, dueDate: DUE_DATE, amount: 12.5 };
  await caller.finance.openingBalances.invoices.enter({ ...open, customerId: customer.id, invoiceNumber: 'OLD-1' });
  await caller.finance.openingBalances.bills.enter({ ...open, vendorId: vendor.id, billNumber: 'OLD-2' });
  const lamp = await caller.inventory.products.create({ sku: 'OLD-3', name: 'Desk lamp' });
  await caller.finance.openingBalances.stock.enter({ productId: lamp.id, warehouseId: warehouse.id, quantity: 5, unitCost: 2.5 });

  // A journal and its reversal, which refers to it.
  const accounts = await db.finAccount.findMany({ where: { orgId, code: { in: ['1000', '3000'] } }, orderBy: { code: 'asc' } });
  const journal = await caller.finance.journalEntries.create({
    date,
    description: 'Owner contribution',
    lines: [{ accountId: accounts[0].id, debit: 10, credit: 0 }, { accountId: accounts[1].id, debit: 0, credit: 10 }],
  });
  await caller.finance.journalEntries.post({ id: journal.id });
  await caller.finance.journalEntries.reverse({ id: journal.id, reason: 'Entered twice' });

  // Tests register while sign-up is open, so the invite is added here.
  await db.registrationInvite.create({
    data: { orgId, codeHash: hashInviteCode(runId), expiresAt: DUE_DATE },
  });
  return business;
}

interface TableRows {
  table: string;
  /** The Prisma model of the table, if schema.prisma has one. */
  model: string | undefined;
  ids: string[];
}

/**
 * The ids of the organization's rows in every table. How a table leads to the organization is read
 * from the database itself, not from the list the application uses: an org_id column, or a foreign
 * key that cascades from a table that has one.
 */
async function rowsInDatabase(orgId: string): Promise<TableRows[]> {
  const tables = await db.$queryRaw<Array<{ table: string; hasOrgId: boolean; column: string | null; parent: string | null }>>`
    SELECT c.relname::text AS "table",
      EXISTS (
        SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
      ) AS "hasOrgId",
      cascade."column", cascade."parent"
    FROM pg_class c
    LEFT JOIN LATERAL (
      SELECT a.attname::text AS "column", p.relname::text AS "parent"
      FROM pg_constraint k
      JOIN pg_class p ON p.oid = k.confrelid
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
      WHERE k.conrelid = c.oid AND k.contype = 'f' AND k.confdeltype = 'c'
      LIMIT 1
    ) cascade ON true
    WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
    ORDER BY c.relname`;

  const result: TableRows[] = [];
  for (const { table, hasOrgId, column, parent } of tables) {
    const condition = table === 'organizations' ? 't."id" = $1'
      : hasOrgId ? 't."org_id" = $1'
        : `EXISTS (SELECT 1 FROM "${parent}" p WHERE p."id" = t."${column}" AND p."org_id" = $1)`;
    const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(`SELECT t."id" FROM "${table}" t WHERE ${condition}`, orgId);
    result.push({
      table,
      model: Prisma.dmmf.datamodel.models.find((model) => model.dbName === table)?.name,
      ids: rows.map((row) => row.id).sort(),
    });
  }
  return result;
}

async function exportedText(orgId: string): Promise<string> {
  let text = '';
  await exportOrganization(orgId, async (part) => { text += part; });
  return text;
}

describe.skipIf(!databaseAvailable)('organization data on PostgreSQL', () => {
  let mine: Organization;
  let theirs: Organization;

  beforeAll(async () => {
    mine = await busyOrganization('Mine');
    theirs = await busyOrganization('Theirs');
    // More rows than one read returns.
    await db.salesCustomer.createMany({
      data: Array.from({ length: 600 }, (_, index) => ({ orgId: mine.orgId, name: `Customer ${index}` })),
    });
  }, 60_000);

  it("exports every row of every table, and nothing of anyone else's", async () => {
    const text = await exportedText(mine.orgId);
    const { tables, ...header } = JSON.parse(text) as { tables: Record<string, Array<Record<string, unknown>>> };
    expect(header).toEqual({ format: 'sapsucks-organization', version: 1, exportedAt: expect.any(String) });

    const problems: string[] = [];
    for (const { table, model, ids } of await rowsInDatabase(mine.orgId)) {
      if (ids.length === 0) {
        problems.push(`${table} has no row to check: add one in busyOrganization()`);
      } else if (model === 'RefreshToken') {
        if (model in tables) problems.push('refresh_tokens holds secrets and must not be exported');
      } else if (!model || !(model in tables)) {
        problems.push(`${table} is not exported: add it to ORGANIZATION_TABLES`);
      } else if (JSON.stringify(tables[model].map((row) => row.id).sort()) !== JSON.stringify(ids)) {
        problems.push(`${table} has ${ids.length} rows, but the export has ${tables[model].length}`);
      }
    }
    expect(problems).toEqual([]);

    const foreign = (await rowsInDatabase(theirs.orgId)).flatMap(({ ids }) => ids);
    expect(foreign.length).toBeGreaterThan(50);
    expect(foreign.filter((id) => text.includes(id))).toEqual([]);

    // Amounts are exact, dates are ISO, and settings and audit values keep their structure.
    expect(tables.SalesOrder).toEqual([expect.objectContaining({ total: '40.5', status: 'SHIPPED' })]);
    const issued = tables.SalesInvoice.find((invoice) => invoice.openingDate === null);
    expect(issued).toMatchObject({
      companyDetails: { name: `Mine Tenant ${mine.runId}` }, customerDetails: { name: 'Mine customer' },
    });
    expect(tables.SalesInvoice).toEqual(expect.arrayContaining([issued, expect.objectContaining({
      invoiceNumber: 'OLD-1', total: '12.5', orderId: null, openingDate: '2026-11-02T00:00:00.000Z',
    })]));
    expect(tables.SalesInvoiceLine).toEqual([expect.objectContaining({ sku: 'Mine-WIDGET', name: 'Mine widget', unit: 'EA' })]);
    expect(tables.SalesCreditNote).toEqual([expect.objectContaining({
      creditNoteNumber: 'CN-000001', total: '20.25', customerDetails: expect.objectContaining({ name: 'Mine customer' }),
    })]);
    expect(tables.Organization[0]).toMatchObject({ id: mine.orgId, settings: { defaultPriceListId: expect.any(String) } });
    expect(tables.FinPayment.map((row) => row.date)).toEqual([
      expect.stringMatching(/^\d{4}-\d\d-\d\dT00:00:00\.000Z$/),
      expect.stringMatching(/^\d{4}-\d\d-\d\dT00:00:00\.000Z$/),
    ]);
  });

  it('leaves out password hashes, recovery and invite digests, and sessions', async () => {
    const text = await exportedText(mine.orgId);
    const organization = await db.organization.findUniqueOrThrow({
      where: { id: mine.orgId },
      include: { invite: true, users: { include: { refreshTokens: true } } },
    });
    const secrets = [
      organization.ownerRecoveryCodeHash,
      organization.invite?.codeHash,
      ...organization.users.flatMap((user) => [user.passwordHash, ...user.refreshTokens.flatMap((token) => [token.tokenHash, token.family])]),
    ];
    expect(secrets.length).toBeGreaterThanOrEqual(6);
    expect(secrets.every(Boolean)).toBe(true);
    expect(secrets.filter((secret) => text.includes(secret!))).toEqual([]);
    expect(text).not.toMatch(/passwordHash|codeHash|CodeHash|tokenHash/);
  });

  it('shows one moment, whatever is saved while it runs', async () => {
    let text = '';
    let added: { id: string } | undefined;
    await exportOrganization(mine.orgId, async (part) => {
      text += part;
      added ??= text.includes('"User":') ? await mine.caller.sales.customers.create({ name: 'Came too late' }) : undefined;
    });

    expect(added).toBeDefined();
    expect(text).not.toContain(added!.id);
    expect(await exportedText(mine.orgId)).toContain(added!.id);
  });

  it('downloads for the signed-in owner and records it', async () => {
    const request = (accessToken: string) => new NextRequest('http://localhost:8877/api/organization/export', {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'user-agent': 'vitest' },
    });
    expect((await downloadExport(request('not-a-session'))).status).toBe(401);

    const response = await downloadExport(request(mine.registration.accessToken));

    expect(response.status).toBe(200);
    const { tables } = await response.json();
    expect(tables.Organization.map((row: { id: string }) => row.id)).toEqual([mine.orgId]);
    // The export contains its own audit record, because that is written first.
    const events = await db.auditLog.findMany({ where: { orgId: mine.orgId, action: 'EXPORT' } });
    expect(events).toEqual([expect.objectContaining({
      userId: mine.registration.user.id, entityType: 'Organization', entityId: mine.orgId, userAgent: 'vitest', ipAddress: null,
    })]);
    expect(tables.AuditLog.map((row: { id: string }) => row.id)).toContain(events[0].id);
  });

  it('can look up what refers to a row without reading whole tables', async () => {
    // Deleting a row makes PostgreSQL look for rows that refer to it. An organization has few rows
    // in these tables, so reading another table once for each of them is fine.
    const small = ['organizations', 'users', 'inv_warehouses', 'fin_accounts', 'sales_price_lists'];
    const unindexed = await db.$queryRaw<Array<{ column: string }>>`
      SELECT c.relname::text || '.' || a.attname::text AS "column"
      FROM pg_constraint k
      JOIN pg_class c ON c.oid = k.conrelid
      JOIN pg_class p ON p.oid = k.confrelid
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
      WHERE k.contype = 'f' AND k.connamespace = current_schema()::regnamespace
        AND p.relname::text <> ALL (${small}::text[])
        AND NOT EXISTS (
          SELECT 1 FROM pg_index i WHERE i.indrelid = k.conrelid AND i.indkey[0] = k.conkey[1] AND i.indpred IS NULL
        )
      ORDER BY 1`;
    expect(unindexed.map(({ column }) => `${column} needs an index (@@index in schema.prisma)`)).toEqual([]);
  });

  it('deletes every row of a closed organization, and nothing else', async () => {
    const leaving = await busyOrganization('Leaving');
    const { slug } = await db.organization.findUniqueOrThrow({ where: { id: leaving.orgId } });
    const days = (count: number) => new Date(Date.now() - count * 86_400_000);
    const closedSince = (closedAt: Date) => db.organization.update({ where: { id: leaving.orgId }, data: { closedAt } });
    const before = await rowsInDatabase(leaving.orgId);
    const others = await rowsInDatabase(theirs.orgId);

    // Not while it is open, reopened or closed too recently.
    const refusal = { code: 'CONFLICT', message: expect.stringContaining('Nothing was deleted') };
    await expect(deleteClosedOrganization(leaving.orgId, 0)).rejects.toMatchObject(refusal);
    await closedSince(days(100));
    await expect(deleteClosedOrganization(leaving.orgId, 101)).rejects.toMatchObject(refusal);
    await reopenOrganization(slug);
    await expect(deleteClosedOrganization(leaving.orgId, 99)).rejects.toMatchObject(refusal);
    await closedSince(days(100));

    // All or nothing: a row elsewhere that refers to this organization stops the deletion halfway.
    const [product, quote] = await Promise.all([
      db.invProduct.findFirstOrThrow({ where: { orgId: leaving.orgId } }),
      db.salesQuote.findFirstOrThrow({ where: { orgId: theirs.orgId } }),
    ]);
    const stray = await db.salesQuoteLine.create({
      data: { quoteId: quote.id, productId: product.id, quantity: 1, unitPrice: 1, total: 1 },
    });
    await expect(deleteClosedOrganization(leaving.orgId, 99)).rejects.toMatchObject({ code: 'P2003' });
    await db.salesQuoteLine.delete({ where: { id: stray.id } });
    const eventsAdded = 1; // The reopening above.
    const total = (tables: TableRows[]) => tables.reduce((sum, { ids }) => sum + ids.length, 0);
    expect(total(await rowsInDatabase(leaving.orgId))).toBe(total(before) + eventsAdded);

    const announced = await countOrganizationRows(leaving.orgId);
    const deleted = await deleteClosedOrganization(leaving.orgId, 99);

    expect(deleted.toReversed()).toEqual(announced);
    expect(announced.map(({ model }) => model).sort()).toEqual(before.map(({ model }) => model).sort());
    expect(announced.reduce((sum, { rows }) => sum + rows, 0)).toBe(total(before) + eventsAdded);
    for (const { table, ids } of before) {
      const left = await db.$queryRawUnsafe<unknown[]>(`SELECT "id" FROM "${table}" WHERE "id" = ANY($1)`, ids);
      expect({ table, left }).toEqual({ table, left: [] });
    }
    expect(await rowsInDatabase(theirs.orgId)).toEqual(others);
  }, 30_000);
});
