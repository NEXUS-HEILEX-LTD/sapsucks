import { beforeEach, describe, expect, it, vi } from 'vitest';

const erp = vi.hoisted(() => ({
  assertBaseCurrency: vi.fn(),
  assertCustomer: vi.fn(),
  assertProducts: vi.fn(),
  businessDateFor: vi.fn(),
  nextDocumentNumber: vi.fn(),
  writeAudit: vi.fn(),
}));

const posting = vi.hoisted(() => ({
  getAccountsByCode: vi.fn(),
  postJournal: vi.fn(),
  reverseJournal: vi.fn(),
}));

const { tx } = vi.hoisted(() => ({
  tx: {
    salesInvoice: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    salesOrder: { findFirst: vi.fn() },
    finArEntry: { create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    finPayment: { create: vi.fn() },
    finJournal: { findFirst: vi.fn() },
    organization: { findUniqueOrThrow: vi.fn() },
    salesCustomer: { findUniqueOrThrow: vi.fn() },
  },
}));

const automaticStatuses = vi.hoisted(() => ({ refreshAutomaticStatuses: vi.fn(async () => []) }));
vi.mock('@/shared/db/automatic-statuses', () => automaticStatuses);

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    salesInvoice: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
    salesOrder: { findFirst: vi.fn() },
  },
}));

vi.mock('@/shared/db/erp', () => erp);
vi.mock('@/modules/finance/posting', () => posting);
const openingBalances = vi.hoisted(() => ({ cancelOpeningDocument: vi.fn() }));
vi.mock('@/modules/finance/opening-balances/documents', () => openingBalances);

import { db } from '@/shared/db/client';
import { InvoiceService } from './service';
import { prismaDecimals } from '@/test/decimals';

