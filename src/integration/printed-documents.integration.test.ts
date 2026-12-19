import superjson from 'superjson';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { printableInvoice, printablePurchaseOrder, printableQuote } from '@/components/erp/printable-document';
import { configureFormatting } from '@/components/erp/utils';
import { db } from '@/shared/db/client';
import { databaseAvailable, registerOrganization, removeCreatedOrganizations } from './support';

afterAll(removeCreatedOrganizations);

/** A response as the browser receives it: decimals arrive as text, dates as dates. */
function received<T>(response: T): T {
  return superjson.parse<T>(superjson.stringify(response));
}

describe.skipIf(!databaseAvailable)('company details on PostgreSQL', () => {
  it('keeps company details per organization and audits only the ones that changed', async () => {
    const { runId, orgId, caller } = await registerOrganization('Company Details');
    const other = await registerOrganization('Other Company');
    const details = {
      address: { street: '1 Main Street', city: 'Springfield', state: 'IL', zip: '62701', country: 'US' },
      taxId: 'US-123',
      email: 'billing@example.com',
      phone: '+1 555 0100',
      paymentInstructions: 'Example Bank\nAccount 42',
    };

    await caller.admin.organization.update({ settings: details });
    // The settings page sends every detail again with each save. PostgreSQL returns the parts of
    // the stored address in its own order, which must not look like a change.
    await caller.admin.organization.update({ settings: { ...details, phone: null } });

    const events = await db.auditLog.findMany({
      where: { orgId, entityType: 'Organization', action: 'UPDATE' },
      orderBy: [{ timestamp: 'asc' }, { id: 'asc' }],
      select: { oldValues: true, newValues: true },
    });
    expect(events).toEqual([
      { oldValues: { address: null, taxId: null, email: null, phone: null, paymentInstructions: null }, newValues: details },
      { oldValues: { phone: '+1 555 0100' }, newValues: { phone: null } },
    ]);
    expect(await caller.admin.organization.companyDetails()).toEqual({
      name: `Company Details Tenant ${runId}`, ...details, phone: null,
    });
    expect(await other.caller.admin.organization.companyDetails()).toEqual({
      name: `Other Company Tenant ${other.runId}`,
      address: null, taxId: null, email: null, phone: null, paymentInstructions: null,
    });
  });
});

