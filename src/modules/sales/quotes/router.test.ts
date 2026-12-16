import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockCreate,
  mockGetById,
  mockGetByNumber,
  mockList,
  mockUpdateStatus,
  mockUpdateLines,
  mockUpdate,
} = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockGetById: vi.fn(),
  mockGetByNumber: vi.fn(),
  mockList: vi.fn(),
  mockUpdateStatus: vi.fn(),
  mockUpdateLines: vi.fn(),
  mockUpdate: vi.fn(),
}));

vi.mock('./service', () => ({
  QuoteService: class {
    create = mockCreate;
    getById = mockGetById;
    getByNumber = mockGetByNumber;
    list = mockList;
    updateStatus = mockUpdateStatus;
    updateLines = mockUpdateLines;
    update = mockUpdate;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('quotes router', () => {
  const createCaller = createCallerFactory(appRouter);
  const authenticatedUser = {
    id: 'user-123',
    email: 'test@example.com',
    orgId: 'org-456',
    role: 'ADMIN',
    permissions: ['sales.*'],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.sales.quotes.create({
          customerId: 'cust-1',
          lines: [{ productId: 'prod-1', quantity: 1, unitPrice: 10 }],
        })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('creates a quote', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockCreate.mockResolvedValue({
        id: 'quote-789',
        orgId: 'org-456',
        customerId: 'cust-1',
        quoteNumber: 'QT-000001',
        status: 'DRAFT',
        total: 10,
      });

      const result = await caller.sales.quotes.create({
        customerId: 'cust-1',
        lines: [{ productId: 'prod-1', quantity: 1, unitPrice: 10 }],
      });

      expect(result.id).toBe('quote-789');
      expect(mockCreate).toHaveBeenCalledWith(
        'org-456',
        {
          customerId: 'cust-1',
          lines: [{ productId: 'prod-1', quantity: 1, unitPrice: 10 }],
        },
        'user-123'
      );
    });

    it('validates at least one line is required', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.sales.quotes.create({
          customerId: 'cust-1',
          lines: [],
        })
      ).rejects.toThrow();
    });
  });

  describe('getById', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.sales.quotes.getById({ id: 'quote-123' })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('returns quote by id', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockGetById.mockResolvedValue({
        id: 'quote-123',
        quoteNumber: 'QT-000001',
      });

      const result = await caller.sales.quotes.getById({ id: 'quote-123' });

      expect(result?.id).toBe('quote-123');
      expect(mockGetById).toHaveBeenCalledWith('org-456', 'quote-123');
    });
  });

  describe('getByNumber', () => {
    it('returns quote by quote number', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockGetByNumber.mockResolvedValue({
        id: 'quote-123',
        quoteNumber: 'QT-000001',
      });

      const result = await caller.sales.quotes.getByNumber({
        quoteNumber: 'QT-000001',
      });

      expect(result?.quoteNumber).toBe('QT-000001');
      expect(mockGetByNumber).toHaveBeenCalledWith('org-456', 'QT-000001');
    });
  });

  describe('list', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(caller.sales.quotes.list({})).rejects.toThrow('UNAUTHORIZED');
    });

    it('returns paginated list', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockList.mockResolvedValue({
        data: [{ id: 'quote-1' }, { id: 'quote-2' }],
        total: 2,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      });

      const result = await caller.sales.quotes.list({});

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it('passes filter options', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockList.mockResolvedValue({
        data: [],
        total: 0,
        page: 1,
        pageSize: 10,
        totalPages: 0,
      });

      await caller.sales.quotes.list({
        page: 2,
        pageSize: 10,
        status: 'DRAFT',
        customerId: 'cust-1',
      });

      expect(mockList).toHaveBeenCalledWith('org-456', {
        page: 2,
        pageSize: 10,
        status: 'DRAFT',
        customerId: 'cust-1',
      });
    });
  });

  describe('updateStatus', () => {
    it('updates quote status', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockUpdateStatus.mockResolvedValue({
        id: 'quote-123',
        status: 'SENT',
      });

      const result = await caller.sales.quotes.updateStatus({
        id: 'quote-123',
        status: 'SENT',
      });

      expect(result.status).toBe('SENT');
      expect(mockUpdateStatus).toHaveBeenCalledWith('org-456', 'quote-123', 'SENT', 'user-123');
    });

    it('validates status is valid enum value', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.sales.quotes.updateStatus({
          id: 'quote-123',
          status: 'INVALID' as never,
        })
      ).rejects.toThrow();
    });

    it('does not accept CONVERTED: only converting the quote into an order sets it', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.sales.quotes.updateStatus({ id: 'quote-123', status: 'CONVERTED' as never })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(mockUpdateStatus).not.toHaveBeenCalled();

      // Converted quotes can still be listed.
      mockList.mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 20, totalPages: 0 });
      await caller.sales.quotes.list({ status: 'CONVERTED' });
      expect(mockList).toHaveBeenCalledWith('org-456', expect.objectContaining({ status: 'CONVERTED' }));
    });
  });

  describe('updateLines', () => {
    it('replaces quote lines', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockUpdateLines.mockResolvedValue({
        id: 'quote-123',
        total: 95,
      });

      const result = await caller.sales.quotes.updateLines({
        id: 'quote-123',
        lines: [
          { productId: 'prod-1', quantity: 3, unitPrice: 15 },
          { productId: 'prod-2', quantity: 1, unitPrice: 50 },
        ],
      });

      expect(result.total).toBe(95);
      expect(mockUpdateLines).toHaveBeenCalledWith(
        'org-456',
        'quote-123',
        [
          { productId: 'prod-1', quantity: 3, unitPrice: 15 },
          { productId: 'prod-2', quantity: 1, unitPrice: 50 },
        ],
        'user-123'
      );
    });
  });

  describe('update', () => {
    it('updates quote metadata', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const validUntil = new Date('2024-12-31');

      mockUpdate.mockResolvedValue({
        id: 'quote-123',
        validUntil,
        notes: 'Updated',
      });

      const result = await caller.sales.quotes.update({
        id: 'quote-123',
        validUntil,
        notes: 'Updated',
      });

      expect(result.notes).toBe('Updated');
      expect(mockUpdate).toHaveBeenCalledWith(
        'org-456',
        'quote-123',
        { validUntil, notes: 'Updated' },
        'user-123'
      );
    });
  });
});
