import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const tx = {
    purVendor: { findFirst: vi.fn() },
    purOrder: { findUnique: vi.fn() },
    purOrderLine: { update: vi.fn(), updateMany: vi.fn() },
    purBill: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
    },
    finApEntry: { create: vi.fn(), updateMany: vi.fn() },
    finJournal: { findFirst: vi.fn() },
  };
  return {
    tx,
    transaction: vi.fn(async (callback: (value: typeof tx) => unknown) =>
      callback(tx)
    ),
    findMany: vi.fn(),
    count: vi.fn(),
  };
});

const integrationMocks = vi.hoisted(() => ({
  assertBaseCurrency: vi.fn(),
  businessDateFor: vi.fn(),
  getAccountsByCode: vi.fn(),
  postJournal: vi.fn(),
  reverseJournal: vi.fn(),
  writeAudit: vi.fn(),
}));

const automaticStatuses = vi.hoisted(() => ({ refreshAutomaticStatuses: vi.fn(async () => []) }));
vi.mock('@/shared/db/automatic-statuses', () => automaticStatuses);

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: mocks.transaction,
    purBill: {
      findUnique: mocks.tx.purBill.findUnique,
      findMany: mocks.findMany,
      count: mocks.count,
    },
  },
}));

vi.mock('@/modules/finance/posting', () => ({
  getAccountsByCode: integrationMocks.getAccountsByCode,
  postJournal: integrationMocks.postJournal,
  reverseJournal: integrationMocks.reverseJournal,
}));

const openingBalances = vi.hoisted(() => ({ cancelOpeningDocument: vi.fn() }));
vi.mock('@/modules/finance/opening-balances/documents', () => openingBalances);

vi.mock('@/shared/db/erp', () => ({
  assertBaseCurrency: integrationMocks.assertBaseCurrency,
  businessDateFor: integrationMocks.businessDateFor,
  writeAudit: integrationMocks.writeAudit,
}));

import { BillService } from './service';

const d = (value: number) => new Prisma.Decimal(value);

function receivedOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: 'po-1',
    vendorId: 'vendor-1',
    status: 'RECEIVED',
    currency: 'USD',
    lines: [
      {
        id: 'order-line-1',
        productId: 'product-1',
        quantityReceived: d(5),
        quantityBilled: d(1),
        unitCost: d(10),
        accrualRounding: d(0),
        receiptLines: [{ quantityReceived: d(5), unitCost: d(10), accruedValue: d(50) }],
        billLines: [{ total: d(10), clearedValue: d(10) }],
      },
    ],
    ...overrides,
  };
}

