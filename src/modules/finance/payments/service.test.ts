import { beforeEach, describe, expect, it, vi } from 'vitest';

const erp = vi.hoisted(() => ({
  businessDateFor: vi.fn(async () => new Date('2026-11-17T00:00:00.000Z')),
  assertAccounts: vi.fn(),
  assertCustomer: vi.fn(async () => ({ name: 'Harbor Hotel' })),
  assertVendor: vi.fn(async () => ({ name: 'Lumen Works' })),
  writeAudit: vi.fn(),
}));
const posting = vi.hoisted(() => ({
  getAccountsByCode: vi.fn(),
  postJournal: vi.fn(),
  reverseJournal: vi.fn(),
}));
const { tx } = vi.hoisted(() => ({
  tx: {
    salesInvoice: { findMany: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() },
    purBill: { findMany: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() },
    finPayment: { create: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    finPaymentApplication: { createMany: vi.fn() },
    finPaymentRefund: { count: vi.fn(async () => 0), create: vi.fn(async () => ({ id: 'refund-1' })) },
    finArEntry: { update: vi.fn(), updateMany: vi.fn() },
    finApEntry: { update: vi.fn(), updateMany: vi.fn() },
    finJournal: { findFirst: vi.fn() },
    finAccount: { findFirst: vi.fn() },
    salesCustomer: { findMany: vi.fn(async () => [{ id: 'partner-1', name: 'Harbor Hotel' }]) },
    purVendor: { findMany: vi.fn(async () => [{ id: 'partner-1', name: 'Lumen Works' }]) },
  },
}));

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    finPayment: { findMany: vi.fn(), count: vi.fn(), findFirst: vi.fn() },
    salesCustomer: { findMany: vi.fn() },
    purVendor: { findMany: vi.fn() },
  },
}));
vi.mock('@/shared/db/erp', () => erp);
vi.mock('@/modules/finance/posting', () => posting);

import { db } from '@/shared/db/client';
import { PaymentService } from './service';
import { prismaDecimals } from '@/test/decimals';

function paymentRecord(id: string, amount = 0, applied: number[] = []) {
  return prismaDecimals({
    id,
    amount,
    reversedAt: null,
    applications: applied.map((value) => ({ amount: value })),
  });
}

