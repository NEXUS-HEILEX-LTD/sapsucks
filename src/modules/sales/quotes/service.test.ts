import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const helpers = vi.hoisted(() => ({
  assertBaseCurrency: vi.fn(),
  assertCustomer: vi.fn(),
  assertProducts: vi.fn(),
  nextDocumentNumber: vi.fn(),
  writeAudit: vi.fn(),
}));

const { tx } = vi.hoisted(() => ({
  tx: {
    salesQuote: {
      create: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUniqueOrThrow: vi.fn(),
    },
    salesQuoteLine: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
  },
}));

const automaticStatuses = vi.hoisted(() => ({ refreshAutomaticStatuses: vi.fn(async () => []) }));
vi.mock('@/shared/db/automatic-statuses', () => automaticStatuses);

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    salesQuote: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
  },
}));

vi.mock('@/shared/db/erp', () => helpers);

import { db } from '@/shared/db/client';
import { QuoteService } from './service';

describe('QuoteService', () => {
  const orgId = 'org-a';
  const actorId = 'user-a';
  let service: QuoteService;

  beforeEach(() => {
    service = new QuoteService();
    vi.clearAllMocks();
    helpers.assertBaseCurrency.mockResolvedValue('USD');
    helpers.nextDocumentNumber.mockResolvedValue('QT-000042');
  });

  it('stores exact half-up cent totals where binary floats rounded the wrong way', async () => {
    tx.salesQuote.create.mockResolvedValue({ id: 'quote-2', quoteNumber: 'QT-000042' });

    await service.create(orgId, {
      customerId: 'customer-1',
      taxRate: 7.25,
      lines: [
        { productId: 'product-1', quantity: 1, unitPrice: 6.1, discount: 5 },
        { productId: 'product-2', quantity: 1, unitPrice: 192.2 },
      ],
    }, actorId);

    const data = tx.salesQuote.create.mock.calls[0][0].data;
    // 6.10 less 5% = 5.795 -> 5.80 (floats gave 5.79); 198.00 x 7.25% = 14.355 -> 14.36.
    expect(data.lines.create.map((line: { total: { toFixed(places: number): string } }) => line.total.toFixed(2)))
      .toEqual(['5.80', '192.20']);
    expect(data.subtotal.toFixed(2)).toBe('198.00');
    expect(data.taxAmount.toFixed(2)).toBe('14.36');
    expect(data.total.toFixed(2)).toBe('212.36');
  });

  it('edits a draft quote customer and lines together', async () => {
    tx.salesQuote.findFirst.mockResolvedValue({
      id: 'quote-1', status: 'DRAFT', customerId: 'customer-1',
      taxRate: new Prisma.Decimal(10), subtotal: new Prisma.Decimal(5), total: new Prisma.Decimal(5.5),
    });
    tx.salesQuote.findUniqueOrThrow.mockResolvedValue({ id: 'quote-1', customerId: 'customer-2', total: new Prisma.Decimal(27.45) });

    await service.update(orgId, 'quote-1', {
      customerId: 'customer-2',
      lines: [
        { productId: 'product-1', quantity: 2, unitPrice: 10 },
        { productId: 'product-2', quantity: 1, unitPrice: 5.5, discount: 10 },
      ],
    }, actorId);

    expect(helpers.assertCustomer).toHaveBeenCalledWith(tx, orgId, 'customer-2');
    expect(tx.salesQuoteLine.deleteMany).toHaveBeenCalledWith({ where: { quoteId: 'quote-1' } });
    expect(tx.salesQuote.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'quote-1', orgId, status: 'DRAFT' },
      data: expect.objectContaining({
        customerId: 'customer-2',
        subtotal: 24.95,
        taxAmount: 2.5,
        total: 27.45,
      }),
    }));
  });

  it('refuses to edit a quote that has been sent', async () => {
    tx.salesQuote.findFirst.mockResolvedValue({ id: 'quote-1', status: 'SENT' });

    await expect(service.update(orgId, 'quote-1', { notes: 'late' }, actorId)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(tx.salesQuote.update).not.toHaveBeenCalled();
  });

  it('creates a tenant-validated quote with canonical totals and an audit record', async () => {
    tx.salesQuote.create.mockResolvedValue({ id: 'quote-1', quoteNumber: 'QT-000042', total: 194.4 });
    const lines = [{ productId: 'product-1', quantity: 2, unitPrice: 100, discount: 10 }];

    const result = await service.create(orgId, { customerId: 'customer-1', taxRate: 8, lines }, actorId);

    expect(result.total).toBe(194.4);
    expect(helpers.assertCustomer).toHaveBeenCalledWith(tx, orgId, 'customer-1');
    expect(helpers.assertProducts).toHaveBeenCalledWith(tx, orgId, ['product-1']);
    expect(helpers.nextDocumentNumber).toHaveBeenCalledWith(tx, orgId, 'SALES_QUOTE', 'QT');
    expect(tx.salesQuote.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId,
        customerId: 'customer-1',
        quoteNumber: 'QT-000042',
        subtotal: 180,
        taxAmount: 14.4,
        total: 194.4,
        lines: {
          create: [expect.objectContaining({ productId: 'product-1', discount: 10, total: 180 })],
        },
      }),
      include: expect.any(Object),
    });
    expect(helpers.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'CREATE', entityId: 'quote-1', userId: actorId })
    );
  });

  it('rejects invalid line totals before opening a transaction', async () => {
    await expect(
      service.create(orgId, {
        customerId: 'customer-1',
        lines: [{ productId: 'product-1', quantity: 0, unitPrice: 100 }],
      })
    ).rejects.toThrow('Quantities must be positive');
    expect(helpers.assertCustomer).not.toHaveBeenCalled();
  });

  it('scopes ID lookup to the tenant and rejects a cross-tenant miss', async () => {
    vi.mocked(db.salesQuote.findFirst).mockResolvedValue(null);

    await expect(service.getById(orgId, 'quote-from-org-b')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.salesQuote.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'quote-from-org-b', orgId } })
    );
  });

  it('uses the tenant compound key for document-number lookup', async () => {
    vi.mocked(db.salesQuote.findUnique).mockResolvedValue({ id: 'quote-1' } as never);

    await service.getByNumber(orgId, 'QT-000042');

    expect(db.salesQuote.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId_quoteNumber: { orgId, quoteNumber: 'QT-000042' } } })
    );
  });

  it('paginates and searches only inside the tenant', async () => {
    vi.mocked(db.salesQuote.findMany).mockResolvedValue([]);
    vi.mocked(db.salesQuote.count).mockResolvedValue(21);

    const result = await service.list(orgId, {
      page: 2,
      pageSize: 20,
      status: 'SENT',
      customerId: 'customer-1',
      search: '42',
    });

    expect(db.salesQuote.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ orgId, status: 'SENT', customerId: 'customer-1' }),
        skip: 20,
        take: 20,
      })
    );
    expect(result.totalPages).toBe(2);
  });

  it('enforces the quote status machine', async () => {
    tx.salesQuote.findFirst.mockResolvedValue({ id: 'quote-1', status: 'SENT' });

    await expect(service.updateStatus(orgId, 'quote-1', 'DRAFT', actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(tx.salesQuote.update).not.toHaveBeenCalled();
  });

  it('applies an allowed transition and audits the old and new status', async () => {
    tx.salesQuote.findFirst.mockResolvedValue({ id: 'quote-1', status: 'DRAFT' });
    tx.salesQuote.update.mockResolvedValue({ id: 'quote-1', status: 'SENT' });

    await service.updateStatus(orgId, 'quote-1', 'SENT', actorId);

    expect(tx.salesQuote.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'quote-1' }, data: { status: 'SENT' } })
    );
    expect(helpers.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ oldValues: { status: 'DRAFT' }, newValues: { status: 'SENT' } })
    );
  });

  it('atomically replaces draft lines and recalculates tax', async () => {
    tx.salesQuote.findFirst.mockResolvedValue({ id: 'quote-1', status: 'DRAFT', taxRate: 10 });
    tx.salesQuote.findUniqueOrThrow.mockResolvedValue({ id: 'quote-1', total: 104.5 });
    const lines = [
      { productId: 'product-1', quantity: 3, unitPrice: 15 },
      { productId: 'product-2', quantity: 1, unitPrice: 50 },
    ];

    await service.updateLines(orgId, 'quote-1', lines, actorId);

    expect(helpers.assertProducts).toHaveBeenCalledWith(tx, orgId, ['product-1', 'product-2']);
    expect(tx.salesQuoteLine.deleteMany).toHaveBeenCalledWith({ where: { quoteId: 'quote-1' } });
    expect(tx.salesQuoteLine.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ quoteId: 'quote-1', productId: 'product-1', total: 45 }),
        expect.objectContaining({ quoteId: 'quote-1', productId: 'product-2', total: 50 }),
      ],
    });
    expect(tx.salesQuote.updateMany).toHaveBeenCalledWith({
      where: { id: 'quote-1', orgId, status: 'DRAFT' },
      data: { subtotal: 95, taxAmount: 9.5, total: 104.5 },
    });
    expect(tx.salesQuote.updateMany.mock.invocationCallOrder[0])
      .toBeLessThan(tx.salesQuoteLine.deleteMany.mock.invocationCallOrder[0]);
  });

  it('refuses to replace the lines of a quote sent after it was read', async () => {
    tx.salesQuote.findFirst.mockResolvedValue({ id: 'quote-1', status: 'DRAFT', taxRate: 0, customerId: 'customer-1' });
    tx.salesQuote.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.updateLines(orgId, 'quote-1', [{ productId: 'product-1', quantity: 1, unitPrice: 5 }], actorId))
      .rejects.toMatchObject({ code: 'CONFLICT', message: 'Only draft quotes can be edited' });
    expect(tx.salesQuoteLine.deleteMany).not.toHaveBeenCalled();
  });

  it('allows metadata and tax changes only while draft', async () => {
    tx.salesQuote.findFirst.mockResolvedValue({
      id: 'quote-1', status: 'DRAFT', customerId: 'customer-1',
      subtotal: new Prisma.Decimal(100), total: new Prisma.Decimal(100),
    });
    tx.salesQuote.findUniqueOrThrow.mockResolvedValue({ id: 'quote-1', customerId: 'customer-1', total: new Prisma.Decimal(107.25) });

    await service.update(orgId, 'quote-1', { taxRate: 7.25, notes: 'Net 30' }, actorId);

    expect(tx.salesQuote.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'quote-1', orgId, status: 'DRAFT' },
        data: expect.objectContaining({ taxRate: 7.25, taxAmount: 7.25, total: 107.25, notes: 'Net 30' }),
      })
    );
  });

  it('leaves CONVERTED to conversion: an accepted quote cannot be marked converted by hand', async () => {
    tx.salesQuote.findFirst.mockResolvedValue({ id: 'quote-1', status: 'ACCEPTED' });

    // Marked converted without an order, the quote could never be converted.
    await expect(service.updateStatus(orgId, 'quote-1', 'CONVERTED', actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Cannot change quote from ACCEPTED to CONVERTED',
    });
    expect(tx.salesQuote.update).not.toHaveBeenCalled();
  });

  it('edits drafts and changes statuses in serializable transactions', async () => {
    tx.salesQuote.findFirst.mockResolvedValue({
      id: 'quote-1', status: 'DRAFT', customerId: 'customer-1',
      taxRate: new Prisma.Decimal(10), subtotal: new Prisma.Decimal(100), total: new Prisma.Decimal(110),
    });
    tx.salesQuote.findUniqueOrThrow.mockResolvedValue({ id: 'quote-1', customerId: 'customer-1', total: new Prisma.Decimal(120) });
    tx.salesQuote.update.mockResolvedValue({ id: 'quote-1', status: 'SENT' });

    // Edits compute totals from the row they read, and a status change rewrites the status it read:
    // at READ COMMITTED concurrent ones mixed totals, or a Reject overwrote an Accept.
    await service.updateLines(orgId, 'quote-1', [{ productId: 'product-1', quantity: 2, unitPrice: 100 }], actorId);
    await service.update(orgId, 'quote-1', { taxRate: 20 }, actorId);
    await service.updateStatus(orgId, 'quote-1', 'SENT', actorId);

    expect(db.$transaction).toHaveBeenCalledTimes(3);
    for (const [, options] of vi.mocked(db.$transaction).mock.calls) {
      expect(options).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    }
  });

  it('creates quotes serializably, so one cannot slip in while its customer is deactivated', async () => {
    tx.salesQuote.create.mockResolvedValue({ id: 'quote-1', quoteNumber: 'QT-000042', total: 10 });

    await service.create(orgId, {
      customerId: 'customer-1',
      taxRate: 0,
      lines: [{ productId: 'product-1', quantity: 1, unitPrice: 10 }],
    }, actorId);

    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it('breaks ties in the newest-first list by id so pages never overlap', async () => {
    vi.mocked(db.salesQuote.findMany).mockResolvedValue([]);
    vi.mocked(db.salesQuote.count).mockResolvedValue(0);

    await service.list(orgId, { page: 1, pageSize: 20 });

    expect(db.salesQuote.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
  });

  it('expires quotes before listing them and before a status change', async () => {
    vi.mocked(db.salesQuote.findMany).mockResolvedValue([]);
    vi.mocked(db.salesQuote.count).mockResolvedValue(0);
    tx.salesQuote.findFirst.mockResolvedValue({ id: 'quote-1', status: 'EXPIRED' });

    await service.list(orgId, { page: 1, pageSize: 20 });
    await expect(service.updateStatus(orgId, 'quote-1', 'ACCEPTED', actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    expect(automaticStatuses.refreshAutomaticStatuses).toHaveBeenCalledTimes(2);
    expect(automaticStatuses.refreshAutomaticStatuses.mock.invocationCallOrder[1])
      .toBeLessThan(tx.salesQuote.findFirst.mock.invocationCallOrder[0]);
  });
});