describe('BillService', () => {
  let service: BillService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new BillService();
    mocks.tx.purVendor.findFirst.mockResolvedValue({ id: 'vendor-1' });
    mocks.tx.purOrder.findUnique.mockResolvedValue(receivedOrder());
    mocks.tx.purOrderLine.update.mockResolvedValue({});
    mocks.tx.purOrderLine.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.purBill.findFirst.mockResolvedValue(null);
    mocks.tx.purBill.findUnique.mockResolvedValue(null);
    mocks.tx.purBill.create.mockResolvedValue({
      id: 'bill-1',
      billNumber: 'B-100',
    });
    mocks.tx.purBill.findUniqueOrThrow.mockResolvedValue({
      id: 'bill-1',
      status: 'RECEIVED',
    });
    integrationMocks.assertBaseCurrency.mockResolvedValue('USD');
    integrationMocks.businessDateFor.mockImplementation(async () => {
      const now = new Date();
      return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    });
    integrationMocks.getAccountsByCode.mockResolvedValue(
      new Map([
        ['2200', { id: 'grni-account' }],
        ['1300', { id: 'tax-account' }],
        ['2000', { id: 'payables-account' }],
      ])
    );
  });

  afterEach(() => vi.useRealTimers());

  it('keeps the payable and its journal at the same cent total for sub-cent unit costs', async () => {
    mocks.tx.purOrder.findUnique.mockResolvedValue(receivedOrder({
      lines: [{
        id: 'order-line-1',
        productId: 'product-1',
        quantityReceived: d(3),
        quantityBilled: d(0),
        unitCost: new Prisma.Decimal('1.3333'),
        accrualRounding: d(0),
        receiptLines: [{ quantityReceived: d(3), unitCost: new Prisma.Decimal('1.3333'), accruedValue: d(4) }],
        billLines: [],
      }],
    }));

    await service.create(
      'org-1',
      {
        vendorId: 'vendor-1',
        orderId: 'po-1',
        billNumber: 'B-101',
        issueDate: new Date('2026-01-01T12:00:00Z'),
        dueDate: new Date('2026-01-31T12:00:00Z'),
        taxRate: 10,
        lines: [{ orderLineId: 'order-line-1', quantity: 3, unitCost: 1.3333 }],
      },
      'actor-1'
    );

    // 3 x 1.3333 = 3.9999 is billed as 4.00; 10% tax is 0.40. Previously the bill and its
    // payable stored 4.3999 while the journal posted 4.40, so a full payment of 4.40 broke
    // the paid_amount <= total constraint.
    const bill = mocks.tx.purBill.create.mock.calls[0][0].data;
    expect(bill.lines.create[0].total.toFixed(4)).toBe('4.0000');
    expect(bill.subtotal.toFixed(4)).toBe('4.0000');
    expect(bill.taxAmount.toFixed(4)).toBe('0.4000');
    expect(bill.total.toFixed(4)).toBe('4.4000');
    const payable = mocks.tx.finApEntry.create.mock.calls[0][0].data;
    expect(payable.amount.toFixed(4)).toBe('4.4000');
    const journal = integrationMocks.postJournal.mock.calls[0][1];
    expect(journal.lines.map((line: { debit?: unknown; credit?: unknown }) => String(line.debit ?? line.credit)))
      .toEqual(['4', '0.4', '4.4']);
  });

  it('posts the GRNI cent of a bill whose total rounds to zero', async () => {
    integrationMocks.getAccountsByCode.mockResolvedValue(
      new Map([
        ['2200', { id: 'grni-account' }],
        ['1300', { id: 'tax-account' }],
        ['2000', { id: 'payables-account' }],
        ['5100', { id: 'rounding-account' }],
      ])
    );
    // Three units at 0.003 were received (2200 credited 0.01) and the first was billed. The
    // second unit bills 0.00, but the one that stays unbilled is worth 0.00, so the cent goes.
    mocks.tx.purOrder.findUnique.mockResolvedValue(receivedOrder({
      lines: [{
        id: 'order-line-1',
        productId: 'product-1',
        quantityReceived: d(3),
        quantityBilled: d(1),
        unitCost: new Prisma.Decimal('0.003'),
        accrualRounding: d(0),
        receiptLines: [{ quantityReceived: d(3), unitCost: new Prisma.Decimal('0.003'), accruedValue: d(0.01) }],
        billLines: [{ total: d(0), clearedValue: d(0) }],
      }],
    }));

    await service.create(
      'org-1',
      {
        vendorId: 'vendor-1',
        orderId: 'po-1',
        billNumber: 'B-ZERO',
        issueDate: new Date('2026-01-01T12:00:00Z'),
        dueDate: new Date('2026-01-31T12:00:00Z'),
        lines: [{ orderLineId: 'order-line-1', quantity: 1, unitCost: 0.003 }],
      },
      'actor-1'
    );

    expect(mocks.tx.purBill.create.mock.calls[0][0].data.total.toFixed(2)).toBe('0.00');
    expect(integrationMocks.postJournal).toHaveBeenCalledTimes(1);
    const journal = integrationMocks.postJournal.mock.calls[0][1];
    const amounts = journal.lines.map(
      (line: { accountId: string; debit?: Prisma.Decimal; credit?: Prisma.Decimal }) =>
        [line.accountId, line.debit?.toFixed(2) ?? null, line.credit?.toFixed(2) ?? null]
    );
    expect(amounts).toEqual([
      ['grni-account', '0.01', null],
      ['rounding-account', null, '0.01'],
      ['tax-account', '0.00', null],
      ['payables-account', null, '0.00'],
    ]);
  });

  it('records a bill that totals zero as paid, since nothing is owed and no payment could settle it', async () => {
    mocks.tx.purOrder.findUnique.mockResolvedValue(receivedOrder({
      lines: [{
        ...receivedOrder().lines[0],
        quantityBilled: d(0),
        unitCost: d(0),
        receiptLines: [{ quantityReceived: d(5), unitCost: d(0), accruedValue: d(0) }],
        billLines: [],
      }],
    }));

    await service.create(
      'org-1',
      {
        vendorId: 'vendor-1',
        orderId: 'po-1',
        billNumber: 'B-SAMPLES',
        issueDate: new Date('2026-01-01T12:00:00Z'),
        dueDate: new Date('2026-01-31T12:00:00Z'),
        lines: [{ orderLineId: 'order-line-1', quantity: 5, unitCost: 0 }],
      },
      'actor-1'
    );

    expect(mocks.tx.purBill.create.mock.calls[0][0].data).toMatchObject({ status: 'PAID', paidAt: expect.any(Date) });
    expect(mocks.tx.finApEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({ billId: 'bill-1', amount: 0, balance: 0 }) });
    expect(integrationMocks.postJournal).not.toHaveBeenCalled();
  });

  describe('clearing goods received not invoiced', () => {
    /** Two units at 0.125 were received for 0.25; one bill for one of them is still in effect. */
    const billLastUnit = async (clearedBefore: number) => {
      integrationMocks.getAccountsByCode.mockResolvedValue(
        new Map([
          ['2200', { id: 'grni-account' }],
          ['1300', { id: 'tax-account' }],
          ['2000', { id: 'payables-account' }],
          ['5100', { id: 'rounding-account' }],
        ])
      );
      const unitCost = new Prisma.Decimal('0.125');
      mocks.tx.purOrder.findUnique.mockResolvedValue(receivedOrder({
        lines: [{
          ...receivedOrder().lines[0],
          quantityReceived: d(2),
          quantityBilled: d(1),
          unitCost,
          receiptLines: [{ quantityReceived: d(2), unitCost, accruedValue: d(0.25) }],
          billLines: [{ total: d(0.13), clearedValue: d(clearedBefore) }],
        }],
      }));
      await service.create(
        'org-1',
        {
          vendorId: 'vendor-1',
          orderId: 'po-1',
          billNumber: 'B-102',
          dueDate: new Date('2099-01-31'),
          lines: [{ orderLineId: 'order-line-1', quantity: 1, unitCost: 0.125 }],
        },
        'actor-1'
      );
      return integrationMocks.postJournal.mock.calls[0][1].lines
        .map((line: { accountId: string; debit?: Prisma.Decimal; credit?: Prisma.Decimal }) =>
          [line.accountId, line.debit?.toFixed(2) ?? null, line.credit?.toFixed(2) ?? null]);
    };

    it.each([
      // The other unit's bill cleared 0.13, or 0.12 when an earlier bill had been cancelled.
      [0.13, '0.12', ['rounding-account', '0.01', null]],
      [0.12, '0.13', null],
    ])('takes out exactly what the other bills left when they cleared %d', async (before, cleared, rounding) => {
      const lines = await billLastUnit(before);

      expect(lines).toEqual([
        ['grni-account', cleared, null],
        ...(rounding ? [rounding] : []),
        ['tax-account', '0.00', null],
        ['payables-account', null, '0.13'],
      ]);
      expect(mocks.tx.purBill.create.mock.calls[0][0].data.lines.create)
        .toMatchObject([{ total: 0.13, clearedValue: Number(cleared) }]);
    });

    it('gives back a cent that earlier bills took out too much', async () => {
      expect(await billLastUnit(0.26)).toEqual([
        ['grni-account', null, '0.01'],
        ['rounding-account', '0.14', null],
        ['tax-account', '0.00', null],
        ['payables-account', null, '0.13'],
      ]);
    });
  });

  it('matches received PO quantities and clears GRNI into AP', async () => {
    await service.create(
      'org-1',
      {
        vendorId: 'vendor-1',
        orderId: 'po-1',
        billNumber: 'B-100',
        issueDate: new Date('2026-01-01T12:00:00Z'),
        dueDate: new Date('2026-01-31T12:00:00Z'),
        taxRate: 5,
        lines: [{ orderLineId: 'order-line-1', quantity: 2, unitCost: 10 }],
      },
      'actor-1'
    );

    expect(integrationMocks.assertBaseCurrency).toHaveBeenCalledWith(
      mocks.tx,
      'org-1',
      'USD'
    );
    expect(mocks.tx.purBill.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId: 'org-1',
        orderId: 'po-1',
        status: 'RECEIVED',
        billNumber: 'B-100',
        subtotal: expect.any(Prisma.Decimal),
        total: expect.any(Prisma.Decimal),
        currency: 'USD',
        issueDate: new Date('2026-01-01T00:00:00.000Z'),
        dueDate: new Date('2026-01-31T00:00:00.000Z'),
        lines: {
          create: [
            expect.objectContaining({
              orderLineId: 'order-line-1',
              productId: 'product-1',
              quantity: expect.any(Prisma.Decimal),
              unitCost: expect.any(Prisma.Decimal),
            }),
          ],
        },
      }),
    });
    expect(mocks.tx.purOrderLine.update).toHaveBeenCalledWith({
      where: { id: 'order-line-1', orderId: 'po-1' },
      data: { quantityBilled: expect.any(Prisma.Decimal) },
    });
    const billedQuantity = mocks.tx.purOrderLine.update.mock.calls[0][0].data.quantityBilled;
    expect(billedQuantity.toNumber()).toBe(3);
    expect(mocks.tx.finApEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId: 'org-1',
        vendorId: 'vendor-1',
        billId: 'bill-1',
        amount: expect.any(Prisma.Decimal),
        balance: expect.any(Prisma.Decimal),
      }),
    });
    expect(integrationMocks.getAccountsByCode).toHaveBeenCalledWith(
      mocks.tx,
      'org-1',
      ['2200', '1300', '2000', '5100']
    );
    expect(integrationMocks.postJournal).toHaveBeenCalledWith(mocks.tx, {
      orgId: 'org-1',
      createdBy: 'actor-1',
      date: new Date('2026-01-01T00:00:00.000Z'),
      description: 'Record vendor bill B-100',
      referenceType: 'PURCHASE_BILL',
      referenceId: 'bill-1',
      lines: [
        {
          accountId: 'grni-account',
          debit: 20,
          description: 'Clear goods received not invoiced',
        },
        {
          accountId: 'tax-account',
          debit: 1,
          description: 'Recoverable purchase tax',
        },
        {
          accountId: 'payables-account',
          credit: 21,
          description: 'Accounts payable',
        },
      ],
    });
    expect(integrationMocks.writeAudit).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        userId: 'actor-1',
        entityType: 'PurBill',
        entityId: 'bill-1',
        action: 'CREATE',
      })
    );
  });

  it('refuses a bill number the vendor has already used', async () => {
    mocks.tx.purBill.findFirst.mockResolvedValue({ id: 'bill-0' });

    await expect(
      service.create(
        'org-1',
        {
          vendorId: 'vendor-1',
          orderId: 'po-1',
          billNumber: ' INV-1001 ',
          dueDate: new Date('2099-01-31'),
          lines: [{ orderLineId: 'order-line-1', quantity: 1, unitCost: 10 }],
        },
        'actor-1'
      )
    ).rejects.toMatchObject({
      message: 'This vendor already has a bill numbered INV-1001',
      code: 'CONFLICT',
    });

    // Bill numbers are the vendor's own invoice numbers: unique per vendor, not per organization.
    expect(mocks.tx.purBill.findFirst).toHaveBeenCalledWith({
      where: { orgId: 'org-1', vendorId: 'vendor-1', billNumber: 'INV-1001', status: { not: 'CANCELLED' } },
      select: { id: true },
    });
    expect(mocks.tx.purBill.create).not.toHaveBeenCalled();
  });

  it('looks a bill up by its vendor and number, before cancelled ones that had the number', async () => {
    const cancelled = [{ id: 'bill-3', status: 'CANCELLED' }, { id: 'bill-1', status: 'CANCELLED' }];
    mocks.findMany.mockResolvedValueOnce([cancelled[0], { id: 'bill-2', status: 'PAID' }, cancelled[1]]);

    await expect(service.getByNumber('org-1', 'vendor-1', 'INV-1001')).resolves.toMatchObject({ id: 'bill-2' });
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orgId: 'org-1', vendorId: 'vendor-1', billNumber: 'INV-1001' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));

    mocks.findMany.mockResolvedValueOnce(cancelled);
    await expect(service.getByNumber('org-1', 'vendor-1', 'INV-1001')).resolves.toMatchObject({ id: 'bill-3' });
    mocks.findMany.mockResolvedValueOnce([]);
    await expect(service.getByNumber('org-1', 'vendor-1', 'INV-1001')).rejects.toThrow('Bill not found');
  });

  it('breaks due-date ties by id, since vendors can share bill numbers', async () => {
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);

    await service.list('org-1', { page: 2, pageSize: 10, sort: 'dueDate' });

    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ dueDate: 'asc' }, { billNumber: 'asc' }, { id: 'asc' }],
      skip: 10,
      take: 10,
    }));
  });

  it('rejects billing more than the received-unbilled PO quantity', async () => {
    await expect(
      service.create(
        'org-1',
        {
          vendorId: 'vendor-1',
          orderId: 'po-1',
          billNumber: 'B-100',
          dueDate: new Date('2099-01-31'),
          lines: [{ orderLineId: 'order-line-1', quantity: 5, unitCost: 10 }],
        },
        'actor-1'
      )
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(mocks.tx.purBill.create).not.toHaveBeenCalled();
  });

  it('rejects a bill cost that differs from the purchase order line', async () => {
    await expect(
      service.create(
        'org-1',
        {
          vendorId: 'vendor-1',
          orderId: 'po-1',
          billNumber: 'B-100',
          dueDate: new Date('2099-01-31'),
          lines: [{ orderLineId: 'order-line-1', quantity: 1, unitCost: 11 }],
        },
        'actor-1'
      )
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(mocks.tx.purBill.create).not.toHaveBeenCalled();
  });

  it('requires a tenant-owned purchase order with the same vendor', async () => {
    mocks.tx.purOrder.findUnique.mockResolvedValue(
      receivedOrder({ vendorId: 'vendor-2' })
    );

    await expect(
      service.create(
        'org-1',
        {
          vendorId: 'vendor-1',
          orderId: 'po-1',
          billNumber: 'B-100',
          dueDate: new Date('2099-01-31'),
          lines: [{ orderLineId: 'order-line-1', quantity: 1, unitCost: 10 }],
        },
        'actor-1'
      )
    ).rejects.toThrow('Bill vendor must match');
  });

  it('allows billing received-unbilled quantities after a partial PO is cancelled', async () => {
    mocks.tx.purOrder.findUnique.mockResolvedValue(
      receivedOrder({ status: 'CANCELLED' })
    );

    await service.create(
      'org-1',
      {
        vendorId: 'vendor-1',
        orderId: 'po-1',
        billNumber: 'B-CLOSED-PO',
        dueDate: new Date('2099-01-31'),
        lines: [{ orderLineId: 'order-line-1', quantity: 1, unitCost: 10 }],
      },
      'actor-1'
    );

    expect(mocks.tx.purBill.create).toHaveBeenCalled();
    expect(mocks.tx.purOrderLine.update).toHaveBeenCalled();
  });

  it('accepts a due-today date when issue date defaults to today', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-15T19:30:00Z'));

    await service.create(
      'org-1',
      {
        vendorId: 'vendor-1',
        orderId: 'po-1',
        billNumber: 'B-TODAY',
        dueDate: new Date('2026-04-15T00:00:00Z'),
        lines: [{ orderLineId: 'order-line-1', quantity: 1, unitCost: 10 }],
      },
      'actor-1'
    );

    expect(mocks.tx.purBill.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        issueDate: new Date('2026-04-15T00:00:00Z'),
        dueDate: new Date('2026-04-15T00:00:00Z'),
      }),
    });
  });

  it('prevents manually bypassing the payment workflow', async () => {
    mocks.tx.purBill.findUnique.mockResolvedValue({
      id: 'bill-1',
      orgId: 'org-1',
      orderId: 'po-1',
      status: 'RECEIVED',
      lines: [],
      apEntries: [{ id: 'ap-1' }],
    });

    await expect(
      service.updateStatus('org-1', 'bill-1', 'PAID', 'actor-1')
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(mocks.tx.purBill.update).not.toHaveBeenCalled();
  });

  describe('manual status changes, like invoices', () => {
    const openBill = {
      id: 'bill-1',
      orgId: 'org-1',
      orderId: 'po-1',
      status: 'RECEIVED',
      total: d(21),
      paidAmount: d(0),
      dueDate: new Date('2026-03-10T00:00:00Z'),
      lines: [],
      apEntries: [{ id: 'ap-1' }],
    };

    beforeEach(() => {
      integrationMocks.businessDateFor.mockResolvedValue(new Date('2026-03-10T00:00:00Z'));
    });

    it('refuses to mark a bill overdue on or before its due date', async () => {
      mocks.tx.purBill.findUnique.mockResolvedValue(openBill);

      await expect(
        service.updateStatus('org-1', 'bill-1', 'OVERDUE', 'actor-1')
      ).rejects.toMatchObject({ message: 'Bill is not overdue', code: 'CONFLICT' });
      expect(mocks.tx.purBill.update).not.toHaveBeenCalled();
    });

    it('marks a bill overdue once its due date has passed', async () => {
      mocks.tx.purBill.findUnique.mockResolvedValue({
        ...openBill,
        dueDate: new Date('2026-03-09T00:00:00Z'),
      });

      await service.updateStatus('org-1', 'bill-1', 'OVERDUE', 'actor-1');

      expect(mocks.tx.purBill.update).toHaveBeenCalledWith({
        where: { id: 'bill-1', orgId: 'org-1' },
        data: { status: 'OVERDUE' },
      });
    });

    it('cancels a paid bill only if it totals zero, as nothing was paid on it', async () => {
      const paid = { ...openBill, status: 'PAID' };
      mocks.tx.finJournal.findFirst.mockResolvedValue(null);
      mocks.tx.purBill.findUnique.mockResolvedValue({ ...paid, total: d(21), paidAmount: d(21) });
      await expect(
        service.updateStatus('org-1', 'bill-1', 'CANCELLED', 'actor-1')
      ).rejects.toMatchObject({ message: 'Bill in PAID status cannot be changed', code: 'CONFLICT' });
      expect(mocks.tx.purBill.update).not.toHaveBeenCalled();

      mocks.tx.purBill.findUnique.mockResolvedValue({ ...paid, total: d(0) });
      await service.updateStatus('org-1', 'bill-1', 'CANCELLED', 'actor-1');
      expect(mocks.tx.purBill.update).toHaveBeenCalledWith({
        where: { id: 'bill-1', orgId: 'org-1' },
        data: { status: 'CANCELLED' },
      });
    });

    it('refuses to return a partly paid bill to received', async () => {
      mocks.tx.purBill.findUnique.mockResolvedValue({
        ...openBill,
        status: 'PARTIAL',
        paidAmount: d(5),
      });

      await expect(
        service.updateStatus('org-1', 'bill-1', 'RECEIVED', 'actor-1')
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(mocks.tx.purBill.update).not.toHaveBeenCalled();
    });
  });

  it('cancels an opening bill as the opening balance it is, not as a purchase', async () => {
    const openingDate = new Date('2026-12-31T00:00:00.000Z');
    mocks.tx.purBill.findUnique.mockResolvedValue({
      id: 'bill-1', orgId: 'org-1', orderId: null, openingDate, status: 'RECEIVED', total: d(50), paidAmount: d(0), lines: [],
    });

    await service.updateStatus('org-1', 'bill-1', 'CANCELLED', 'actor-1');

    expect(openingBalances.cancelOpeningDocument).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({ id: 'bill-1', orgId: 'org-1', openingDate }),
      { actorId: 'actor-1', kind: 'bills', reason: 'Vendor bill cancelled' }
    );
    expect(integrationMocks.reverseJournal).not.toHaveBeenCalled();
    expect(mocks.tx.purBill.update).toHaveBeenCalledWith({ where: { id: 'bill-1', orgId: 'org-1' }, data: { status: 'CANCELLED' } });
  });

  it('reverses journal, AP, and billed quantities on cancellation', async () => {
    mocks.tx.purBill.findUnique.mockResolvedValue({
      id: 'bill-1',
      orgId: 'org-1',
      orderId: 'po-1',
      status: 'RECEIVED',
      total: d(21),
      paidAmount: d(0),
      lines: [{ orderLineId: 'order-line-1', quantity: d(2) }],
      apEntries: [{ id: 'ap-1' }],
    });
    mocks.tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1' });
    mocks.tx.purBill.findUniqueOrThrow.mockResolvedValue({
      id: 'bill-1',
      status: 'CANCELLED',
    });

    await service.updateStatus('org-1', 'bill-1', 'CANCELLED', 'actor-1');

    expect(integrationMocks.reverseJournal).toHaveBeenCalledWith(
      mocks.tx,
      'org-1',
      'journal-1',
      'actor-1',
      'Vendor bill cancelled'
    );
    expect(mocks.tx.purOrderLine.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'order-line-1',
        orderId: 'po-1',
        quantityBilled: { gte: expect.any(Prisma.Decimal) },
      },
      data: { quantityBilled: { decrement: expect.any(Prisma.Decimal) } },
    });
    expect(mocks.tx.finApEntry.updateMany).toHaveBeenCalledWith({
      where: { orgId: 'org-1', billId: 'bill-1' },
      data: { balance: expect.any(Prisma.Decimal) },
    });
    expect(integrationMocks.writeAudit).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        action: 'STATUS_CHANGE',
        oldValues: { status: 'RECEIVED' },
        newValues: { status: 'CANCELLED' },
      })
    );
  });

  it('applies automatic overdue statuses before reading a bill', async () => {
    mocks.tx.purBill.findUnique.mockResolvedValue({ id: 'bill-1', status: 'OVERDUE' });

    await service.getById('org-1', 'bill-1');

    expect(automaticStatuses.refreshAutomaticStatuses).toHaveBeenCalledWith('org-1');
    expect(automaticStatuses.refreshAutomaticStatuses.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.tx.purBill.findUnique.mock.invocationCallOrder[0]);
  });
});
