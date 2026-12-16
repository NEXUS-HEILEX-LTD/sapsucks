import { beforeEach, describe, expect, it, vi } from 'vitest';

const { tx, writeAudit } = vi.hoisted(() => ({
  tx: {
    finAccount: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
  writeAudit: vi.fn(),
}));

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    finAccount: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  },
}));

vi.mock('@/shared/db/erp', () => ({ writeAudit }));

import { db } from '@/shared/db/client';
import { AccountService } from './service';

describe('AccountService', () => {
  const orgId = 'org-a';
  const actorId = 'user-a';
  let service: AccountService;

  beforeEach(() => {
    service = new AccountService();
    vi.clearAllMocks();
  });

  it('creates and audits a normalized top-level account', async () => {
    tx.finAccount.create.mockResolvedValue({ id: 'account-1', code: '1000', name: 'Cash', type: 'ASSET' });

    await service.create(orgId, { code: ' 1000 ', name: ' Cash ', type: 'ASSET' }, actorId);

    expect(tx.finAccount.create).toHaveBeenCalledWith({
      data: {
        orgId,
        code: '1000',
        name: 'Cash',
        type: 'ASSET',
        parentId: undefined,
        description: undefined,
      },
    });
    expect(writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'CREATE', entityId: 'account-1', userId: actorId })
    );
  });

  it('requires a parent from the same tenant with the same account type', async () => {
    tx.finAccount.findFirst.mockResolvedValue({ id: 'parent-1', type: 'LIABILITY' });

    await expect(
      service.create(orgId, {
        code: '1010',
        name: 'Petty Cash',
        type: 'ASSET',
        parentId: 'parent-1',
      })
    ).rejects.toThrow('Parent and child account types must match');
    expect(tx.finAccount.findFirst).toHaveBeenCalledWith({ where: { id: 'parent-1', orgId } });
    expect(tx.finAccount.create).not.toHaveBeenCalled();
  });

  it('does not disclose an account from another tenant', async () => {
    vi.mocked(db.finAccount.findFirst).mockResolvedValue(null);

    await expect(service.getById(orgId, 'account-from-org-b')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.finAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'account-from-org-b', orgId } })
    );
  });

  it('uses the organization compound key for code lookup', async () => {
    vi.mocked(db.finAccount.findUnique).mockResolvedValue({ id: 'account-1' } as never);

    await service.getByCode(orgId, '1000');

    expect(db.finAccount.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId_code: { orgId, code: '1000' } } })
    );
  });

  it('combines tenant, hierarchy, status, type, and search filters', async () => {
    vi.mocked(db.finAccount.findMany).mockResolvedValue([]);
    vi.mocked(db.finAccount.count).mockResolvedValue(0);

    await service.list(orgId, {
      type: 'ASSET',
      isActive: true,
      topLevelOnly: true,
      search: 'cash',
    });

    expect(db.finAccount.findMany).toHaveBeenCalledWith({
      where: {
        orgId,
        type: 'ASSET',
        isActive: true,
        parentId: null,
        OR: [
          { code: { contains: 'cash', mode: 'insensitive' } },
          { name: { contains: 'cash', mode: 'insensitive' } },
        ],
      },
      orderBy: { code: 'asc' },
      include: { parent: true },
      skip: 0,
      take: 20,
    });
  });

  it('pages, filters by code prefix and resolves selected ids for pickers', async () => {
    vi.mocked(db.finAccount.findMany).mockResolvedValue([]);
    vi.mocked(db.finAccount.count).mockResolvedValue(41);

    const result = await service.list(orgId, {
      codePrefix: '10',
      ids: ['cash'],
      page: 3,
      pageSize: 20,
    });

    expect(db.finAccount.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orgId, id: { in: ['cash'] }, code: { startsWith: '10' } },
      skip: 40,
      take: 20,
    }));
    expect(result).toMatchObject({ total: 41, page: 3, totalPages: 3 });
  });

  it('builds the chart hierarchy without losing orphan-safe roots', async () => {
    vi.mocked(db.finAccount.findMany).mockResolvedValue([
      {
        id: 'root', code: '1000', name: 'Assets', description: null, type: 'ASSET', parentId: null,
        isSystem: true, isActive: true,
      },
      {
        id: 'child', code: '1010', name: 'Cash', description: null, type: 'ASSET', parentId: 'root',
        isSystem: false, isActive: true,
      },
      {
        id: 'orphan', code: '1099', name: 'Orphan', description: null, type: 'ASSET', parentId: 'missing',
        isSystem: false, isActive: true,
      },
    ] as never);

    const tree = await service.getTree(orgId);

    expect(tree.map((node) => node.id)).toEqual(['root', 'orphan']);
    expect(tree[0].children.map((node) => node.id)).toEqual(['child']);
  });

  it('protects system accounts from deactivation', async () => {
    tx.finAccount.findFirst.mockResolvedValue({ id: 'account-1', type: 'ASSET', isSystem: true });

    await expect(service.update(orgId, 'account-1', { isActive: false }, actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(tx.finAccount.update).not.toHaveBeenCalled();
  });

  it('detects an indirect hierarchy cycle before updating', async () => {
    tx.finAccount.findFirst
      .mockResolvedValueOnce({ id: 'account-1', type: 'ASSET', isSystem: false })
      .mockResolvedValueOnce({ id: 'account-3', type: 'ASSET', parentId: 'account-2' })
      .mockResolvedValueOnce({ parentId: 'account-1' });

    await expect(
      service.update(orgId, 'account-1', { parentId: 'account-3' }, actorId)
    ).rejects.toThrow('Account hierarchy cannot contain a cycle');
    expect(tx.finAccount.findFirst).toHaveBeenNthCalledWith(2, { where: { id: 'account-3', orgId } });
    expect(tx.finAccount.findFirst).toHaveBeenNthCalledWith(3, {
      where: { id: 'account-2', orgId },
      select: { parentId: true },
    });
    expect(tx.finAccount.update).not.toHaveBeenCalled();
  });

  it('changes a parent in a serializable transaction, so concurrent changes cannot form a cycle', async () => {
    // A under B here while someone else puts B under A: at READ COMMITTED both ancestor walks
    // pass; serializable isolation lets only one of them commit.
    tx.finAccount.findFirst
      .mockResolvedValueOnce({ id: 'account-a', type: 'ASSET', isSystem: false })
      .mockResolvedValueOnce({ id: 'account-b', type: 'ASSET', parentId: null });
    tx.finAccount.update.mockResolvedValue({ id: 'account-a', parentId: 'account-b' });

    await service.update(orgId, 'account-a', { parentId: 'account-b' }, actorId);

    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
    expect(tx.finAccount.update).toHaveBeenCalledWith({ where: { id: 'account-a' }, data: { parentId: 'account-b' } });
  });

  it('clears the parent and description set to null and leaves fields left out unchanged', async () => {
    tx.finAccount.findFirst.mockResolvedValue({ id: 'account-1', type: 'ASSET', isSystem: false, parentId: 'parent-1' });
    tx.finAccount.update.mockResolvedValue({ id: 'account-1', parentId: null, description: null });

    await service.update(orgId, 'account-1', { parentId: null, description: null }, actorId);

    // No parent to look up or walk.
    expect(tx.finAccount.findFirst).toHaveBeenCalledTimes(1);
    expect(tx.finAccount.update).toHaveBeenCalledWith({
      where: { id: 'account-1' },
      data: { parentId: null, description: null },
    });
  });

  it('updates a tenant-owned account and records an audit event', async () => {
    tx.finAccount.findFirst.mockResolvedValue({ id: 'account-1', type: 'ASSET', isSystem: false });
    tx.finAccount.update.mockResolvedValue({ id: 'account-1', name: 'Operating Cash' });

    await service.update(orgId, 'account-1', { name: 'Operating Cash' }, actorId);

    expect(tx.finAccount.update).toHaveBeenCalledWith({
      where: { id: 'account-1' },
      data: { name: 'Operating Cash' },
    });
    expect(writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'UPDATE', entityId: 'account-1', userId: actorId })
    );
  });
});
