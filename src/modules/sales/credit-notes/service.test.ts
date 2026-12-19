import { beforeEach, describe, expect, it, vi } from 'vitest';

const erp = vi.hoisted(() => ({
  assertWarehouse: vi.fn(),
  businessDateFor: vi.fn(async () => new Date('2026-12-19T00:00:00.000Z')),
  nextDocumentNumber: vi.fn(async () => 'CN-000003'),
  writeAudit: vi.fn(),
}));
const posting = vi.hoisted(() => ({
  getAccountsByCode: vi.fn(async (_tx: unknown, _orgId: string, codes: string[]) => new Map(codes.map((code) => [code, { id: code }]))),
  postJournal: vi.fn(),
  reverseJournal: vi.fn(),
}));
const { tx } = vi.hoisted(() => ({
  tx: {
    salesInvoice: { findFirst: vi.fn(), update: vi.fn() },
    salesInvoiceLine: { update: vi.fn() },
    salesCreditNote: { create: vi.fn(), findFirst: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
    salesCustomer: { findUniqueOrThrow: vi.fn(async () => ({ name: 'Northwind', billingAddress: null, taxId: null })) },
    organization: { findUniqueOrThrow: vi.fn(async () => ({ name: 'Acme', settings: {} })) },
    finArEntry: { update: vi.fn() },
    finPaymentApplication: { findMany: vi.fn(), createMany: vi.fn() },
    finJournal: { findFirst: vi.fn(async () => ({ id: 'journal-1' })) },
    invProduct: { findMany: vi.fn(), update: vi.fn() },
    invStock: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(async () => ({})) },
    invMovement: { create: vi.fn() },
  },
}));

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    salesInvoice: { findFirst: vi.fn() },
    invWarehouse: { findMany: vi.fn() },
  },
}));
vi.mock('@/shared/db/erp', () => erp);
vi.mock('@/modules/finance/posting', () => posting);

import { db } from '@/shared/db/client';
import { prismaDecimals } from '@/test/decimals';
import { CreditNoteService } from './service';

const orgId = 'org-a';
const actorId = 'user-a';
const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

/** Three widgets at 20.00 and one hour of work at 50.00, with 10% tax: 121.00, all still to pay. */
const invoice = (changes: Record<string, unknown> = {}) => prismaDecimals({
  id: 'invoice-1', invoiceNumber: 'INV-000009', customerId: 'customer-1', customer: { name: 'Northwind' },
  status: 'SENT', issueDate: day('2026-12-01'), currency: 'USD', paidAt: null,
  subtotal: 110, taxRate: 10, taxAmount: 11, total: 121, paidAmount: 0, creditedAmount: 0, writtenOffAmount: 0,
  order: { warehouseId: 'wh-2', lines: [{ productId: 'widget', fulfillmentUnitCost: 4 }, { productId: 'work', fulfillmentUnitCost: 0 }] },
  lines: [
    {
      id: 'line-1', productId: 'widget', sku: 'W-1', name: 'Widget', unit: 'EA', quantity: 3, unitPrice: 20, discount: 0, total: 60,
      creditedQuantity: 0, creditedTotal: 0, product: { sku: 'W-2', name: 'Widget II', unit: 'EA', cost: 5, isActive: true, deletedAt: null },
    },
    {
      id: 'line-2', productId: 'work', sku: 'H-1', name: 'Work', unit: 'HR', quantity: 1, unitPrice: 50, discount: 0, total: 50,
      creditedQuantity: 0, creditedTotal: 0, product: { sku: 'H-1', name: 'Work', unit: 'HR', cost: 0, isActive: false, deletedAt: null },
    },
  ],
  creditNotes: [],
  ...changes,
});