describe('PaymentService', () => {
  const orgId = 'org-a';
  const actorId = 'user-a';
  const date = new Date('2026-08-27T00:00:00.000Z');
  let service: PaymentService;

  beforeEach(() => {
    service = new PaymentService();
    vi.clearAllMocks();
    posting.getAccountsByCode.mockImplementation(async (_tx, _orgId, codes: string[]) => {
      const entries: Array<[string, { id: string }]> = codes.map((code) => [
        code,
        { id: code === '1000' ? 'cash' : code === '1100' ? 'ar' : 'ap' },
      ]);
      return new Map(entries);
    });
  });

  it('rejects payment and application amounts finer than a cent', async () => {
    await expect(
      service.createCustomer(
        orgId,
        {
          customerId: 'customer-1', amount: 10.005, method: 'ACH', date,
          applications: [{ invoiceId: 'invoice-1', amount: 10.005 }],
        },
        actorId
      )
    ).rejects.toThrow('Payment amount cannot have more than 2 decimal places');
    expect(erp.assertCustomer).not.toHaveBeenCalled();
  });

  it('names the customer or vendor in the journal, not the payment id', async () => {
    tx.finPayment.create.mockResolvedValue({ id: 'payment-1', date });
    tx.finPayment.findUniqueOrThrow.mockResolvedValue(paymentRecord('payment-1'));
    const payment = { amount: 5, method: 'ACH', date };

    await service.createCustomer(orgId, { ...payment, customerId: 'customer-1' }, actorId);
    await service.createVendor(orgId, { ...payment, vendorId: 'vendor-1', reference: 'CHK-7' }, actorId);

    expect(posting.postJournal.mock.calls.map(([, journal]) => journal.description)).toEqual([
      'Payment from Harbor Hotel',
      'Payment to Lumen Works (CHK-7)',
    ]);
  });

  it('matches applications to the payment amount exactly, without float drift', async () => {
    tx.salesInvoice.findMany.mockResolvedValue(prismaDecimals([
      { id: 'invoice-1', invoiceNumber: 'INV-1', total: 0.1, paidAmount: 0, status: 'SENT', arEntries: [] },
      { id: 'invoice-2', invoiceNumber: 'INV-2', total: 0.2, paidAmount: 0, status: 'SENT', arEntries: [] },
    ]));
    tx.finPayment.create.mockResolvedValue({ id: 'payment-1', date });
    tx.finPayment.findUniqueOrThrow.mockResolvedValue(paymentRecord('payment-1'));
    tx.finArEntry.updateMany.mockResolvedValue({ count: 1 });

    // 0.1 + 0.2 is 0.30000000000000004 in binary floating point.
    await service.createCustomer(
      orgId,
      {
        customerId: 'customer-1', amount: 0.3, method: 'ACH', date,
        applications: [
          { invoiceId: 'invoice-1', amount: 0.1 },
          { invoiceId: 'invoice-2', amount: 0.2 },
        ],
      },
      actorId
    );

    const payment = tx.finPayment.create.mock.calls[0][0].data;
    expect(payment.amount.toString()).toBe('0.3');
    expect(tx.salesInvoice.update).toHaveBeenCalledWith({
      where: { id: 'invoice-1' },
      data: { paidAmount: 0.1, status: 'PAID', paidAt: expect.any(Date) },
    });
  });

  // What was paid before the cut-over date is off the open amount already, and in the bank balance.
  it('takes payments on opening invoices and bills from the cut-over date on only', async () => {
    const opening = { openingDate: new Date('2026-08-31T00:00:00.000Z'), total: 100, paidAmount: 0 };
    tx.salesInvoice.findMany.mockResolvedValue(prismaDecimals([{ ...opening, id: 'invoice-1', invoiceNumber: 'OLD-1', status: 'SENT' }]));
    tx.purBill.findMany.mockResolvedValue(prismaDecimals([{ ...opening, id: 'bill-1', billNumber: 'OLD-2', status: 'RECEIVED' }]));
    tx.finPayment.findUniqueOrThrow.mockResolvedValue(paymentRecord('payment-1'));
    for (const entries of [tx.finArEntry, tx.finApEntry]) entries.updateMany.mockResolvedValue({ count: 1 });
    const receive = (day: Date) => {
      tx.finPayment.create.mockResolvedValue({ id: 'payment-1', date: day });
      return service.createCustomer(orgId, {
        customerId: 'customer-1', amount: 100, method: 'ACH', date: day, applications: [{ invoiceId: 'invoice-1', amount: 100 }],
      }, actorId);
    };
    const pay = (day: Date) => {
      tx.finPayment.create.mockResolvedValue({ id: 'payment-1', date: day });
      return service.createVendor(orgId, {
        vendorId: 'vendor-1', amount: 100, method: 'ACH', date: day, applications: [{ billId: 'bill-1', amount: 100 }],
      }, actorId);
    };
    const dayBefore = new Date('2026-08-30T00:00:00.000Z');

    await expect(receive(dayBefore)).rejects.toThrow(
      'OLD-1 was brought over with what was still open on 2026-08-31, so earlier payments are already taken off it. ' +
        'Date this payment 2026-08-31 or later.'
    );
    await expect(pay(dayBefore)).rejects.toThrow('OLD-2 was brought over with what was still open on 2026-08-31');
    expect(posting.postJournal).not.toHaveBeenCalled();

    await receive(opening.openingDate);
    await pay(opening.openingDate);
    expect(posting.postJournal).toHaveBeenCalledTimes(2);
  });

  it('rejects applications that exceed the payment before starting database work', async () => {
    await expect(
      service.createCustomer(
        orgId,
        {
          customerId: 'customer-1', amount: 100, method: 'ACH', date,
          applications: [{ invoiceId: 'invoice-1', amount: 60 }, { invoiceId: 'invoice-2', amount: 40.01 }],
        },
        actorId
      )
    ).rejects.toThrow('Payment applications cannot exceed the amount available to apply');
    expect(erp.assertCustomer).not.toHaveBeenCalled();
  });

  it('applies one payment across several invoices and holds the rest on account', async () => {
    tx.salesInvoice.findMany.mockResolvedValue(prismaDecimals([
      { id: 'invoice-1', invoiceNumber: 'INV-1', total: 30, paidAmount: 0, status: 'OVERDUE', arEntries: [] },
      { id: 'invoice-2', invoiceNumber: 'INV-2', total: 50, paidAmount: 10, status: 'PARTIAL', arEntries: [] },
    ]));
    tx.finPayment.create.mockResolvedValue({ id: 'payment-1', date });
    tx.finPayment.findUniqueOrThrow.mockResolvedValue(paymentRecord('payment-1', 100, [30, 40]));
    tx.finArEntry.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.createCustomer(
      orgId,
      {
        customerId: 'customer-1', amount: 100, method: 'ACH', date,
        applications: [
          { invoiceId: 'invoice-1', amount: 30 },
          { invoiceId: 'invoice-2', amount: 40 },
        ],
      },
      actorId
    );

    expect(tx.finPaymentApplication.createMany).toHaveBeenCalledWith({
      data: [
        { paymentId: 'payment-1', invoiceId: 'invoice-1', amount: 30, appliedOn: date },
        { paymentId: 'payment-1', invoiceId: 'invoice-2', amount: 40, appliedOn: date },
      ],
    });
    expect(tx.salesInvoice.update).toHaveBeenCalledWith({
      where: { id: 'invoice-1' },
      data: { paidAmount: 30, status: 'PAID', paidAt: expect.any(Date) },
    });
    expect(tx.salesInvoice.update).toHaveBeenCalledWith({
      where: { id: 'invoice-2' },
      data: { paidAmount: 50, status: 'PAID', paidAt: expect.any(Date) },
    });
    // The whole amount leaves receivables; 30 remains as a credit on account.
    expect(posting.postJournal).toHaveBeenCalledWith(tx, expect.objectContaining({
      lines: [
        { accountId: 'cash', debit: 100, description: 'Cash received' },
        { accountId: 'ar', credit: 100, description: 'Accounts receivable' },
      ],
    }));
    expect(result).toMatchObject({ appliedAmount: 70, unappliedAmount: 30 });
    expect(erp.writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({
      newValues: expect.objectContaining({ applied: 70, unapplied: 30 }),
    }));
  });

  it('records a payment fully on account when no document is chosen', async () => {
    tx.finPayment.create.mockResolvedValue({ id: 'payment-3' });
    tx.finPayment.findUniqueOrThrow.mockResolvedValue(paymentRecord('payment-3', 25));

    const result = await service.createVendor(
      orgId,
      { vendorId: 'vendor-1', amount: 25, method: 'WIRE', date },
      actorId
    );

    expect(tx.purBill.findMany).not.toHaveBeenCalled();
    expect(tx.finPaymentApplication.createMany).not.toHaveBeenCalled();
    expect(posting.postJournal).toHaveBeenCalledWith(tx, expect.objectContaining({
      lines: [
        { accountId: 'ap', debit: 25, description: 'Accounts payable' },
        { accountId: 'cash', credit: 25, description: 'Cash paid' },
      ],
    }));
    expect(result).toMatchObject({ appliedAmount: 0, unappliedAmount: 25 });
  });

  describe('applying an on-account payment later', () => {
    it('applies the unapplied remainder to open invoices without a new journal', async () => {
      tx.finPayment.findFirst.mockResolvedValue({
        ...paymentRecord('payment-1', 100, [30]),
        type: 'CUSTOMER_PAYMENT',
        entityId: 'customer-1',
        date,
      });
      tx.salesInvoice.findMany.mockResolvedValue(prismaDecimals([
        { id: 'invoice-3', invoiceNumber: 'INV-3', total: 90, paidAmount: 0, status: 'SENT', arEntries: [] },
      ]));
      tx.finArEntry.updateMany.mockResolvedValue({ count: 1 });
      tx.finPayment.findUniqueOrThrow.mockResolvedValue(paymentRecord('payment-1', 100, [30, 70]));

      const result = await service.apply(orgId, 'payment-1', [{ invoiceId: 'invoice-3', amount: 70 }], actorId);

      expect(tx.salesInvoice.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: { in: ['invoice-3'] }, orgId, customerId: 'customer-1' },
      }));
      expect(tx.salesInvoice.update).toHaveBeenCalledWith({
        where: { id: 'invoice-3' },
        data: { paidAmount: 70, status: 'PARTIAL', paidAt: null },
      });
      expect(posting.postJournal).not.toHaveBeenCalled();
      // Applied later, the application takes effect today, not on the payment's date.
      expect(tx.finPaymentApplication.createMany).toHaveBeenCalledWith({
        data: [{ paymentId: 'payment-1', invoiceId: 'invoice-3', amount: 70, appliedOn: new Date('2026-11-17T00:00:00.000Z') }],
      });
      expect(result).toMatchObject({ unappliedAmount: 0 });
      expect(erp.writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({
        action: 'APPLY',
        newValues: { applied: 70, unappliedBefore: 70, unappliedAfter: 0 },
      }));
    });

    it('cannot apply more than the unapplied remainder', async () => {
      tx.finPayment.findFirst.mockResolvedValue({
        ...paymentRecord('payment-1', 100, [30]),
        type: 'CUSTOMER_PAYMENT',
        entityId: 'customer-1',
      });

      await expect(
        service.apply(orgId, 'payment-1', [{ invoiceId: 'invoice-3', amount: 70.01 }], actorId)
      ).rejects.toThrow('cannot exceed the amount available to apply');
      expect(tx.salesInvoice.findMany).not.toHaveBeenCalled();
    });

    it('keeps reversed payments and the wrong document type out', async () => {
      tx.finPayment.findFirst.mockResolvedValueOnce({
        ...paymentRecord('payment-1', 100),
        reversedAt: new Date(),
        type: 'CUSTOMER_PAYMENT',
        entityId: 'customer-1',
      });
      await expect(
        service.apply(orgId, 'payment-1', [{ invoiceId: 'invoice-3', amount: 1 }], actorId)
      ).rejects.toMatchObject({ code: 'CONFLICT' });

      tx.finPayment.findFirst.mockResolvedValueOnce({
        ...paymentRecord('payment-2', 100),
        type: 'VENDOR_PAYMENT',
        entityId: 'vendor-1',
      });
      await expect(
        service.apply(orgId, 'payment-2', [{ invoiceId: 'invoice-3', amount: 1 }], actorId)
      ).rejects.toThrow('can only be applied to bills');
    });
  });

  it('aggregates invoice applications, enforces tenant ownership, and posts customer cash', async () => {
    tx.salesInvoice.findMany.mockResolvedValue(prismaDecimals([
      {
        id: 'invoice-1', invoiceNumber: 'INV-1', total: 100, paidAmount: 20, status: 'PARTIAL',
        arEntries: [{ id: 'ar-1' }],
      },
    ]));
    tx.finPayment.create.mockResolvedValue({ id: 'payment-1', date });
    tx.finPayment.findUniqueOrThrow.mockResolvedValue(paymentRecord('payment-1', 80, [80]));
    tx.finArEntry.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.createCustomer(
      orgId,
      {
        customerId: 'customer-1', amount: 80, method: 'ACH', reference: 'BANK-1', date,
        applications: [
          { invoiceId: 'invoice-1', amount: 30 },
          { invoiceId: 'invoice-1', amount: 50 },
        ],
      },
      actorId
    );

    expect(result).toMatchObject({ id: 'payment-1' });
    expect(erp.assertCustomer).toHaveBeenCalledWith(tx, orgId, 'customer-1');
    expect(tx.salesInvoice.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['invoice-1'] }, orgId, customerId: 'customer-1' },
      include: { arEntries: true },
    });
    expect(tx.finPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId,
        type: 'CUSTOMER_PAYMENT',
        entityId: 'customer-1',
        accountId: 'cash',
        amount: 80,
        createdBy: actorId,
      }),
    });
    expect(tx.finPaymentApplication.createMany).toHaveBeenCalledWith({
      data: [{ paymentId: 'payment-1', invoiceId: 'invoice-1', amount: 80, appliedOn: date }],
    });
    expect(tx.salesInvoice.update).toHaveBeenCalledWith({
      where: { id: 'invoice-1' },
      data: { paidAmount: 100, status: 'PAID', paidAt: expect.any(Date) },
    });
    expect(tx.finArEntry.updateMany).toHaveBeenCalledWith({
      where: { orgId, invoiceId: 'invoice-1', balance: { gte: 80 } },
      data: { balance: { decrement: 80 } },
    });
    expect(posting.postJournal).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        referenceId: 'payment-1',
        lines: [
          { accountId: 'cash', debit: 80, description: 'Cash received' },
          { accountId: 'ar', credit: 80, description: 'Accounts receivable' },
        ],
      })
    );
  });

  it('accepts an explicit cash account only after tenant validation', async () => {
    tx.finAccount.findFirst.mockResolvedValue({ id: 'bank-2' });
    tx.salesInvoice.findMany.mockResolvedValue(prismaDecimals([
      { id: 'invoice-1', invoiceNumber: 'INV-1', total: 20, paidAmount: 0, status: 'SENT', arEntries: [] },
    ]));
    tx.finPayment.create.mockResolvedValue({ id: 'payment-1', date });
    tx.finPayment.findUniqueOrThrow.mockResolvedValue(paymentRecord('payment-1'));
    tx.finArEntry.updateMany.mockResolvedValue({ count: 1 });

    await service.createCustomer(
      orgId,
      {
        customerId: 'customer-1', accountId: 'bank-2', amount: 20, method: 'WIRE', date,
        applications: [{ invoiceId: 'invoice-1', amount: 20 }],
      },
      actorId
    );

    expect(tx.finAccount.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'bank-2',
        orgId,
        isActive: true,
        type: 'ASSET',
        code: { startsWith: '10' },
      },
      select: { id: true },
    });
    expect(posting.getAccountsByCode).not.toHaveBeenCalledWith(tx, orgId, ['1000']);
  });

  it('rejects missing or cross-tenant invoice applications', async () => {
    tx.salesInvoice.findMany.mockResolvedValue([]);
    tx.finPayment.create.mockResolvedValue({ id: 'payment-1', date });

    await expect(
      service.createCustomer(
        orgId,
        {
          customerId: 'customer-1', amount: 20, method: 'ACH', date,
          applications: [{ invoiceId: 'invoice-from-org-b', amount: 20 }],
        },
        actorId
      )
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(tx.finPaymentApplication.createMany).not.toHaveBeenCalled();
    expect(posting.postJournal).not.toHaveBeenCalled();
  });

  it('rejects applying more than an invoice balance', async () => {
    tx.finPayment.create.mockResolvedValue({ id: 'payment-1', date });
    tx.salesInvoice.findMany.mockResolvedValue(prismaDecimals([
      { id: 'invoice-1', invoiceNumber: 'INV-1', total: 100, paidAmount: 90, status: 'PARTIAL', arEntries: [] },
    ]));

    await expect(
      service.createCustomer(
        orgId,
        {
          customerId: 'customer-1', amount: 11, method: 'ACH', date,
          applications: [{ invoiceId: 'invoice-1', amount: 11 }],
        },
        actorId
      )
    ).rejects.toThrow('Application exceeds balance');
  });

  it('posts a vendor payment against AP and updates the bill balance', async () => {
    tx.purBill.findMany.mockResolvedValue(prismaDecimals([
      { id: 'bill-1', billNumber: 'BILL-1', total: 75, paidAmount: 0, status: 'RECEIVED', apEntries: [] },
    ]));
    tx.finPayment.create.mockResolvedValue({ id: 'payment-2' });
    tx.finPayment.findUniqueOrThrow.mockResolvedValue(paymentRecord('payment-2'));
    tx.finApEntry.updateMany.mockResolvedValue({ count: 1 });

    await service.createVendor(
      orgId,
      {
        vendorId: 'vendor-1', amount: 75, method: 'ACH', date,
        applications: [{ billId: 'bill-1', amount: 75 }],
      },
      actorId
    );

    expect(erp.assertVendor).toHaveBeenCalledWith(tx, orgId, 'vendor-1');
    expect(tx.purBill.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['bill-1'] }, orgId, vendorId: 'vendor-1' },
      include: { apEntries: true },
    });
    expect(tx.purBill.update).toHaveBeenCalledWith({
      where: { id: 'bill-1' },
      data: { paidAmount: 75, status: 'PAID', paidAt: expect.any(Date) },
    });
    expect(posting.postJournal).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        lines: [
          { accountId: 'ap', debit: 75, description: 'Accounts payable' },
          { accountId: 'cash', credit: 75, description: 'Cash paid' },
        ],
      })
    );
  });

  it('reverses applications and the associated journal inside the tenant transaction', async () => {
    tx.finPayment.findFirst.mockResolvedValue(prismaDecimals({
      id: 'payment-1',
      reversedAt: null,
      applications: [{ invoiceId: 'invoice-1', billId: null, amount: 50 }],
    }));
    tx.salesInvoice.findUniqueOrThrow.mockResolvedValue(prismaDecimals({ id: 'invoice-1', total: 50, paidAmount: 50, creditedAmount: 0 }));
    tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1' });
    tx.finPayment.update.mockResolvedValue({ ...paymentRecord('payment-1', 50, [50]), reversedAt: new Date() });

    await service.reverse(orgId, 'payment-1', 'Chargeback', actorId);

    expect(tx.finPayment.findFirst).toHaveBeenCalledWith({
      where: { id: 'payment-1', orgId },
      include: { applications: true },
    });
    expect(tx.salesInvoice.update).toHaveBeenCalledWith({
      where: { id: 'invoice-1' },
      data: { paidAmount: 0, paidAt: null, status: 'SENT' },
    });
    expect(tx.finArEntry.update).toHaveBeenCalledWith({
      where: { invoiceId: 'invoice-1' },
      data: { balance: { increment: 50 } },
    });
    expect(posting.reverseJournal).toHaveBeenCalledWith(
      tx,
      orgId,
      'journal-1',
      actorId,
      'Chargeback'
    );
    expect(tx.finPayment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'payment-1' },
        data: { reversedAt: expect.any(Date), reversalReason: 'Chargeback' },
      })
    );
  });

  it('takes off a reversed payment only what a credit note has not released yet', async () => {
    tx.finPayment.findFirst.mockResolvedValue(prismaDecimals({
      id: 'payment-1',
      reversedAt: null,
      applications: [
        { invoiceId: 'invoice-1', billId: null, amount: 100 },
        { invoiceId: 'invoice-2', billId: null, amount: 20 },
        // Credit notes over 40 and 20 left less to pay on them.
        { invoiceId: 'invoice-1', billId: null, amount: -40 },
        { invoiceId: 'invoice-2', billId: null, amount: -20 },
      ],
    }));
    tx.salesInvoice.findUniqueOrThrow.mockResolvedValue(prismaDecimals({ id: 'invoice-1', total: 100, paidAmount: 60, creditedAmount: 40 }));
    tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1' });
    tx.finPayment.update.mockResolvedValue({ ...paymentRecord('payment-1', 120), reversedAt: new Date() });

    await service.reverse(orgId, 'payment-1', 'Bounced', actorId);

    expect(tx.salesInvoice.update.mock.calls).toEqual([
      [{ where: { id: 'invoice-1' }, data: { paidAmount: 0, status: 'SENT', paidAt: null } }],
    ]);
    expect(tx.finArEntry.update.mock.calls).toEqual([
      [{ where: { invoiceId: 'invoice-1' }, data: { balance: { increment: 60 } } }],
    ]);
  });

  it('counts what is credited when a payment is applied', async () => {
    const credited = prismaDecimals({ id: 'invoice-1', invoiceNumber: 'INV-1', total: 100, paidAmount: 0, creditedAmount: 40, status: 'SENT', arEntries: [] });
    tx.salesInvoice.findMany.mockResolvedValue([credited]);
    tx.finPayment.create.mockResolvedValue({ id: 'payment-1', date });
    tx.finPayment.findUniqueOrThrow.mockResolvedValue(paymentRecord('payment-1'));
    tx.finArEntry.updateMany.mockResolvedValue({ count: 1 });
    const pay = (amount: number) => service.createCustomer(orgId, {
      customerId: 'customer-1', amount, method: 'ACH', date, applications: [{ invoiceId: 'invoice-1', amount }],
    }, actorId);

    await expect(pay(60.01)).rejects.toThrow('Application exceeds balance for INV-1');
    await pay(60);

    expect(tx.salesInvoice.update).toHaveBeenCalledWith({
      where: { id: 'invoice-1' },
      data: { paidAmount: 60, status: 'PAID', paidAt: expect.any(Date) },
    });
  });

  it('uses tenant filters for payment listing and lookup', async () => {
    vi.mocked(db.finPayment.findMany).mockResolvedValue([]);
    vi.mocked(db.finPayment.count).mockResolvedValue(0);
    vi.mocked(db.finPayment.findFirst).mockResolvedValue(null);

    await service.list(orgId, { page: 1, pageSize: 20, type: 'CUSTOMER_PAYMENT' });
    await expect(service.getById(orgId, 'payment-from-org-b')).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(db.finPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId, type: 'CUSTOMER_PAYMENT' } })
    );
    expect(db.finPayment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'payment-from-org-b', orgId } })
    );
  });

  it('lists payments with their partner and on-account amounts', async () => {
    vi.mocked(db.finPayment.findMany).mockResolvedValue(prismaDecimals([
      { id: 'p-1', type: 'CUSTOMER_PAYMENT', entityId: 'customer-1', amount: 100, reversedAt: null, applications: [{ amount: 60 }] },
      { id: 'p-2', type: 'VENDOR_PAYMENT', entityId: 'vendor-1', amount: 40, reversedAt: null, applications: [] },
    ]) as never);
    vi.mocked(db.finPayment.count).mockResolvedValue(2);
    vi.mocked(db.salesCustomer.findMany).mockResolvedValue([{ id: 'customer-1', name: 'Northwind' }] as never);
    vi.mocked(db.purVendor.findMany).mockResolvedValue([{ id: 'vendor-1', name: 'Acme Supply' }] as never);

    const result = await service.list(orgId, { page: 2, pageSize: 2, entityId: undefined });

    expect(db.finPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 2, take: 2 }));
    expect(db.salesCustomer.findMany).toHaveBeenCalledWith({
      where: { orgId, id: { in: ['customer-1'] } },
      select: { id: true, name: true },
    });
    expect(result.data.map((row) => [row.partnerName, row.appliedAmount, row.unappliedAmount])).toEqual([
      ['Northwind', 60, 40],
      ['Acme Supply', 0, 40],
    ]);
  });

  describe('refund', () => {
    const onAccount = (type: 'CUSTOMER_PAYMENT' | 'VENDOR_PAYMENT') => ({
      ...paymentRecord('payment-1', 100, [80]),
      type,
      entityId: 'partner-1',
      accountId: 'cash',
      reference: 'BANK-9',
      date,
      refunds: [],
    });

    it('pays a customer back from receivables what is left on account', async () => {
      tx.finPayment.findFirst.mockResolvedValue(onAccount('CUSTOMER_PAYMENT'));
      tx.finPayment.findUniqueOrThrow.mockResolvedValue({ ...onAccount('CUSTOMER_PAYMENT'), refunds: prismaDecimals([{ amount: 20 }]) });

      const result = await service.refund(orgId, 'payment-1', { amount: 20, method: 'Check' }, actorId);

      expect(tx.finPaymentRefund.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ orgId, paymentId: 'payment-1', amount: 20, method: 'Check', createdBy: actorId }),
      });
      expect(posting.postJournal).toHaveBeenCalledWith(tx, expect.objectContaining({
        description: 'Refund to Harbor Hotel (BANK-9)',
        referenceType: 'FIN_PAYMENT_REFUND',
        referenceId: 'refund-1',
        lines: [
          { accountId: 'ar', debit: 20, description: 'Customer credit refunded' },
          { accountId: 'cash', credit: 20, description: 'Refund paid' },
        ],
      }));
      expect(result).toMatchObject({ refundedAmount: 20, unappliedAmount: 0 });
    });

    it('takes back a vendor prepayment into cash against payables', async () => {
      tx.finPayment.findFirst.mockResolvedValue(onAccount('VENDOR_PAYMENT'));
      tx.finPayment.findUniqueOrThrow.mockResolvedValue(onAccount('VENDOR_PAYMENT'));

      await service.refund(orgId, 'payment-1', { amount: 5, method: 'ACH' }, actorId);

      expect(posting.postJournal).toHaveBeenCalledWith(tx, expect.objectContaining({
        description: 'Refund from Lumen Works (BANK-9)',
        lines: [
          { accountId: 'cash', debit: 5, description: 'Prepayment returned' },
          { accountId: 'ap', credit: 5, description: 'Vendor prepayment refunded' },
        ],
      }));
    });

    it('never refunds more than is on account', async () => {
      tx.finPayment.findFirst.mockResolvedValue(onAccount('CUSTOMER_PAYMENT'));

      await expect(service.refund(orgId, 'payment-1', { amount: 20.01, method: 'Check' }, actorId))
        .rejects.toThrow('exceeds the unapplied amount of 20.00');
      expect(tx.finPaymentRefund.create).not.toHaveBeenCalled();
    });

    it('refuses a refund dated before its payment', async () => {
      tx.finPayment.findFirst.mockResolvedValue(onAccount('CUSTOMER_PAYMENT'));

      await expect(service.refund(
        orgId,
        'payment-1',
        { amount: 5, method: 'Check', date: new Date('2026-08-26T00:00:00.000Z') },
        actorId
      )).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: 'A refund cannot be dated before its payment (2026-08-27)',
      });
      expect(tx.finPaymentRefund.create).not.toHaveBeenCalled();
      expect(posting.postJournal).not.toHaveBeenCalled();
    });

    it('dates a refund of a post-dated payment on the payment date by default', async () => {
      // Today is 17 November 2026; the cheque is dated 5 January 2027.
      const postDated = { ...onAccount('CUSTOMER_PAYMENT'), date: new Date('2027-01-05T00:00:00.000Z') };
      tx.finPayment.findFirst.mockResolvedValue(postDated);
      tx.finPayment.findUniqueOrThrow.mockResolvedValue(postDated);

      await service.refund(orgId, 'payment-1', { amount: 5, method: 'Check' }, actorId);

      expect(tx.finPaymentRefund.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ date: new Date('2027-01-05T00:00:00.000Z') }),
      });
      expect(posting.postJournal).toHaveBeenCalledWith(tx, expect.objectContaining({
        date: new Date('2027-01-05T00:00:00.000Z'),
      }));
    });

    it('dates a refund of an earlier payment today by default', async () => {
      tx.finPayment.findFirst.mockResolvedValue(onAccount('CUSTOMER_PAYMENT'));
      tx.finPayment.findUniqueOrThrow.mockResolvedValue(onAccount('CUSTOMER_PAYMENT'));

      await service.refund(orgId, 'payment-1', { amount: 5, method: 'Check' }, actorId);

      expect(posting.postJournal).toHaveBeenCalledWith(tx, expect.objectContaining({
        date: new Date('2026-11-17T00:00:00.000Z'),
      }));
    });

    it('refunds from another active cash account when one is chosen', async () => {
      tx.finPayment.findFirst.mockResolvedValue(onAccount('CUSTOMER_PAYMENT'));
      tx.finPayment.findUniqueOrThrow.mockResolvedValue(onAccount('CUSTOMER_PAYMENT'));
      tx.finAccount.findFirst.mockResolvedValue({ id: 'bank-2' });

      await service.refund(orgId, 'payment-1', { amount: 5, method: 'Check', accountId: 'bank-2' }, actorId);

      expect(tx.finAccount.findFirst).toHaveBeenCalledWith({
        where: { id: 'bank-2', orgId, isActive: true, type: 'ASSET', code: { startsWith: '10' } },
        select: { id: true },
      });
      expect(posting.postJournal).toHaveBeenCalledWith(tx, expect.objectContaining({
        lines: [
          { accountId: 'ar', debit: 5, description: 'Customer credit refunded' },
          { accountId: 'bank-2', credit: 5, description: 'Refund paid' },
        ],
      }));
    });

    it("names the payment's deactivated account instead of refunding through it", async () => {
      tx.finPayment.findFirst.mockResolvedValue({
        ...onAccount('CUSTOMER_PAYMENT'),
        account: { id: 'cash', code: '1010', name: 'Old Bank', isActive: false },
      });

      await expect(service.refund(orgId, 'payment-1', { amount: 5, method: 'Check' }, actorId))
        .rejects.toMatchObject({
          code: 'CONFLICT',
          message: "The payment's account 1010 Old Bank is inactive; choose an active cash or bank account for the refund",
        });
      expect(tx.finPaymentRefund.create).not.toHaveBeenCalled();
      expect(posting.postJournal).not.toHaveBeenCalled();
    });
  });
});
