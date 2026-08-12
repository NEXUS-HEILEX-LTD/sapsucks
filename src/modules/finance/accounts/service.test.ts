import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AccountService } from './service';

vi.mock('@/shared/db/client', () => ({
  db: {
    finAccount: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
  },
}));

import { db } from '@/shared/db/client';

describe('AccountService', () => {
  let service: AccountService;
  const orgId = 'org-123';

  beforeEach(() => {
    service = new AccountService();
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('creates an account with required fields', async () => {
      const input = {
        code: '1000',
        name: 'Cash',
        type: 'ASSET' as const,
      };

      const mockAccount = {
        id: 'acc-1',
        orgId,
        ...input,
        parentId: null,
        description: null,
        isActive: true,
        createdAt: new Date(),
      };

      vi.mocked(db.finAccount.create).mockResolvedValue(mockAccount);

      const result = await service.create(orgId, input);

      expect(result).toEqual(mockAccount);
      expect(db.finAccount.create).toHaveBeenCalledWith({
        data: {
          orgId,
          code: '1000',
          name: 'Cash',
          type: 'ASSET',
          parentId: undefined,
          description: undefined,
        },
      });
    });

    it('creates a sub-account with parent', async () => {
      const input = {
        code: '1010',
        name: 'Petty Cash',
        type: 'ASSET' as const,
        parentId: 'acc-1',
      };

      const mockAccount = {
        id: 'acc-2',
        orgId,
        ...input,
        isActive: true,
      };

      vi.mocked(db.finAccount.create).mockResolvedValue(mockAccount as any);

      const result = await service.create(orgId, input);

      expect(result.parentId).toBe('acc-1');
    });

    it('creates account with description', async () => {
      const input = {
        code: '2000',
        name: 'Accounts Payable',
        type: 'LIABILITY' as const,
        description: 'Short-term liabilities to suppliers',
      };

      const mockAccount = {
        id: 'acc-3',
        orgId,
        ...input,
        parentId: null,
        isActive: true,
      };

      vi.mocked(db.finAccount.create).mockResolvedValue(mockAccount as any);

      const result = await service.create(orgId, input);

      expect(result.description).toBe('Short-term liabilities to suppliers');
    });
  });

  describe('getById', () => {
    it('returns account by id', async () => {
      const mockAccount = {
        id: 'acc-1',
        code: '1000',
        name: 'Cash',
      };

      vi.mocked(db.finAccount.findUnique).mockResolvedValue(mockAccount as any);

      const result = await service.getById(orgId, 'acc-1');

      expect(result).toEqual(mockAccount);
      expect(db.finAccount.findUnique).toHaveBeenCalledWith({
        where: { id: 'acc-1', orgId },
        include: { parent: true, children: true },
      });
    });
  });

  describe('getByCode', () => {
    it('returns account by code', async () => {
      const mockAccount = {
        id: 'acc-1',
        code: '1000',
      };

      vi.mocked(db.finAccount.findUnique).mockResolvedValue(mockAccount as any);

      const result = await service.getByCode(orgId, '1000');

      expect(result?.code).toBe('1000');
      expect(db.finAccount.findUnique).toHaveBeenCalledWith({
        where: { orgId_code: { orgId, code: '1000' } },
        include: { parent: true, children: true },
      });
    });
  });

  describe('list', () => {
    it('returns all accounts', async () => {
      const mockAccounts = [
        { id: 'acc-1', code: '1000', name: 'Cash' },
        { id: 'acc-2', code: '2000', name: 'Accounts Payable' },
      ];

      vi.mocked(db.finAccount.findMany).mockResolvedValue(mockAccounts as any);

      const result = await service.list(orgId);

      expect(result).toHaveLength(2);
      expect(db.finAccount.findMany).toHaveBeenCalledWith({
        where: { orgId },
        orderBy: { code: 'asc' },
        include: { parent: true },
      });
    });

    it('filters by type', async () => {
      vi.mocked(db.finAccount.findMany).mockResolvedValue([]);

      await service.list(orgId, { type: 'ASSET' });

      expect(db.finAccount.findMany).toHaveBeenCalledWith({
        where: { orgId, type: 'ASSET' },
        orderBy: { code: 'asc' },
        include: { parent: true },
      });
    });

    it('filters by active status', async () => {
      vi.mocked(db.finAccount.findMany).mockResolvedValue([]);

      await service.list(orgId, { isActive: true });

      expect(db.finAccount.findMany).toHaveBeenCalledWith({
        where: { orgId, isActive: true },
        orderBy: { code: 'asc' },
        include: { parent: true },
      });
    });

    it('returns top-level accounts only', async () => {
      vi.mocked(db.finAccount.findMany).mockResolvedValue([]);

      await service.list(orgId, { topLevelOnly: true });

      expect(db.finAccount.findMany).toHaveBeenCalledWith({
        where: { orgId, parentId: null },
        orderBy: { code: 'asc' },
        include: { parent: true },
      });
    });
  });

  describe('getTree', () => {
    it('returns hierarchical account structure', async () => {
      const mockAccounts = [
        { id: 'acc-1', code: '1000', name: 'Assets', parentId: null },
        { id: 'acc-2', code: '1010', name: 'Cash', parentId: 'acc-1' },
        { id: 'acc-3', code: '1020', name: 'Receivables', parentId: 'acc-1' },
      ];

      vi.mocked(db.finAccount.findMany).mockResolvedValue(mockAccounts as any);

      const result = await service.getTree(orgId);

      expect(result).toHaveLength(1); // Only root accounts
      expect(result[0].children).toHaveLength(2);
    });
  });

  describe('update', () => {
    it('updates account fields', async () => {
      const mockUpdated = {
        id: 'acc-1',
        name: 'Updated Name',
        description: 'New description',
      };

      vi.mocked(db.finAccount.update).mockResolvedValue(mockUpdated as any);

      const result = await service.update(orgId, 'acc-1', {
        name: 'Updated Name',
        description: 'New description',
      });

      expect(result.name).toBe('Updated Name');
      expect(db.finAccount.update).toHaveBeenCalledWith({
        where: { id: 'acc-1', orgId },
        data: { name: 'Updated Name', description: 'New description' },
      });
    });

    it('deactivates account', async () => {
      const mockUpdated = {
        id: 'acc-1',
        isActive: false,
      };

      vi.mocked(db.finAccount.update).mockResolvedValue(mockUpdated as any);

      const result = await service.update(orgId, 'acc-1', { isActive: false });

      expect(result.isActive).toBe(false);
    });
  });
});