describe('CreditNoteService', () => {
  const service = new CreditNoteService();
  const credit = (input: Partial<Parameters<typeof service.create>[1]> = {}) => service.create(orgId, {
    invoiceId: 'invoice-1', reason: 'Broken', lines: [{ invoiceLineId: 'line-1', quantity: 2, warehouseId: 'wh-1' }], ...input,
  }, actorId);

  beforeEach(() => {
    vi.clearAllMocks();
    tx.salesInvoice.findFirst.mockResolvedValue(invoice());
    tx.salesCreditNote.create.mockResolvedValue({ id: 'note-1', creditNoteNumber: 'CN-000003' });
    tx.invProduct.findMany.mockResolvedValue(prismaDecimals([{ id: 'widget', cost: 5 }]));
    // Eight widgets on hand in two warehouses.
    tx.invStock.findMany.mockResolvedValue(prismaDecimals([{ productId: 'widget', quantity: 6 }, { productId: 'widget', quantity: 2 }]));
    tx.invStock.findUnique.mockResolvedValue(prismaDecimals({ quantity: 6, reserved: 0, available: 6 }));
    tx.finPaymentApplication.findMany.mockResolvedValue([]);
  });

  it('credits revenue and tax against receivables, and the returned goods against their cost', async () => {
    await credit();

    expect(tx.salesInvoice.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'invoice-1', orgId } }));
    expect(erp.assertWarehouse).toHaveBeenCalledWith(tx, orgId, 'wh-1');
    expect(posting.postJournal).toHaveBeenCalledTimes(1);
    expect(posting.postJournal).toHaveBeenCalledWith(tx, {
      orgId,
      createdBy: actorId,
      date: day('2026-12-19'),
      description: 'Credit note CN-000003 for INV-000009',
      referenceType: 'SALES_CREDIT_NOTE',
      referenceId: 'note-1',
      lines: [
        { accountId: '4000', debit: 40, description: 'Sales revenue credited' },
        { accountId: '2100', debit: 4, description: 'Sales tax credited' },
        { accountId: '1100', credit: 44, description: 'Accounts receivable' },
        { accountId: '1200', debit: 8, description: 'Goods returned to inventory' },
        { accountId: '5000', credit: 8, description: 'Cost of goods sold' },
      ],
    });
  });

  it('takes the goods back at the cost they left with and averages it into the product cost', async () => {
    await credit();

    expect(tx.invMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId, productId: 'widget', warehouseId: 'wh-1', type: 'IN', quantity: 2, quantityBefore: 6, quantityAfter: 8,
        referenceType: 'SALES_CREDIT_NOTE', referenceId: 'note-1', reason: 'Returned with CN-000003',
      }),
    });
    // 8 at 5.00 and 2 at 4.00.
    expect(tx.invProduct.update).toHaveBeenCalledWith({ where: { id: 'widget', orgId }, data: { cost: 4.8 } });
    expect(tx.salesCreditNote.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId, customerId: 'customer-1', invoiceId: 'invoice-1', creditNoteNumber: 'CN-000003', reason: 'Broken', createdBy: actorId,
        subtotal: 40, taxRate: 10, taxAmount: 4, total: 44, returnedCost: 8,
        companyDetails: expect.objectContaining({ name: 'Acme' }), customerDetails: expect.objectContaining({ name: 'Northwind' }),
        lines: {
          create: [{
            invoiceLineId: 'line-1', productId: 'widget', lineNumber: 1, sku: 'W-1', name: 'Widget', unit: 'EA',
            quantity: 2, unitPrice: 20, discount: 0, total: 40, warehouseId: 'wh-1', unitCost: 4, productCostBefore: 5,
          }],
        },
      }),
    });
  });

  it('takes the credit off what is still to pay', async () => {
    await credit();

    expect(tx.salesInvoice.update).toHaveBeenCalledWith({
      where: { id: 'invoice-1' }, data: { creditedAmount: 44, paidAmount: 0, status: 'SENT', paidAt: null },
    });
    expect(tx.finArEntry.update).toHaveBeenCalledWith({ where: { invoiceId: 'invoice-1' }, data: { balance: { increment: -44 } } });
    expect(tx.salesInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'line-1' }, data: { creditedQuantity: { increment: 2 }, creditedTotal: { increment: 40 } },
    });
    expect(tx.finPaymentApplication.createMany).not.toHaveBeenCalled();
  });

  it('releases what was already paid, so that it is on account again', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(invoice({ status: 'PARTIAL', paidAmount: 100 }));
    tx.finPaymentApplication.findMany.mockResolvedValue(prismaDecimals([{ paymentId: 'payment-1', amount: 100, appliedOn: day('2026-12-10') }]));

    await credit();

    // 21.00 were still to pay; the other 23.00 of the 44.00 had been paid.
    expect(tx.finPaymentApplication.createMany).toHaveBeenCalledWith({
      data: [{ paymentId: 'payment-1', invoiceId: 'invoice-1', creditNoteId: 'note-1', amount: -23, appliedOn: day('2026-12-19') }],
    });
    expect(tx.salesInvoice.update).toHaveBeenCalledWith({
      where: { id: 'invoice-1' }, data: { creditedAmount: 44, paidAmount: 77, status: 'PAID', paidAt: expect.any(Date) },
    });
    expect(tx.finArEntry.update).toHaveBeenCalledWith({ where: { invoiceId: 'invoice-1' }, data: { balance: { increment: -21 } } });
    expect(erp.writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({
      entityType: 'FinPayment', entityId: 'payment-1', action: 'RELEASE',
      newValues: { released: 23, invoiceNumber: 'INV-000009', creditNoteNumber: 'CN-000003' },
    }));
  });

  it('credits only what was not written off', async () => {
    // 10.00 of 121.00 are still to pay and 70.00 were paid; the other 41.00 are written off.
    tx.salesInvoice.findFirst.mockResolvedValue(invoice({ status: 'PARTIAL', paidAmount: 70, writtenOffAmount: 41 }));
    const lines = [{ invoiceLineId: 'line-1', quantity: 2 }, { invoiceLineId: 'line-2', quantity: 1 }];

    await expect(credit({ lines })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: '41.00 of this invoice was written off, so only 80.00 of it can be credited. Undo the write-off to credit more',
    });
    expect(tx.salesCreditNote.create).not.toHaveBeenCalled();
  });

  it('posts no cost when the goods stay with the customer', async () => {
    await credit({ lines: [{ invoiceLineId: 'line-1', quantity: 3, unitPrice: 2.5 }] });

    expect(tx.invMovement.create).not.toHaveBeenCalled();
    expect(posting.postJournal.mock.calls[0][1].lines.map((line: { debit?: unknown; credit?: unknown }) => line.debit ?? line.credit))
      .toEqual([7.5, 0.75, 8.25, 0, 0]);
  });

  it.each([
    ['a draft', { status: 'DRAFT' }, 'This invoice has not been issued. Edit or cancel the draft instead'],
    ['a cancelled invoice', { status: 'CANCELLED' }, 'A cancelled invoice cannot be credited'],
  ])('does not credit %s', async (_what, changes, message) => {
    tx.salesInvoice.findFirst.mockResolvedValue(invoice(changes));

    await expect(credit()).rejects.toMatchObject({ code: 'CONFLICT', message });
    expect(posting.postJournal).not.toHaveBeenCalled();
  });

  it.each([
    ['2026-11-30', 'The date cannot be before the date of the invoice, 2026-12-01'],
    ['2026-12-20', 'The date cannot be in the future'],
  ])('cannot be dated %s', async (date, message) => {
    await expect(credit({ date: day(date) })).rejects.toThrow(message);
    await credit({ date: day('2026-12-01') });
    expect(posting.postJournal).toHaveBeenCalledWith(tx, expect.objectContaining({ date: day('2026-12-01') }));
  });

  it('says why goods cannot come back', async () => {
    await expect(credit({ lines: [{ invoiceLineId: 'line-2', quantity: 1, warehouseId: 'wh-1' }] }))
      .rejects.toThrow('Work is no longer an active product, so it cannot come back into stock.');
    // An invoice that bills no shipment, such as an opening balance.
    tx.salesInvoice.findFirst.mockResolvedValue(invoice({ order: null }));
    await expect(credit()).rejects.toThrow('Widget was not shipped with this invoice, so its cost is not known.');
  });

  it('does not create a credit note that credits nothing', async () => {
    await expect(credit({ lines: [{ invoiceLineId: 'line-1', quantity: 1, unitPrice: 0 }] })).rejects.toThrow('This would credit nothing.');
    expect(tx.salesCreditNote.create).not.toHaveBeenCalled();
  });

  it('previews the totals and what they settle without saving anything', async () => {
    vi.mocked(db.salesInvoice.findFirst).mockResolvedValue(invoice({ status: 'PARTIAL', paidAmount: 100 }) as never);

    await expect(service.preview(orgId, 'invoice-1', [{ invoiceLineId: 'line-1', quantity: 2 }])).resolves.toEqual({
      currency: 'USD', subtotal: 40, taxRate: 10, taxAmount: 4, total: 44, balanceAfter: 0, toAccount: 23,
    });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('offers what is left to credit, with the warehouse the goods came from first', async () => {
    vi.mocked(db.salesInvoice.findFirst).mockResolvedValue(invoice({
      creditedAmount: 22,
      lines: [{ ...invoice().lines[0], creditedQuantity: 1, creditedTotal: 20 }, invoice().lines[1]],
    }) as never);
    vi.mocked(db.invWarehouse.findMany).mockResolvedValue([{ id: 'wh-1', name: 'Annex' }, { id: 'wh-2', name: 'Main' }] as never);

    const { balance, lines, warehouses } = await service.creditable(orgId, 'invoice-1');

    expect(balance).toEqual(99);
    expect(lines.map((line) => [line.name, line.quantityLeft, line.canComeBack])).toEqual([['Widget', 2, true], ['Work', 1, false]]);
    expect(warehouses.map((warehouse) => warehouse.id)).toEqual(['wh-2', 'wh-1']);
    expect(db.invWarehouse.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId, isActive: true, deletedAt: null } }));
  });

  describe('cancel', () => {
    /** The credit note over two widgets, which released 23.00 of a payment. */
    const creditNote = (payment: Record<string, unknown> = {}, changes: Record<string, unknown> = {}) => prismaDecimals({
      id: 'note-1', creditNoteNumber: 'CN-000003', status: 'ISSUED', date: day('2026-12-10'), total: 44, returnedCost: 8,
      invoice: {
        id: 'invoice-1', invoiceNumber: 'INV-000009', total: 121, paidAmount: 77, creditedAmount: 44, status: 'PAID', paidAt: day('2026-12-10'),
      },
      lines: [{
        invoiceLineId: 'line-1', productId: 'widget', name: 'Widget', quantity: 2, total: 40,
        warehouseId: 'wh-1', warehouse: { name: 'Main' }, unitCost: 4, productCostBefore: 5,
      }],
      paymentApplications: [{
        paymentId: 'payment-1', amount: -23, appliedOn: day('2026-12-10'),
        payment: {
          id: 'payment-1', date: day('2026-12-05'), amount: 100, reversedAt: null, refunds: [],
          applications: [{ amount: 100 }, { amount: -23 }], ...payment,
        },
      }],
      ...changes,
    });
    const cancel = () => service.cancel(orgId, 'note-1', 'Wrong customer', actorId);

    beforeEach(() => {
      tx.salesCreditNote.findFirst.mockResolvedValue(creditNote());
      // The eight widgets from before and the two that came back.
      tx.invProduct.findMany.mockResolvedValue(prismaDecimals([{ id: 'widget', cost: 4.8 }]));
      tx.invStock.findMany.mockResolvedValue(prismaDecimals([{ productId: 'widget', quantity: 10 }]));
      tx.invStock.findUnique.mockResolvedValue(prismaDecimals({ quantity: 8, reserved: 0, available: 8 }));
    });

    it('undoes the effects on stock, ledger, payments and the invoice', async () => {
      await cancel();

      expect(posting.reverseJournal).toHaveBeenCalledWith(tx, orgId, 'journal-1', actorId, 'Credit note CN-000003 cancelled');
      expect(tx.invMovement.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ type: 'OUT', quantity: -2, warehouseId: 'wh-1', referenceType: 'SALES_CREDIT_NOTE_CANCELLATION', referenceId: 'note-1' }),
      });
      expect(tx.invProduct.update).toHaveBeenCalledWith({ where: { id: 'widget', orgId }, data: { cost: 5 } });
      expect(tx.finPaymentApplication.createMany).toHaveBeenCalledWith({
        data: [{ paymentId: 'payment-1', invoiceId: 'invoice-1', creditNoteId: 'note-1', amount: 23, appliedOn: day('2026-12-19') }],
      });
      expect(tx.salesInvoice.update).toHaveBeenCalledWith({
        where: { id: 'invoice-1' }, data: { creditedAmount: 0, paidAmount: 100, status: 'PARTIAL', paidAt: null },
      });
      expect(tx.finArEntry.update).toHaveBeenCalledWith({ where: { invoiceId: 'invoice-1' }, data: { balance: { increment: 21 } } });
      expect(tx.salesInvoiceLine.update).toHaveBeenCalledWith({
        where: { id: 'line-1' }, data: { creditedQuantity: { decrement: 2 }, creditedTotal: { decrement: 40 } },
      });
      expect(tx.salesCreditNote.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'note-1' },
        data: { status: 'CANCELLED', cancelledOn: day('2026-12-19'), cancelledBy: actorId, cancellationReason: 'Wrong customer' },
      }));
    });

    it('leaves the amount to be paid again if the payment was reversed since', async () => {
      tx.salesCreditNote.findFirst.mockResolvedValue(creditNote({ reversedAt: new Date() }, {
        invoice: { id: 'invoice-1', total: 121, paidAmount: 0, creditedAmount: 44, status: 'SENT', paidAt: null },
      }));

      await cancel();

      expect(tx.salesInvoice.update).toHaveBeenCalledWith({
        where: { id: 'invoice-1' }, data: { creditedAmount: 0, paidAmount: 0, status: 'SENT', paidAt: null },
      });
      expect(tx.finArEntry.update).toHaveBeenCalledWith({ where: { invoiceId: 'invoice-1' }, data: { balance: { increment: 44 } } });
    });

    it.each([
      ['refunded', { refunds: [{ amount: 23 }] }, '23.00 of it'],
      ['applied to another invoice', { applications: [{ amount: 100 }, { amount: -23 }, { amount: 5 }] }, '5.00 of it'],
    ])('is refused once the released money was %s', async (_how, payment, amount) => {
      tx.salesCreditNote.findFirst.mockResolvedValue(creditNote(payment));

      await expect(cancel()).rejects.toMatchObject({
        code: 'CONFLICT',
        message: `This credit note put 23.00 of the payment of 2026-12-05 on the customer's account, and ${amount} has been refunded or ` +
          'applied to another invoice since. If the customer owes the amount after all, invoice it with a new order.',
      });
      expect(posting.reverseJournal).not.toHaveBeenCalled();
    });

    it('is refused once the goods are gone, or their cost cannot be taken out any more', async () => {
      tx.invStock.findUnique.mockResolvedValue(prismaDecimals({ quantity: 4, reserved: 3, available: 1 }));
      await expect(cancel()).rejects.toThrow(
        'Main has only 1 Widget free now, but 2 came back to it. The others were sold, reserved or moved since. If the customer owes'
      );

      // Only these two are left, but on average they are worth 2.50 each instead of 4.00.
      tx.invStock.findUnique.mockResolvedValue(prismaDecimals({ quantity: 2, reserved: 0, available: 2 }));
      tx.invStock.findMany.mockResolvedValue(prismaDecimals([{ productId: 'widget', quantity: 2 }]));
      tx.invProduct.findMany.mockResolvedValue(prismaDecimals([{ id: 'widget', cost: 2.5 }]));
      await expect(cancel()).rejects.toThrow('The cost of Widget in stock has changed too much since these goods came back.');
    });

    it('happens once', async () => {
      tx.salesCreditNote.findFirst.mockResolvedValue(creditNote({}, { status: 'CANCELLED' }));
      await expect(cancel()).rejects.toThrow('This credit note is already cancelled');
      tx.salesCreditNote.findFirst.mockResolvedValue(null);
      await expect(cancel()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });
});
