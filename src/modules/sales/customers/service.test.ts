import { beforeEach, describe, expect, it, vi } from 'vitest';

const { tx, writeAudit } = vi.hoisted(() => {
  const tx = {
    salesCustomer: {
      create: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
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

import { db } from '@/shared/db/client';
import { CustomerService } from './service';

describe('CustomerService', () => {
  const orgId = 'org-a';
  const actorId = 'user-a';
  let service: CustomerService;

  beforeEach(() => {
    service = new CustomerService();
    vi.clearAllMocks();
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
});
