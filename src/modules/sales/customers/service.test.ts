import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { tx, writeAudit } = vi.hoisted(() => {
  const tx = {
    salesCustomer: {
      create: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    salesQuote: { count: vi.fn() },
    salesOrder: { count: vi.fn() },
    salesInvoice: { count: vi.fn() },
    finPayment: { findMany: vi.fn() },
  };
  return { tx, writeAudit: vi.fn() };
});

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    salesCustomer: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
  },
}));

vi.mock('@/shared/db/erp', () => ({ writeAudit }));
const automaticStatuses = vi.hoisted(() => ({ refreshAutomaticStatuses: vi.fn() }));
vi.mock('@/shared/db/automatic-statuses', () => automaticStatuses);

import { db } from '@/shared/db/client';
import { CustomerService } from './service';
import { prismaDecimals } from '@/test/decimals';

describe('CustomerService', () => {
  const orgId = 'org-a';
  const actorId = 'user-a';
  let service: CustomerService;

  beforeEach(() => {
    service = new CustomerService();
    vi.clearAllMocks();
    // No open business unless a test says otherwise.
    tx.salesQuote.count.mockResolvedValue(0);
    tx.salesOrder.count.mockResolvedValue(0);
    tx.salesInvoice.count.mockResolvedValue(0);
    tx.finPayment.findMany.mockResolvedValue([]);
  });

  it('creates and audits a normalized customer inside one transaction', async () => {
    tx.salesCustomer.create.mockResolvedValue({
      id: 'customer-1',
      name: 'Acme',
      email: 'owner@acme.test',
    });

    const result = await service.create(
      orgId,
      { name: '  Acme  ', email: ' OWNER@ACME.TEST ', phone: ' 555-0100 ' },
      actorId
    );

    expect(result.id).toBe('customer-1');
    expect(tx.salesCustomer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId,
        name: 'Acme',
        email: 'owner@acme.test',
        phone: '555-0100',
      }),
    });
    expect(writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        orgId,
        userId: actorId,
        entityType: 'SalesCustomer',
        entityId: 'customer-1',
        action: 'CREATE',
      })
    );
  });

  it('scopes direct lookup to the organization and excludes deleted rows', async () => {
    vi.mocked(db.salesCustomer.findFirst).mockResolvedValue({ id: 'customer-1' } as never);

    await service.getById(orgId, 'customer-1');

    expect(db.salesCustomer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'customer-1', orgId, deletedAt: null } })
    );
  });

  it('does not disclose a customer from another tenant', async () => {
    vi.mocked(db.salesCustomer.findFirst).mockResolvedValue(null);

    await expect(service.getById(orgId, 'customer-from-org-b')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Customer not found',
    });
  });

  it('builds a tenant-safe searchable, paginated list', async () => {
    vi.mocked(db.salesCustomer.findMany).mockResolvedValue([]);
    vi.mocked(db.salesCustomer.count).mockResolvedValue(41);

    const result = await service.list(orgId, {
      page: 3,
      pageSize: 20,
      search: 'acme',
      isActive: true,
    });

    const expectedWhere = {
      orgId,
      deletedAt: null,
      isActive: true,
      OR: [
        { name: { contains: 'acme', mode: 'insensitive' } },
        { email: { contains: 'acme', mode: 'insensitive' } },
        { phone: { contains: 'acme', mode: 'insensitive' } },
      ],
    };
    expect(db.salesCustomer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expectedWhere, skip: 40, take: 20 })
    );
    expect(db.salesCustomer.count).toHaveBeenCalledWith({ where: expectedWhere });
    expect(result).toMatchObject({ total: 41, page: 3, pageSize: 20, totalPages: 3 });
  });

  it('checks tenancy before updating and audits the change', async () => {
    tx.salesCustomer.findFirst.mockResolvedValue({
      id: 'customer-1',
      name: 'Before',
      email: 'before@test.invalid',
      isActive: true,
    });
    tx.salesCustomer.update.mockResolvedValue({
      id: 'customer-1',
      name: 'After',
      email: 'after@test.invalid',
      isActive: true,
    });

    await service.update(
      orgId,
      'customer-1',
      { name: '  After ', email: ' AFTER@TEST.INVALID ' },
      actorId
    );

    expect(tx.salesCustomer.findFirst).toHaveBeenCalledWith({
      where: { id: 'customer-1', orgId, deletedAt: null },
    });
    expect(tx.salesCustomer.update).toHaveBeenCalledWith({
      where: { id: 'customer-1' },
      data: expect.objectContaining({ name: 'After', email: 'after@test.invalid' }),
    });
    expect(writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'UPDATE', userId: actorId })
    );
  });

  it('refuses to update a customer outside the tenant', async () => {
    tx.salesCustomer.findFirst.mockResolvedValue(null);

    await expect(service.update(orgId, 'customer-from-org-b', { name: 'Nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(tx.salesCustomer.update).not.toHaveBeenCalled();
  });

  it.each([
    ['delete', true, 'DELETE'],
    ['restore', false, 'RESTORE'],
  ] as const)('%s verifies tenancy and records the lifecycle action', async (method, deleted, action) => {
    tx.salesCustomer.findFirst.mockResolvedValue({ id: 'customer-1' });
    tx.salesCustomer.update.mockResolvedValue({ id: 'customer-1' });

    await service[method](orgId, 'customer-1', actorId);

    expect(tx.salesCustomer.findFirst).toHaveBeenCalledWith({ where: { id: 'customer-1', orgId } });
    expect(tx.salesCustomer.update).toHaveBeenCalledWith({
      where: { id: 'customer-1' },
      data: { deletedAt: deleted ? expect.any(Date) : null, isActive: !deleted },
    });
    expect(writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({ action, userId: actorId }));
  });

  it('refuses to deactivate a customer with open business and says what is open', async () => {
    tx.salesCustomer.findFirst.mockResolvedValue({ id: 'customer-1', isActive: true });
    tx.salesQuote.count.mockResolvedValue(1);
    tx.salesOrder.count.mockResolvedValue(1);
    tx.salesInvoice.count.mockResolvedValue(2);
    tx.finPayment.findMany.mockResolvedValue(prismaDecimals([
      // 100 received, 60 applied and 10 refunded: 30 is still on account.
      { amount: 100, applications: [{ amount: 60 }], refunds: [{ amount: 10 }] },
      // Fully applied, and fully refunded: nothing left.
      { amount: 50, applications: [{ amount: 30 }, { amount: 20 }], refunds: [] },
      { amount: 40, applications: [], refunds: [{ amount: 40 }] },
    ]));

    await expect(service.update(orgId, 'customer-1', { isActive: false }, actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'This customer has open documents: 2 invoices, 1 order, 1 quote, 1 payment with an unapplied balance. ' +
        'Close or cancel them before deactivating.',
    });

    expect(tx.salesCustomer.update).not.toHaveBeenCalled();
    expect(tx.salesQuote.count).toHaveBeenCalledWith({
      where: { orgId, customerId: 'customer-1', status: { in: ['DRAFT', 'SENT', 'ACCEPTED'] } },
    });
    // Orders are open until cancelled or invoiced (invoicing needs an active customer).
    expect(tx.salesOrder.count).toHaveBeenCalledWith({
      where: {
        orgId,
        customerId: 'customer-1',
        OR: [
          { status: { in: ['DRAFT', 'CONFIRMED', 'PROCESSING'] } },
          { status: { in: ['SHIPPED', 'DELIVERED'] }, invoices: { none: { status: { not: 'CANCELLED' } } } },
        ],
      },
    });
    expect(tx.salesInvoice.count).toHaveBeenCalledWith({
      where: { orgId, customerId: 'customer-1', status: { in: ['DRAFT', 'SENT', 'PARTIAL', 'OVERDUE'] } },
    });
    expect(tx.finPayment.findMany).toHaveBeenCalledWith({
      where: { orgId, type: 'CUSTOMER_PAYMENT', entityId: 'customer-1', reversedAt: null },
      select: { amount: true, applications: { select: { amount: true } }, refunds: { select: { amount: true } } },
    });
  });

  it('refuses to delete a customer with open business', async () => {
    tx.salesCustomer.findFirst.mockResolvedValue({ id: 'customer-1', isActive: false });
    tx.salesOrder.count.mockResolvedValue(3);

    await expect(service.delete(orgId, 'customer-1', actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'This customer has open documents: 3 orders. Close or cancel them before deleting.',
    });
    expect(tx.salesCustomer.update).not.toHaveBeenCalled();
  });

  it('deactivates and deletes a settled customer in serializable transactions', async () => {
    tx.salesCustomer.findFirst.mockResolvedValue({ id: 'customer-1', isActive: true });
    tx.salesCustomer.update.mockResolvedValue({ id: 'customer-1', isActive: false });
    tx.finPayment.findMany.mockResolvedValue(prismaDecimals([
      { amount: 50, applications: [{ amount: 50 }], refunds: [] },
    ]));

    await service.update(orgId, 'customer-1', { isActive: false }, actorId);
    await service.delete(orgId, 'customer-1', actorId);

    expect(tx.salesInvoice.count).toHaveBeenCalledTimes(2);
    expect(tx.salesCustomer.update).toHaveBeenCalledTimes(2);
    // Serializable, so a document created for the customer meanwhile fails one of the two.
    expect(db.$transaction).toHaveBeenNthCalledWith(1, expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
    expect(db.$transaction).toHaveBeenNthCalledWith(2, expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it.each([
    ['deactivating', () => service.update(orgId, 'customer-1', { isActive: false }, actorId)],
    ['deleting', () => service.delete(orgId, 'customer-1', actorId)],
  ])('refreshes document statuses before %s, in time for the check to see them', async (_action, retire) => {
    tx.salesCustomer.findFirst.mockResolvedValue({ id: 'customer-1', isActive: true });
    tx.salesCustomer.update.mockResolvedValue({ id: 'customer-1', isActive: false });

    await retire();

    expect(automaticStatuses.refreshAutomaticStatuses).toHaveBeenCalledWith(orgId);
    expect(automaticStatuses.refreshAutomaticStatuses.mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(db.$transaction).mock.invocationCallOrder[0]);
  });

  it('reactivates, restores and edits other fields without checking open business', async () => {
    tx.salesCustomer.findFirst.mockResolvedValue({ id: 'customer-1', isActive: false });
    tx.salesCustomer.update.mockResolvedValue({ id: 'customer-1', isActive: true });
    tx.salesInvoice.count.mockResolvedValue(1);

    await service.update(orgId, 'customer-1', { isActive: true }, actorId);
    await service.restore(orgId, 'customer-1', actorId);
    // Saving an inactive customer's form sends isActive: false again.
    await service.update(orgId, 'customer-1', { name: 'Renamed', isActive: false }, actorId);

    expect(tx.salesCustomer.update).toHaveBeenCalledTimes(3);
    expect(tx.salesInvoice.count).not.toHaveBeenCalled();
  });

  it('clears optional fields sent as null and leaves omitted ones unchanged', async () => {
    tx.salesCustomer.findFirst.mockResolvedValue({ id: 'customer-1', isActive: true });
    tx.salesCustomer.update.mockResolvedValue({ id: 'customer-1' });
    const optionalFields = [
      'email', 'phone', 'taxId', 'notes', 'billingAddress', 'shippingAddress', 'priceListId',
    ] as const;

    await service.update(orgId, 'customer-1', {
      email: null,
      phone: null,
      taxId: null,
      notes: null,
      billingAddress: null,
      shippingAddress: null,
      priceListId: null,
    }, actorId);
    await service.update(orgId, 'customer-1', { name: 'Acme' }, actorId);

    const cleared = tx.salesCustomer.update.mock.calls[0][0].data;
    expect(cleared).toMatchObject({ email: null, phone: null, taxId: null, notes: null, priceListId: null });
    // Json columns take DbNull, not null, to store SQL NULL.
    expect(cleared.billingAddress).toBe(Prisma.DbNull);
    expect(cleared.shippingAddress).toBe(Prisma.DbNull);
    const unchanged = tx.salesCustomer.update.mock.calls[1][0].data;
    for (const field of optionalFields) expect(unchanged[field]).toBeUndefined();
  });
});