describe.skipIf(!databaseAvailable)('printed documents on PostgreSQL', () => {
  afterEach(() => configureFormatting({}));

  it('prints the documents that the API returns for their numbers, each organization its own', async () => {
    configureFormatting({ locale: 'en-US', timeZone: 'UTC' });
    const { caller } = await registerOrganization('Printing');
    const other = await registerOrganization('Other Printing');
    const warehouse = await caller.inventory.warehouses.create({
      code: 'MAIN', name: 'Main Warehouse', address: { street: '4 Depot Road', city: 'Reno', state: 'NV', zip: '89501' },
    });
    const widget = await caller.inventory.products.create({ sku: 'W-1', name: 'Widget', cost: 4.4321 });
    const bracket = await caller.inventory.products.create({ sku: 'B-2', name: 'Bracket', unit: 'BOX', cost: 4.4321 });
    const customer = await caller.sales.customers.create({
      name: 'Northwind', taxId: 'NW-9', notes: 'Internal: pays late',
      billingAddress: { street: '2 Harbor Road', city: 'Portland', state: 'OR', zip: '97201', country: 'US' },
    });
    const vendor = await caller.purchasing.vendors.create({ code: 'SUP', name: 'Supply Co.', taxId: 'V-55', notes: 'Internal: negotiate' });
    const billTo = { name: 'Northwind', taxId: 'NW-9', address: ['2 Harbor Road', 'Portland, OR 97201', 'US'] };
    const lines = [
      { sku: 'W-1', name: 'Widget', quantity: '2.5', unit: 'EA', unitPrice: '$10.3333', discount: '12.5%', total: '$22.60' },
      { sku: 'B-2', name: 'Bracket', quantity: '1,000', unit: 'BOX', unitPrice: '$1.00', discount: undefined, total: '$1,000.00' },
    ];
    const totals = [
      { label: 'Subtotal', value: '$1,022.60' },
      { label: 'Tax (8.875%)', value: '$90.76' },
      { label: 'Total (USD)', value: '$1,113.36', strong: true },
    ];

    const { id: quoteId } = await caller.sales.quotes.create({
      customerId: customer.id,
      taxRate: 8.875,
      notes: 'Prices hold for 30 days.',
      lines: [
        { productId: widget.id, quantity: 2.5, unitPrice: 10.3333, discount: 12.5 },
        { productId: bracket.id, quantity: 1_000, unitPrice: 1 },
      ],
    });
    // Both organizations number their documents from 1.
    await expect(other.caller.sales.quotes.getByNumber({ quoteNumber: 'QT-000001' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const quote = printableQuote(received(await caller.sales.quotes.getByNumber({ quoteNumber: 'QT-000001' })));
    expect(quote).toMatchObject({
      title: 'Quote', number: 'QT-000001', mark: { label: 'Draft' }, parties: [billTo], lines, totals, notes: 'Prices hold for 30 days.',
    });

    await caller.sales.quotes.updateStatus({ id: quoteId, status: 'SENT' });
    await caller.sales.quotes.updateStatus({ id: quoteId, status: 'ACCEPTED' });
    for (const product of [widget, bracket]) {
      await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 1_000, type: 'IN' });
    }
    const order = await caller.sales.orders.createFromQuote({ quoteId });
    // QT, SO, INV and PO are the prefixes that the settings page shows for a new organization.
    expect(order.orderNumber).toBe('SO-000001');
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
    const { id: invoiceId } = await caller.sales.invoices.createFromOrder({
      orderId: order.id, dueDate: new Date(Date.now() + 30 * 86_400_000),
    });
    await caller.sales.invoices.updateStatus({ id: invoiceId, status: 'SENT' });
    await caller.sales.invoices.recordPayment({ id: invoiceId, amount: 100.1 });
    const invoice = printableInvoice(received(await caller.sales.invoices.getByNumber({ invoiceNumber: 'INV-000001' })));
    expect(invoice).toMatchObject({
      title: 'Invoice', number: 'INV-000001', mark: undefined, parties: [billTo], lines, payable: true,
      totals: [...totals, { label: 'Paid', value: '$100.10' }, { label: 'Balance due (USD)', value: '$1,013.26', strong: true }],
      // The quote's notes came along through the order, as its form says.
      notes: 'Prices hold for 30 days.',
    });
    expect(invoice.facts.at(-1)).toEqual({ label: 'Status', value: 'Partially paid' });

    await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      lines: [bracket, widget, bracket].map((product, index) => ({ productId: product.id, quantity: index + 1, unitCost: 0.0333 })),
    });
    const found = received(await caller.purchasing.purchaseOrders.getByNumber({ orderNumber: 'PO-000001' }));
    const purchaseOrder = printablePurchaseOrder(found!);
    expect(purchaseOrder).toMatchObject({
      title: 'Purchase order', number: 'PO-000001', mark: { label: 'Draft' },
      parties: [
        { label: 'Vendor', name: 'Supply Co.', taxId: 'V-55', address: [] },
        { label: 'Deliver to', name: 'Main Warehouse', address: ['4 Depot Road', 'Reno, NV 89501'] },
      ],
    });
    expect(purchaseOrder.lines.map(({ name, quantity, unitPrice, total }) => [name, quantity, unitPrice, total])).toEqual([
      ['Bracket', '1', '$0.0333', '$0.03'],
      ['Widget', '2', '$0.0333', '$0.07'],
      ['Bracket', '3', '$0.0333', '$0.10'],
    ]);
    expect(await other.caller.purchasing.purchaseOrders.getByNumber({ orderNumber: 'PO-000001' })).toBeNull();
    await expect(other.caller.sales.invoices.getByNumber({ invoiceNumber: 'INV-000001' })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    for (const printed of [quote, invoice, purchaseOrder]) {
      expect(JSON.stringify(printed)).not.toMatch(/internal|4\.43/i);
    }
  });
});