describe('InvoiceService', () => {
  const orgId = 'org-a';
  const actorId = 'user-a';
  const futureDueDate = new Date('2099-12-31T00:00:00.000Z');
  let service: InvoiceService;

  beforeEach(() => {
    erp.businessDateFor.mockImplementation(async () => {
      const now = new Date();
      return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    });
    service = new InvoiceService();
    vi.clearAllMocks();
    erp.assertBaseCurrency.mockResolvedValue('USD');
    erp.nextDocumentNumber.mockResolvedValue('INV-000009');
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      customerId: 'customer-1',
      status: 'SHIPPED',
      lines: [{
        productId: 'product-1',
        quantity: 2,
        quantityFulfilled: 2,
        unitPrice: 100,
        discount: 5,
      }],
      invoices: [],
    }));
    posting.getAccountsByCode.mockResolvedValue(prismaDecimals(
      new Map([
        ['1000', { id: 'cash' }],
        ['1100', { id: 'receivables' }],
        ['2100', { id: 'tax-payable' }],
        ['4000', { id: 'revenue' }],
      ])
    ));
  });

  it('rejects due dates before the organization\'s current calendar day', async () => {
    erp.businessDateFor.mockResolvedValue(new Date('2026-11-17T00:00:00.000Z'));
    await expect(
      service.create(orgId, {
        customerId: 'customer-1',
        orderId: 'order-1',
        dueDate: new Date('2026-11-16T23:00:00.000Z'),
        lines: [{ productId: 'product-1', quantity: 1, unitPrice: 10 }],
      })
    ).rejects.toThrow('Due date cannot be in the past');
    expect(erp.assertCustomer).not.toHaveBeenCalled();
  });

  it('dates invoices on the organization\'s calendar day and accepts a same-day due date', async () => {
    erp.businessDateFor.mockResolvedValue(new Date('2026-11-17T00:00:00.000Z'));
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1', customerId: 'customer-1', status: 'SHIPPED', invoices: [],
      lines: [{ productId: 'product-1', quantity: 1, quantityFulfilled: 1, unitPrice: 10, discount: 0 }],
    }));
    tx.salesInvoice.create.mockResolvedValue({ id: 'invoice-1' });

    await service.create(orgId, {
      customerId: 'customer-1',
      orderId: 'order-1',
      dueDate: new Date('2026-11-17T00:00:00.000Z'),
      lines: [{ productId: 'product-1', quantity: 1, unitPrice: 10 }],
    });

    expect(tx.salesInvoice.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        issueDate: new Date('2026-11-17T00:00:00.000Z'),
        dueDate: new Date('2026-11-17T00:00:00.000Z'),
      }),
    }));
  });

  it('taxes an invoice at its order\'s rate when no rate is given', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      customerId: 'customer-1',
      status: 'SHIPPED',
      taxRate: 10,
      lines: [{ productId: 'product-1', quantity: 1, quantityFulfilled: 1, unitPrice: 100, discount: 0 }],
      invoices: [],
    }));
    tx.salesInvoice.create.mockResolvedValue(prismaDecimals({ id: 'invoice-1', invoiceNumber: 'INV-000009', total: 110 }));

    await service.create(orgId, {
      customerId: 'customer-1',
      orderId: 'order-1',
      dueDate: futureDueDate,
      lines: [{ productId: 'product-1', quantity: 1, unitPrice: 100 }],
    }, actorId);

    expect(tx.salesInvoice.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ taxRate: 10, subtotal: 100, taxAmount: 10, total: 110 }),
    }));
  });

  it('creates a tenant-validated draft with canonical totals and audit data', async () => {
    tx.salesInvoice.create.mockResolvedValue(prismaDecimals({ id: 'invoice-1', invoiceNumber: 'INV-000009', total: 214.2 }));

    await service.create(
      orgId,
      {
        customerId: 'customer-1',
        orderId: 'order-1',
        dueDate: futureDueDate,
        taxRate: 10,
        lines: [{ productId: 'product-1', quantity: 2, unitPrice: 100, discount: 5 }],
      },
      actorId
    );

    expect(erp.assertCustomer).toHaveBeenCalledWith(tx, orgId, 'customer-1');
    expect(erp.assertProducts).toHaveBeenCalledWith(tx, orgId, ['product-1']);
    expect(tx.salesInvoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId,
        invoiceNumber: 'INV-000009',
        subtotal: 190,
        taxAmount: 19,
        total: 209,
      }),
      include: expect.any(Object),
    });
    expect(erp.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'CREATE_FROM_ORDER', userId: actorId, entityId: 'invoice-1' })
    );
  });

  it('requires an order to belong to the tenant and be shipped before invoicing', async () => {
    tx.salesOrder.findFirst.mockResolvedValue(prismaDecimals({
      id: 'order-1',
      customerId: 'customer-1',
      status: 'CONFIRMED',
    }));

    await expect(
      service.create(orgId, {
        customerId: 'customer-1',
        orderId: 'order-1',
        dueDate: futureDueDate,
        lines: [{ productId: 'product-1', quantity: 1, unitPrice: 10 }],
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(tx.salesOrder.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'order-1', orgId } })
    );
    expect(tx.salesInvoice.create).not.toHaveBeenCalled();
  });

  it('uses tenant-scoped lookups for IDs and invoice numbers', async () => {
    vi.mocked(db.salesInvoice.findFirst).mockResolvedValue(prismaDecimals({ id: 'invoice-1', total: 10, paidAmount: 0 } as never));

    await service.getById(orgId, 'invoice-1');
    await service.getByNumber(orgId, 'INV-000009');

    expect(db.salesInvoice.findFirst).toHaveBeenCalledTimes(2);
    expect(db.salesInvoice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'invoice-1', orgId } })
    );
    expect(db.salesInvoice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId, invoiceNumber: 'INV-000009', openingDate: null } })
    );
  });

  /** The company and the customer as they are when an invoice is issued. */
  function issuedBetween() {
    tx.organization.findUniqueOrThrow.mockResolvedValue({
      name: 'Acme Industries',
      settings: { currency: 'USD', taxId: 'US-123', address: { street: '1 Main Street' } },
    });
    tx.salesCustomer.findUniqueOrThrow.mockResolvedValue({
      name: 'Northwind', billingAddress: { street: '2 Harbor Road' }, taxId: null,
    });
  }

  it('stores what an invoice prints when it is issued', async () => {
    issuedBetween();
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1', customerId: 'customer-1', status: 'DRAFT', total: 10,
      lines: [
        { id: 'line-1', product: { sku: 'W-1', name: 'Widget', unit: 'EA' } },
        { id: 'line-2', product: { sku: 'B-2', name: 'Bracket', unit: 'BOX' } },
      ],
    }));
    tx.salesInvoice.update.mockResolvedValue({});

    await service.issue(orgId, 'invoice-1', actorId);

    expect(tx.organization.findUniqueOrThrow).toHaveBeenCalledWith(expect.objectContaining({ where: { id: orgId } }));
    expect(tx.salesCustomer.findUniqueOrThrow).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'customer-1', orgId } }));
    expect(tx.salesInvoice.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        companyDetails: {
          name: 'Acme Industries', address: { street: '1 Main Street' }, taxId: 'US-123', email: null, phone: null, paymentInstructions: null,
        },
        customerDetails: { name: 'Northwind', billingAddress: { street: '2 Harbor Road' }, taxId: null },
        lines: {
          update: [
            { where: { id: 'line-1' }, data: { sku: 'W-1', name: 'Widget', unit: 'EA' } },
            { where: { id: 'line-2' }, data: { sku: 'B-2', name: 'Bracket', unit: 'BOX' } },
          ],
        },
      }),
    }));
  });

  it('finds an opening invoice by its number when no invoice made here has that number', async () => {
    vi.mocked(db.salesInvoice.findFirst)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(prismaDecimals({ id: 'opening-1', total: 10, paidAmount: 0 } as never))
      .mockResolvedValue(null);

    await expect(service.getByNumber(orgId, 'OLD-77')).resolves.toMatchObject({ id: 'opening-1' });
    expect(db.salesInvoice.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { orgId, invoiceNumber: 'OLD-77', openingDate: { not: null } } })
    );
    await expect(service.getByNumber(orgId, 'OLD-78')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('issues a draft by posting balanced accounting intent and creating receivables', async () => {
    issuedBetween();
    const invoice = {
      id: 'invoice-1',
      orgId,
      customerId: 'customer-1',
      invoiceNumber: 'INV-000009',
      issueDate: new Date('2026-08-27T00:00:00.000Z'),
      dueDate: futureDueDate,
      status: 'DRAFT',
      subtotal: 190,
      taxAmount: 19,
      total: 209,
      lines: [],
    };
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals(invoice));
    tx.salesInvoice.update.mockResolvedValue(prismaDecimals({ ...invoice, status: 'SENT' }));

    await service.issue(orgId, 'invoice-1', actorId);

    expect(posting.getAccountsByCode).toHaveBeenCalledWith(tx, orgId, ['1100', '4000', '2100']);
    expect(posting.postJournal).toHaveBeenCalledWith(tx, {
      orgId,
      createdBy: actorId,
      date: invoice.issueDate,
      lockedRemedy: 'Cancel this draft and invoice the order again to give it a new date',
      description: 'Issue invoice INV-000009',
      referenceType: 'SALES_INVOICE',
      referenceId: 'invoice-1',
      lines: [
        { accountId: 'receivables', debit: 209, description: 'Accounts receivable' },
        { accountId: 'revenue', credit: 190, description: 'Sales revenue' },
        { accountId: 'tax-payable', credit: 19, description: 'Sales tax payable' },
      ],
    });
    expect(tx.finArEntry.create).toHaveBeenCalledWith({
      data: {
        orgId,
        customerId: 'customer-1',
        invoiceId: 'invoice-1',
        amount: 209,
        balance: 209,
        dueDate: futureDueDate,
      },
    });
    expect(tx.salesInvoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'SENT', sentAt: expect.any(Date) }) })
    );
  });

  it('issues a zero-total invoice as paid without a journal, since there is nothing to collect', async () => {
    issuedBetween();
    // A free-of-charge order (zero prices or 100% discounts) still ships and is invoiced.
    const invoice = {
      id: 'invoice-1',
      orgId,
      customerId: 'customer-1',
      invoiceNumber: 'INV-000009',
      issueDate: new Date('2026-08-27T00:00:00.000Z'),
      dueDate: futureDueDate,
      status: 'DRAFT',
      subtotal: 0,
      taxAmount: 0,
      total: 0,
      lines: [],
    };
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals(invoice));
    tx.salesInvoice.update.mockResolvedValue(prismaDecimals({ ...invoice, status: 'PAID' }));

    await expect(service.issue(orgId, 'invoice-1', actorId)).resolves.toMatchObject({ status: 'PAID' });

    // A journal needs non-zero lines; SENT would later turn OVERDUE with nothing to pay.
    expect(posting.postJournal).not.toHaveBeenCalled();
    expect(tx.finArEntry.create).toHaveBeenCalledWith({
      data: { orgId, customerId: 'customer-1', invoiceId: 'invoice-1', amount: 0, balance: 0, dueDate: futureDueDate },
    });
    expect(tx.salesInvoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'PAID', sentAt: expect.any(Date), paidAt: expect.any(Date) }) })
    );
    expect(erp.writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'ISSUE', entityId: 'invoice-1' }));
  });

  it('cancels an issued zero-total invoice, on which nothing was collected', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1',
      status: 'PAID',
      total: 0,
      paidAmount: 0,
      arEntries: [{ id: 'ar-1' }],
      creditNotes: [],
      writtenOffAmount: 0,
    }));
    tx.finJournal.findFirst.mockResolvedValue(null);
    tx.salesInvoice.update.mockResolvedValue(prismaDecimals({ id: 'invoice-1', status: 'CANCELLED' }));

    // Reversing its order's shipment needs the invoice cancelled first.
    await expect(service.updateStatus(orgId, 'invoice-1', 'CANCELLED', actorId)).resolves.toMatchObject({
      status: 'CANCELLED',
    });

    expect(posting.reverseJournal).not.toHaveBeenCalled();
    expect(tx.finArEntry.updateMany).toHaveBeenCalledWith({
      where: { orgId, invoiceId: 'invoice-1' },
      data: { balance: 0 },
    });
    expect(tx.salesInvoice.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'CANCELLED' } }));
  });

  it('takes no payment on a zero-total invoice, which is paid when issued', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1',
      status: 'PAID',
      total: 0,
      paidAmount: 0,
      arEntries: [{ id: 'ar-1' }],
    }));

    await expect(service.recordPayment(orgId, 'invoice-1', 1, actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Invoice is not open for payment',
    });
    expect(tx.finPayment.create).not.toHaveBeenCalled();
  });

  it('rejects issuing anything other than a tenant draft', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({ id: 'invoice-1', status: 'SENT' }));

    await expect(service.issue(orgId, 'invoice-1', actorId)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(posting.postJournal).not.toHaveBeenCalled();
  });

  it('records a partial payment, applies AR, and posts cash against receivables', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1',
      customerId: 'customer-1',
      invoiceNumber: 'INV-000009',
      status: 'SENT',
      total: 209,
      paidAmount: 0,
      arEntries: [{ id: 'ar-1' }],
    }));
    tx.finPayment.create.mockResolvedValue({ id: 'payment-1' });
    tx.finArEntry.updateMany.mockResolvedValue({ count: 1 });
    tx.salesInvoice.update.mockResolvedValue(prismaDecimals({ id: 'invoice-1', status: 'PARTIAL', paidAmount: 50 }));

    await service.recordPayment(orgId, 'invoice-1', 50, actorId);

    expect(tx.finPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId,
        type: 'CUSTOMER_PAYMENT',
        entityId: 'customer-1',
        accountId: 'cash',
        amount: 50,
        createdBy: actorId,
        applications: { create: { invoiceId: 'invoice-1', amount: 50, appliedOn: expect.any(Date) } },
      }),
    });
    expect(tx.finArEntry.updateMany).toHaveBeenCalledWith({
      where: { orgId, invoiceId: 'invoice-1', balance: { gte: 50 } },
      data: { balance: { decrement: 50 } },
    });
    expect(posting.postJournal).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        referenceId: 'payment-1',
        lines: [
          { accountId: 'cash', debit: 50, description: 'Cash received' },
          { accountId: 'receivables', credit: 50, description: 'Accounts receivable' },
        ],
      })
    );
    expect(tx.salesInvoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { paidAmount: 50, status: 'PARTIAL', paidAt: null } })
    );
  });

  it('prevents overpayment and leaves financial records untouched', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1',
      invoiceNumber: 'INV-000009',
      status: 'PARTIAL',
      total: 100,
      paidAmount: 80,
      arEntries: [],
    }));

    await expect(service.recordPayment(orgId, 'invoice-1', 21, actorId)).rejects.toThrow(
      'Payment exceeds the invoice balance'
    );
    expect(tx.finPayment.create).not.toHaveBeenCalled();
    expect(posting.postJournal).not.toHaveBeenCalled();
  });

  it('cancels an issued unpaid invoice by reversing its journal and removing AR', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1',
      status: 'SENT',
      paidAmount: 0,
      arEntries: [{ id: 'ar-1' }],
      creditNotes: [],
      writtenOffAmount: 0,
    }));
    tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1' });
    tx.salesInvoice.update.mockResolvedValue(prismaDecimals({ id: 'invoice-1', status: 'CANCELLED' }));

    await service.updateStatus(orgId, 'invoice-1', 'CANCELLED', actorId);

    expect(tx.finJournal.findFirst).toHaveBeenCalledWith({
      where: {
        orgId,
        referenceType: 'SALES_INVOICE',
        referenceId: 'invoice-1',
        status: 'POSTED',
      },
    });
    expect(posting.reverseJournal).toHaveBeenCalledWith(
      tx,
      orgId,
      'journal-1',
      actorId,
      'Invoice cancelled'
    );
    expect(tx.finArEntry.updateMany).toHaveBeenCalledWith({
      where: { orgId, invoiceId: 'invoice-1' },
      data: { balance: 0 },
    });
  });

  it('cancels an opening invoice as the opening balance it is, not as a sale', async () => {
    const openingDate = new Date('2026-12-31T00:00:00.000Z');
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1', orgId, openingDate, status: 'OVERDUE', total: 100, paidAmount: 0, writtenOffAmount: 0, creditNotes: [],
    }));
    tx.salesInvoice.update.mockResolvedValue({ id: 'invoice-1', status: 'CANCELLED' });

    await service.updateStatus(orgId, 'invoice-1', 'CANCELLED', actorId);

    expect(openingBalances.cancelOpeningDocument).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ id: 'invoice-1', orgId, openingDate }),
      { actorId, kind: 'invoices', reason: 'Invoice cancelled' }
    );
    expect(posting.reverseJournal).not.toHaveBeenCalled();
    expect(tx.salesInvoice.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'CANCELLED' } }));
    expect(erp.writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'CANCEL', entityId: 'invoice-1' }));
  });

  it('never cancels a paid invoice', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1',
      status: 'PARTIAL',
      paidAmount: 1,
      arEntries: [],
    }));

    await expect(service.updateStatus(orgId, 'invoice-1', 'CANCELLED', actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(posting.reverseJournal).not.toHaveBeenCalled();
  });

  it('cancels an invoice only once its credit notes are cancelled', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1',
      status: 'SENT',
      paidAmount: 0,
      arEntries: [{ id: 'ar-1' }],
      creditNotes: [{ creditNoteNumber: 'CN-000001' }, { creditNoteNumber: 'CN-000004' }],
    }));

    await expect(service.updateStatus(orgId, 'invoice-1', 'CANCELLED', actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'This invoice was credited. Cancel its credit notes first: CN-000001, CN-000004',
    });
    expect(posting.reverseJournal).not.toHaveBeenCalled();
  });

  it('cancels an invoice only once its write-offs are undone', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1', status: 'SENT', paidAmount: 0, writtenOffAmount: 5, arEntries: [{ id: 'ar-1' }], creditNotes: [],
    }));

    await expect(service.updateStatus(orgId, 'invoice-1', 'CANCELLED', actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Part of this invoice was written off. Undo the write-off first',
    });
    expect(posting.reverseJournal).not.toHaveBeenCalled();
  });

  it('takes a payment only up to what credit notes left to pay', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1', invoiceNumber: 'INV-000009', status: 'SENT', total: 100, paidAmount: 0, creditedAmount: 40,
    }));
    tx.finPayment.create.mockResolvedValue({ id: 'payment-1' });
    tx.finArEntry.updateMany.mockResolvedValue({ count: 1 });
    tx.salesInvoice.update.mockResolvedValue({});

    await expect(service.recordPayment(orgId, 'invoice-1', 60.01, actorId)).rejects.toThrow('Payment exceeds the invoice balance');
    await service.recordPayment(orgId, 'invoice-1', 60, actorId);

    expect(tx.salesInvoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { paidAmount: 60, status: 'PAID', paidAt: expect.any(Date) } })
    );
  });

  it('gives what is still to pay with each invoice', async () => {
    const amounts = { total: 100, paidAmount: 30, creditedAmount: 25 };
    vi.mocked(db.salesInvoice.findMany).mockResolvedValue(prismaDecimals([
      { id: 'invoice-1', status: 'PARTIAL', ...amounts }, { id: 'invoice-2', status: 'CANCELLED', ...amounts, paidAmount: 0, creditedAmount: 0 },
    ]) as never);
    vi.mocked(db.salesInvoice.count).mockResolvedValue(2);

    const { data } = await service.list(orgId, { page: 1, pageSize: 20 });

    expect(data.map((invoice) => invoice.balance)).toEqual([45, 0]);
  });

  it('applies automatic overdue statuses before listing or reading invoices', async () => {
    vi.mocked(db.salesInvoice.findMany).mockResolvedValue([]);
    vi.mocked(db.salesInvoice.count).mockResolvedValue(0);
    vi.mocked(db.salesInvoice.findFirst).mockResolvedValue(prismaDecimals({ id: 'invoice-1', total: 10, paidAmount: 0 } as never));

    await service.list(orgId, { page: 1, pageSize: 20 });
    await service.getById(orgId, 'invoice-1');

    expect(automaticStatuses.refreshAutomaticStatuses).toHaveBeenCalledTimes(2);
    expect(automaticStatuses.refreshAutomaticStatuses).toHaveBeenCalledWith(orgId);
    expect(automaticStatuses.refreshAutomaticStatuses.mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(db.salesInvoice.findMany).mock.invocationCallOrder[0]);
  });

  it('dates a payment recorded on the invoice, and its journal, on the organization\'s business date', async () => {
    const day = new Date('2026-11-17T00:00:00.000Z');
    erp.businessDateFor.mockResolvedValue(day);
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1', customerId: 'customer-1', invoiceNumber: 'INV-000009', status: 'SENT', total: 100, paidAmount: 0,
    }));
    tx.finPayment.create.mockResolvedValue({ id: 'payment-1' });
    tx.finArEntry.updateMany.mockResolvedValue({ count: 1 });
    tx.salesInvoice.update.mockResolvedValue({});

    await service.recordPayment(orgId, 'invoice-1', 100, actorId);

    expect(erp.businessDateFor).toHaveBeenCalledWith(tx, orgId);
    expect(tx.finPayment.create).toHaveBeenCalledWith({ data: expect.objectContaining({ date: day }) });
    expect(posting.postJournal).toHaveBeenCalledWith(tx, expect.objectContaining({ date: day }));
    expect(erp.writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({
      entityType: 'FinPayment',
      entityId: 'payment-1',
      action: 'CREATE_CUSTOMER_PAYMENT',
      newValues: { amount: 100, applied: 100, unapplied: 0, applicationCount: 1 },
    }));
  });

  it.each([
    ['2026-11-17T00:00:00.000Z', false],
    ['2026-11-16T00:00:00.000Z', true],
  ])('marks an invoice due %s overdue on 17 November: %s', async (dueDate, allowed) => {
    erp.businessDateFor.mockResolvedValue(new Date('2026-11-17T00:00:00.000Z'));
    tx.salesInvoice.findFirst.mockResolvedValue(prismaDecimals({
      id: 'invoice-1', status: 'SENT', dueDate: new Date(dueDate), total: 100, paidAmount: 0,
    }));
    tx.salesInvoice.update.mockResolvedValue({ id: 'invoice-1', status: 'OVERDUE' });

    const result = service.updateStatus(orgId, 'invoice-1', 'OVERDUE', actorId);

    if (allowed) {
      await expect(result).resolves.toMatchObject({ status: 'OVERDUE' });
    } else {
      await expect(result).rejects.toMatchObject({ code: 'CONFLICT', message: 'Invoice is not overdue' });
    }
  });

  it('breaks ties in the newest-first list by id so pages never overlap', async () => {
    vi.mocked(db.salesInvoice.findMany).mockResolvedValue([]);
    vi.mocked(db.salesInvoice.count).mockResolvedValue(0);

    await service.list(orgId, { page: 1, pageSize: 20 });

    expect(db.salesInvoice.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
  });

  it('lists as overdue only invoices due before the organization\'s current day', async () => {
    erp.businessDateFor.mockResolvedValue(new Date('2026-11-17T00:00:00.000Z'));
    vi.mocked(db.salesInvoice.findMany).mockResolvedValue([]);
    vi.mocked(db.salesInvoice.count).mockResolvedValue(0);

    await service.list(orgId, { page: 1, pageSize: 20, overdue: true });

    expect(db.salesInvoice.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        dueDate: { lt: new Date('2026-11-17T00:00:00.000Z') },
        status: { in: ['SENT', 'PARTIAL', 'OVERDUE'] },
      }),
    }));
  });
});
