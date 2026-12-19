import superjson from 'superjson';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { printableCreditNote, printableInvoice } from '@/components/erp/printable-document';
import { configureFormatting } from '@/components/erp/utils';
import { createBusiness } from './business';
import { withDatabaseBefore } from './migrations';
import { databaseAvailable, removeCreatedOrganizations } from './support';

afterAll(removeCreatedOrganizations);

/** A response as the browser receives it: decimals arrive as text, dates as dates. */
function received<T>(response: T): T {
  return superjson.parse<T>(superjson.stringify(response));
}

describe.skipIf(!databaseAvailable)('issued documents on PostgreSQL', () => {
  afterEach(() => configureFormatting({}));

  it('print as they were sent, whatever is changed or deleted later', async () => {
    configureFormatting({ locale: 'en-US', timeZone: 'UTC' });
    const business = await createBusiness('Reprint');
    const { caller, customer, product, warehouse } = business;
    await caller.admin.organization.update({
      name: 'Acme Industries',
      settings: {
        address: { street: '1 Main Street', city: 'Springfield' }, taxId: 'US-123', email: 'billing@example.com',
        phone: '+1 555 0100', paymentInstructions: 'Example Bank\nAccount 42',
      },
    });
    const draft = await business.draftInvoice({ unitPrice: 20, taxRate: 10 });
    const print = async () =>
      printableInvoice(received(await caller.sales.invoices.getByNumber({ invoiceNumber: draft.invoiceNumber })));

    // A draft prints today's details; the company's are read when it is printed.
    await caller.sales.customers.update({ id: customer.id, name: 'Northwind', taxId: 'NW-9', billingAddress: { street: '2 Harbor Road', city: 'Portland' } });
    expect(await print()).toMatchObject({ company: undefined, parties: [{ name: 'Northwind' }], lines: [{ name: 'Reprint widget' }] });

    await caller.sales.invoices.updateStatus({ id: draft.id, status: 'SENT' });
    const sent = await print();
    expect(sent).toMatchObject({
      company: {
        name: 'Acme Industries', address: { street: '1 Main Street', city: 'Springfield' }, taxId: 'US-123', email: 'billing@example.com',
        phone: '+1 555 0100', paymentInstructions: 'Example Bank\nAccount 42',
      },
      parties: [{ label: 'Bill to', name: 'Northwind', address: ['2 Harbor Road', 'Portland'], taxId: 'NW-9' }],
      lines: [{ sku: 'Reprint-WIDGET', name: 'Reprint widget', unit: 'EA', quantity: '1' }],
    });

    await caller.admin.organization.update({
      name: 'Acme Holdings',
      settings: { address: { street: '99 New Street' }, taxId: 'US-999', email: null, phone: null, paymentInstructions: 'Other Bank' },
    });
    await caller.sales.customers.update({ id: customer.id, name: 'Southwind', taxId: null, billingAddress: null });
    await caller.inventory.products.update({ id: product.id, name: 'Gadget', unit: 'BOX' });
    expect(await print()).toEqual(sent);

    // Deleting the customer and the product takes a settled invoice and an empty stock.
    await caller.sales.invoices.recordPayment({ id: draft.id, amount: 22 });
    await caller.sales.customers.delete({ id: customer.id });
    await caller.inventory.adjustments.create({
      warehouseId: warehouse.id, reason: 'CORRECTION', lines: [{ productId: product.id, newQuantity: 0 }],
    });
    await caller.inventory.products.delete({ id: product.id });
    const { company, parties, lines, notes } = await print();
    expect({ company, parties, lines, notes }).toEqual({ company: sent.company, parties: sent.parties, lines: sent.lines, notes: sent.notes });

    // Lists don't carry what only the print page needs.
    const { data: [listed] } = await caller.sales.invoices.list({});
    expect(listed).toMatchObject({ id: draft.id, customer: { name: 'Southwind' } });
    expect(listed).not.toHaveProperty('companyDetails');
  });

  it('include credit notes, which name the goods like their invoice', async () => {
    configureFormatting({ locale: 'en-US', timeZone: 'UTC' });
    const business = await createBusiness('Credited');
    const { caller, customer, product } = business;
    await caller.admin.organization.update({ name: 'Acme Industries', settings: { taxId: 'US-123' } });
    const invoice = await business.issuedInvoice({ unitPrice: 20, taxRate: 10 });
    // The customer moves and the product is renamed before the credit note.
    await caller.sales.customers.update({ id: customer.id, billingAddress: { street: '2 Harbor Road' } });
    await caller.inventory.products.update({ id: product.id, name: 'Gadget' });
    const { creditNoteNumber } = await caller.sales.creditNotes.create({
      invoiceId: invoice.id, reason: 'Broken', lines: [{ invoiceLineId: invoice.lines[0].id, quantity: 1 }],
    });
    const print = async () => printableCreditNote(received(await caller.sales.creditNotes.getByNumber({ creditNoteNumber })));
    const sent = await print();
    expect(sent).toMatchObject({
      title: 'Credit note',
      company: { name: 'Acme Industries', taxId: 'US-123' },
      parties: [{ label: 'Credit to', name: 'Credited customer', address: ['2 Harbor Road'] }],
      lines: [{ sku: 'Credited-WIDGET', name: 'Credited widget', quantity: '1', total: '$20.00' }],
      notes: 'Broken',
    });
    expect(sent.facts).toContainEqual({ label: 'Corrects invoice', value: invoice.invoiceNumber });

    await caller.admin.organization.update({ name: 'Acme Holdings', settings: { taxId: 'US-999' } });
    await caller.inventory.products.update({ id: product.id, name: 'Gizmo', unit: 'BOX' });
    // Credited in full, the invoice doesn't keep the customer from being deleted.
    await caller.sales.customers.update({ id: customer.id, name: 'Southwind', billingAddress: null });
    await caller.sales.customers.delete({ id: customer.id });
    expect(await print()).toEqual(sent);
  });

  it('get the details as they are now if they were issued before the details were stored', async () => {
    await withDatabaseBefore('20261219140000_issued_invoice_details', async ({ client, migrate }) => {
      await client.$executeRaw`
        INSERT INTO "organizations" ("id", "name", "slug", "settings", "updated_at") VALUES
          ('org', 'Acme', 'org', '{"currency": "USD", "taxId": "US-1", "address": {"city": "Salem"}, "paymentInstructions": null}', NOW()),
          ('bare', 'Bare', 'bare', '{}', NOW())`;
      await client.$executeRaw`
        INSERT INTO "sales_customers" ("id", "org_id", "name", "tax_id", "billing_address", "updated_at") VALUES
          ('customer', 'org', 'Northwind', 'NW-9', '{"city": "Portland"}', NOW()), ('visitor', 'bare', 'Visitor', NULL, NULL, NOW())`;
      await client.$executeRaw`INSERT INTO "inv_products" ("id", "org_id", "sku", "name", "unit", "updated_at") VALUES ('product', 'org', 'W-1', 'Widget', 'BOX', NOW())`;
      const changedAt = new Date('2026-11-02T10:00:00.000Z');
      const addInvoice = async (id: string, status: string, { sentAt = null as Date | null, orgId = 'org', customerId = 'customer' } = {}) => {
        await client.$executeRaw`INSERT INTO "sales_orders" ("id", "org_id", "customer_id", "order_number", "updated_at") VALUES (${id}, ${orgId}, ${customerId}, ${id}, NOW())`;
        await client.$executeRaw`
          INSERT INTO "sales_invoices" ("id", "org_id", "customer_id", "order_id", "invoice_number", "status", "sent_at", "due_date", "updated_at")
          VALUES (${id}, ${orgId}, ${customerId}, ${id}, ${id}, ${status}::"InvoiceStatus", ${sentAt}, '2099-01-01', ${changedAt})`;
        await client.$executeRaw`INSERT INTO "sales_invoice_lines" ("id", "invoice_id", "product_id", "quantity", "unit_price", "total") VALUES (${id}, ${id}, 'product', 1, 1, 1)`;
      };
      await addInvoice('draft', 'DRAFT');
      await addInvoice('cancelled-draft', 'CANCELLED');
      await addInvoice('cancelled', 'CANCELLED', { sentAt: changedAt });
      await addInvoice('paid', 'PAID', { sentAt: changedAt });
      await addInvoice('sent', 'SENT', { sentAt: changedAt, orgId: 'bare', customerId: 'visitor' });

      await migrate();

      const nothing = { company: null, customer: null, line: { sku: null, name: null, unit: null } };
      const acme = {
        company: { name: 'Acme', address: { city: 'Salem' }, taxId: 'US-1', email: null, phone: null, paymentInstructions: null },
        customer: { name: 'Northwind', billingAddress: { city: 'Portland' }, taxId: 'NW-9' },
        line: { sku: 'W-1', name: 'Widget', unit: 'BOX' },
      };
      expect(await client.$queryRaw`
        SELECT invoice."id", invoice."company_details" AS "company", invoice."customer_details" AS "customer",
          jsonb_build_object('sku', line."sku", 'name', line."name", 'unit', line."unit") AS "line", invoice."updated_at" AS "changedAt"
        FROM "sales_invoices" AS invoice JOIN "sales_invoice_lines" AS line ON line."invoice_id" = invoice."id" ORDER BY invoice."id"`).toEqual([
        // Aging takes the time an invoice was cancelled from its last change, so that must not move.
        { id: 'cancelled', ...acme, changedAt },
        { id: 'cancelled-draft', ...nothing, changedAt },
        { id: 'draft', ...nothing, changedAt },
        { id: 'paid', ...acme, changedAt },
        {
          id: 'sent',
          company: { name: 'Bare', address: null, taxId: null, email: null, phone: null, paymentInstructions: null },
          customer: { name: 'Visitor', billingAddress: null, taxId: null },
          line: { sku: 'W-1', name: 'Widget', unit: 'BOX' },
          changedAt,
        },
      ]);
    });
  }, 60_000);
});
