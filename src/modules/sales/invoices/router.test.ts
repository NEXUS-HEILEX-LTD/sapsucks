import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockCreate,
  mockGetById,
  mockGetByNumber,
  mockList,
  mockUpdateStatus,
  mockRecordPayment,
  mockUpdate,
} = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockGetById: vi.fn(),
  mockGetByNumber: vi.fn(),
  mockList: vi.fn(),
  mockUpdateStatus: vi.fn(),
  mockRecordPayment: vi.fn(),
  mockUpdate: vi.fn(),
}));

vi.mock('./service', () => ({
  InvoiceService: class {
    create = mockCreate;
    getById = mockGetById;
    getByNumber = mockGetByNumber;
    list = mockList;
    updateStatus = mockUpdateStatus;
    recordPayment = mockRecordPayment;
    update = mockUpdate;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('invoices router', () => {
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
        caller.sales.invoices.create({
          customerId: 'cust-1',
          orderId: 'order-1',
          dueDate: new Date('2024-12-31'),
          lines: [{ productId: 'prod-1', quantity: 1, unitPrice: 10 }],
        })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('creates an invoice', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const dueDate = new Date('2024-12-31');

      mockCreate.mockResolvedValue({
        id: 'inv-789',
        orgId: 'org-456',
        customerId: 'cust-1',
        invoiceNumber: 'INV-000001',
        status: 'DRAFT',
        total: 10,
        dueDate,
      });

      const result = await caller.sales.invoices.create({
        customerId: 'cust-1',
        orderId: 'order-1',
        dueDate,
        lines: [{ productId: 'prod-1', quantity: 1, unitPrice: 10 }],
      });

      expect(result.id).toBe('inv-789');
      expect(mockCreate).toHaveBeenCalledWith(
        'org-456',
        {
          customerId: 'cust-1',
          orderId: 'order-1',
          dueDate,
          lines: [{ productId: 'prod-1', quantity: 1, unitPrice: 10 }],
        },
        'user-123'
      );
    });

    it('validates at least one line is required', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.sales.invoices.create({
          customerId: 'cust-1',
          orderId: 'order-1',
          dueDate: new Date('2024-12-31'),
          lines: [],
        })
      ).rejects.toThrow();
    });
  });

  describe('getById', () => {
    it('returns invoice by id', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockGetById.mockResolvedValue({
        id: 'inv-123',
        invoiceNumber: 'INV-000001',
      });

      const result = await caller.sales.invoices.getById({ id: 'inv-123' });

      expect(result?.id).toBe('inv-123');
      expect(mockGetById).toHaveBeenCalledWith('org-456', 'inv-123');
    });
  });

  describe('getByNumber', () => {
    it('returns invoice by invoice number', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockGetByNumber.mockResolvedValue({
        id: 'inv-123',
        invoiceNumber: 'INV-000001',
      });

      const result = await caller.sales.invoices.getByNumber({
        invoiceNumber: 'INV-000001',
      });

      expect(result?.invoiceNumber).toBe('INV-000001');
    });
  });

  describe('list', () => {
    it('returns paginated list', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockList.mockResolvedValue({
        data: [{ id: 'inv-1' }, { id: 'inv-2' }],
        total: 2,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      });

      const result = await caller.sales.invoices.list({});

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

      await caller.sales.invoices.list({
        page: 2,
        pageSize: 10,
        status: 'SENT',
        customerId: 'cust-1',
      });

      expect(mockList).toHaveBeenCalledWith('org-456', {
        page: 2,
        pageSize: 10,
        status: 'SENT',
        customerId: 'cust-1',
      });
    });
  });

  describe('updateStatus', () => {
    it('updates invoice status', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockUpdateStatus.mockResolvedValue({
        id: 'inv-123',
        status: 'SENT',
      });

      const result = await caller.sales.invoices.updateStatus({
        id: 'inv-123',
        status: 'SENT',
      });

      expect(result.status).toBe('SENT');
      expect(mockUpdateStatus).toHaveBeenCalledWith('org-456', 'inv-123', 'SENT', 'user-123');
    });

    it('validates status is valid enum value', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.sales.invoices.updateStatus({
          id: 'inv-123',
          status: 'INVALID' as never,
        })
      ).rejects.toThrow();
    });
  });

  describe('recordPayment', () => {
    it('records payment on invoice', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockRecordPayment.mockResolvedValue({
        id: 'inv-123',
        paidAmount: 50,
        status: 'PARTIAL',
      });

      const result = await caller.sales.invoices.recordPayment({
        id: 'inv-123',
        amount: 50,
      });

      expect(result.paidAmount).toBe(50);
      expect(mockRecordPayment).toHaveBeenCalledWith('org-456', 'inv-123', 50, 'user-123');
    });

    it('validates amount is positive', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.sales.invoices.recordPayment({
          id: 'inv-123',
          amount: -10,
        })
      ).rejects.toThrow();
    });
  });

  describe('update', () => {
    it('updates invoice metadata', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const dueDate = new Date('2024-12-31');

      mockUpdate.mockResolvedValue({
        id: 'inv-123',
        dueDate,
        notes: 'Updated',
      });

      const result = await caller.sales.invoices.update({
        id: 'inv-123',
        dueDate,
        notes: 'Updated',
      });

      expect(result.notes).toBe('Updated');
      expect(mockUpdate).toHaveBeenCalledWith(
        'org-456',
        'inv-123',
        { dueDate, notes: 'Updated' },
        'user-123'
      );
    });
  });
});
