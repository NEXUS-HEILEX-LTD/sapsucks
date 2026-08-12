import { describe, it, expect, vi, beforeEach } from 'vitest';
import { InvoiceService } from './service';

vi.mock('@/shared/db/client', () => ({
  db: {
    salesInvoice: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
    },
    salesInvoiceLine: {
      createMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

import { db } from '@/shared/db/client';

describe('InvoiceService', () => {
  let service: InvoiceService;
  const orgId = 'org-123';

  beforeEach(() => {
    service = new InvoiceService();
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('creates an invoice with required fields', async () => {
      const dueDate = new Date('2024-12-31');
      const input = {
        customerId: 'cust-1',
        dueDate,
        lines: [
          { productId: 'prod-1', quantity: 2, unitPrice: 10 },
        ],
      };

      const mockInvoice = {
        id: 'inv-1',
        orgId,
        customerId: 'cust-1',
        invoiceNumber: 'INV-000001',
        status: 'DRAFT',
        subtotal: 20,
        taxAmount: 0,
        total: 20,
        paidAmount: 0,
        currency: 'USD',
        dueDate,
        notes: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        lines: [
          { id: 'line-1', productId: 'prod-1', quantity: 2, unitPrice: 10, discount: 0, total: 20 },
        ],
      };

      vi.mocked(db.salesInvoice.create).mockResolvedValue(mockInvoice);

      const result = await service.create(orgId, input);

      expect(result).toEqual(mockInvoice);
      expect(db.salesInvoice.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orgId,
          customerId: 'cust-1',
          invoiceNumber: expect.stringMatching(/^INV-/),
          dueDate,
          subtotal: 20,
          total: 20,
        }),
        include: { lines: { include: { product: true } }, customer: true, order: true },
      });
    });

    it('creates invoice from order', async () => {
      const dueDate = new Date('2024-12-31');
      const input = {
        customerId: 'cust-1',
        orderId: 'order-1',
        dueDate,
        lines: [
          { productId: 'prod-1', quantity: 2, unitPrice: 10 },
        ],
      };

      const mockInvoice = {
        id: 'inv-1',
        orderId: 'order-1',
      };

      vi.mocked(db.salesInvoice.create).mockResolvedValue(mockInvoice as any);

      await service.create(orgId, input);

      expect(db.salesInvoice.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderId: 'order-1',
        }),
        include: expect.any(Object),
      });
    });
  });

  describe('getById', () => {
    it('returns invoice with lines and customer', async () => {
      const mockInvoice = {
        id: 'inv-1',
        orgId,
        invoiceNumber: 'INV-000001',
        customer: { id: 'cust-1', name: 'Acme Corp' },
        lines: [
          { id: 'line-1', product: { id: 'prod-1', name: 'Widget' } },
        ],
      };

      vi.mocked(db.salesInvoice.findUnique).mockResolvedValue(mockInvoice as any);

      const result = await service.getById(orgId, 'inv-1');

      expect(result).toEqual(mockInvoice);
      expect(db.salesInvoice.findUnique).toHaveBeenCalledWith({
        where: { id: 'inv-1', orgId },
        include: { lines: { include: { product: true } }, customer: true, order: true },
      });
    });
  });

  describe('getByNumber', () => {
    it('returns invoice by invoice number', async () => {
      const mockInvoice = {
        id: 'inv-1',
        invoiceNumber: 'INV-000001',
      };

      vi.mocked(db.salesInvoice.findUnique).mockResolvedValue(mockInvoice as any);

      const result = await service.getByNumber(orgId, 'INV-000001');

      expect(result?.invoiceNumber).toBe('INV-000001');
    });
  });

  describe('list', () => {
    it('returns paginated invoices', async () => {
      const mockInvoices = [
        { id: 'inv-1', invoiceNumber: 'INV-000001' },
        { id: 'inv-2', invoiceNumber: 'INV-000002' },
      ];

      vi.mocked(db.salesInvoice.findMany).mockResolvedValue(mockInvoices as any);
      vi.mocked(db.salesInvoice.count).mockResolvedValue(2);

      const result = await service.list(orgId, { page: 1, pageSize: 20 });

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it('filters by status', async () => {
      vi.mocked(db.salesInvoice.findMany).mockResolvedValue([]);
      vi.mocked(db.salesInvoice.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, status: 'SENT' });

      expect(db.salesInvoice.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'SENT',
          }),
        })
      );
    });

    it('filters by customerId', async () => {
      vi.mocked(db.salesInvoice.findMany).mockResolvedValue([]);
      vi.mocked(db.salesInvoice.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, customerId: 'cust-1' });

      expect(db.salesInvoice.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            customerId: 'cust-1',
          }),
        })
      );
    });
  });

  describe('updateStatus', () => {
    it('updates invoice status', async () => {
      const mockUpdated = {
        id: 'inv-1',
        status: 'SENT',
      };

      vi.mocked(db.salesInvoice.update).mockResolvedValue(mockUpdated as any);

      const result = await service.updateStatus(orgId, 'inv-1', 'SENT');

      expect(result.status).toBe('SENT');
    });
  });

  describe('recordPayment', () => {
    it('records payment and updates paid amount', async () => {
      vi.mocked(db.salesInvoice.findUnique).mockResolvedValue({
        id: 'inv-1',
        total: 100,
        paidAmount: 0,
      } as any);

      vi.mocked(db.salesInvoice.update).mockResolvedValue({
        id: 'inv-1',
        paidAmount: 50,
        status: 'PARTIAL',
      } as any);

      const result = await service.recordPayment(orgId, 'inv-1', 50);

      expect(result.paidAmount).toBe(50);
      expect(db.salesInvoice.update).toHaveBeenCalledWith({
        where: { id: 'inv-1', orgId },
        data: { paidAmount: 50, status: 'PARTIAL' },
        include: expect.any(Object),
      });
    });

    it('marks invoice as paid when fully paid', async () => {
      vi.mocked(db.salesInvoice.findUnique).mockResolvedValue({
        id: 'inv-1',
        total: 100,
        paidAmount: 50,
      } as any);

      vi.mocked(db.salesInvoice.update).mockResolvedValue({
        id: 'inv-1',
        paidAmount: 100,
        status: 'PAID',
      } as any);

      const result = await service.recordPayment(orgId, 'inv-1', 50);

      expect(db.salesInvoice.update).toHaveBeenCalledWith({
        where: { id: 'inv-1', orgId },
        data: { paidAmount: 100, status: 'PAID' },
        include: expect.any(Object),
      });
    });
  });

  describe('update', () => {
    it('updates invoice metadata', async () => {
      const dueDate = new Date('2024-12-31');
      const mockUpdated = {
        id: 'inv-1',
        dueDate,
        notes: 'Updated notes',
      };

      vi.mocked(db.salesInvoice.update).mockResolvedValue(mockUpdated as any);

      const result = await service.update(orgId, 'inv-1', {
        dueDate,
        notes: 'Updated notes',
      });

      expect(result.notes).toBe('Updated notes');
    });
  });
});
