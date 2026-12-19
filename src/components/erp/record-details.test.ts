import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lineFigures, recordDetails } from './record-details';
import { configureFormatting } from './utils';

const ID = 'cmxuqksy9000xpk07zde9kf6r';

describe('recordDetails', () => {
  beforeEach(() => configureFormatting({ locale: 'en-US', timeZone: 'UTC' }));
  afterEach(() => configureFormatting({}));

  it('names the records a document belongs to and never shows database ids', () => {
    const details = recordDetails({
      id: ID, orgId: ID, customerId: ID, orderId: ID, createdBy: ID, quoteId: null, invoiceNumber: 'INV-000001',
      status: 'PAID', taxRate: '10', total: '82.5', lines: [{ id: ID }], arEntries: [{ id: ID }],
      companyDetails: { name: 'Brightline Supply' }, customerDetails: { name: 'Harbor Hotel Ltd' },
      customer: { id: ID, name: 'Harbor Hotel', notes: 'Pays late' }, order: { id: ID, orderNumber: 'SO-000001' }, creator: { name: 'Riley' },
    }, 'USD', []);

    expect(details).toEqual([
      { label: 'Customer', text: 'Harbor Hotel' },
      { label: 'Order', text: 'SO-000001' },
      { label: 'Created by', text: 'Riley' },
      { label: 'Invoice Number', text: 'INV-000001', status: false },
      { label: 'Status', text: 'PAID', status: true },
      { label: 'Tax Rate', text: '10%', status: false },
      { label: 'Total', text: '$82.50', status: false },
    ]);
  });

  it('shows a credit note with its invoice, and the day it was cancelled in every time zone', () => {
    configureFormatting({ locale: 'en-US', timeZone: 'America/Los_Angeles' });
    const details = recordDetails({
      creditNoteNumber: 'CN-000001', status: 'CANCELLED', returnedCost: '8', cancelledOn: new Date('2026-12-19T00:00:00.000Z'),
      invoice: { id: ID, invoiceNumber: 'INV-000001' }, canceller: { id: ID, name: 'Riley' },
    }, 'USD', []);

    expect(details.map(({ label, text }) => [label, text])).toEqual([
      ['Invoice', 'INV-000001'],
      ['Cancelled by', 'Riley'],
      ['Credit Note Number', 'CN-000001'],
      ['Status', 'CANCELLED'],
      ['Returned Cost', '$8.00'],
      ['Cancelled On', 'Dec 19, 2026'],
    ]);
  });

  it('shows what was credited of an invoice only if something was', () => {
    const credited = (amount: string) => recordDetails({ total: '10', creditedAmount: amount }, 'USD', []).map(({ label, text }) => [label, text]);

    expect(credited('0')).toEqual([['Total', '$10.00']]);
    expect(credited('4')).toEqual([['Total', '$10.00'], ['Credited Amount', '$4.00']]);
  });

  it('shows addresses, accounts, codes and a missing tax number in plain words', () => {
    const details = recordDetails({
      taxId: null, method: 'BANK_TRANSFER', account: { code: '1000', name: 'Cash', type: 'ASSET' },
      billingAddress: { street: '1 Pier Road', city: 'Portsmouth', country: 'US' }, shippingAddress: null,
    }, 'USD', []);

    expect(details.map(({ label, text }) => [label, text])).toEqual([
      ['Account', '1000 Cash'],
      ['Tax Id', '—'],
      ['Method', 'Bank transfer'],
      ['Billing Address', '1 Pier Road, Portsmouth, US'],
      ['Shipping Address', '—'],
    ]);
  });

  it('leaves out the order and cut-over date of records that have none', () => {
    expect(recordDetails({ invoiceNumber: 'INV-000001', order: null, openingDate: null }, 'USD', []).map(({ label }) => label))
      .toEqual(['Invoice Number']);
  });

  it('shows what an audited change replaced', () => {
    const details = recordDetails({
      action: 'UPDATE', oldValues: { name: 'Lamp', vendorId: ID }, newValues: { name: 'Desk lamp', lines: [{ quantity: 2 }] },
    }, 'USD', []);

    expect(details.map(({ label, text }) => [label, text])).toEqual([
      ['Action', 'Updated'],
      ['Before', 'Name: Lamp'],
      ['After', 'Name: Desk lamp\nLines: [{"quantity":2}]'],
    ]);
  });
});

describe('lineFigures', () => {
  beforeEach(() => configureFormatting({ locale: 'en-US' }));
  afterEach(() => configureFormatting({}));

  it.each([
    [{ quantity: '3', unitPrice: '25' }, '3 × $25.00'],
    [{ quantity: '2', unitCost: '0.125' }, '2 × $0.125'],
    [{ quantityReceived: '10', unitCost: '12.5' }, '10 × $12.50'],
    [{ quantity: '3', unitPrice: '25', creditedQuantity: '0' }, '3 × $25.00'],
    [{ quantity: '3', unitPrice: '25', creditedQuantity: '1' }, '3 × $25.00 · 1 credited'],
    [{ quantity: '1', unitPrice: '25', warehouse: { name: 'Main' } }, '1 × $25.00 · back into Main'],
    [{ oldQty: '12', newQty: '10' }, '12 counted as 10'],
    [{ debit: '75', credit: '0' }, 'Debit $75.00'],
    [{ debit: '0', credit: '7.5' }, 'Credit $7.50'],
    [{}, ''],
  ])('describes %j', (line, text) => {
    expect(lineFigures(line, 'USD')).toBe(text);
  });
});
