import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QuoteService } from './service';

vi.mock('@/shared/db/client', () => ({
  db: {
    salesQuote: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
    },
    salesQuoteLine: {
      createMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn((fn) => fn({ salesQuote: { update: vi.fn() } })),
  },
}));

import { db } from '@/shared/db/client';

describe('QuoteService', () => {
  let service: QuoteService;
  const orgId = 'org-123';

  beforeEach(() => {
    service = new QuoteService();
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('creates a quote with required fields', async () => {
      const input = {
        customerId: 'cust-1',
        lines: [
          { productId: 'prod-1', quantity: 2, unitPrice: 10 },
        ],
      };

      const mockQuote = {
        id: 'quote-1',
        orgId,
        customerId: 'cust-1',
        quoteNumber: 'QT-000001',
        status: 'DRAFT',
        subtotal: 20,
        taxAmount: 0,
        total: 20,
        currency: 'USD',
        validUntil: null,
        notes: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        lines: [
          { id: 'line-1', productId: 'prod-1', quantity: 2, unitPrice: 10, discount: 0, total: 20 },
        ],
      };

      vi.mocked(db.salesQuote.create).mockResolvedValue(mockQuote);

      const result = await service.create(orgId, input);

      expect(result).toEqual(mockQuote);
      expect(db.salesQuote.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orgId,
          customerId: 'cust-1',
          quoteNumber: expect.stringMatching(/^QT-/),
          subtotal: 20,
          total: 20,
        }),
        include: { lines: { include: { product: true } }, customer: true },
      });
    });

    it('calculates totals with discount', async () => {
      const input = {
        customerId: 'cust-1',
        lines: [
          { productId: 'prod-1', quantity: 2, unitPrice: 100, discount: 10 },
        ],
      };

      const mockQuote = {
        id: 'quote-1',
        subtotal: 180, // 200 - 10%
        total: 180,
      };

      vi.mocked(db.salesQuote.create).mockResolvedValue(mockQuote as any);

      const result = await service.create(orgId, input);

      expect(db.salesQuote.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          subtotal: 180,
          total: 180,
        }),
        include: expect.any(Object),
      });
    });

    it('accepts optional fields', async () => {
      const validUntil = new Date('2024-12-31');
      const input = {
        customerId: 'cust-1',
        currency: 'EUR',
        validUntil,
        notes: 'Special terms apply',
        lines: [
          { productId: 'prod-1', quantity: 1, unitPrice: 50 },
        ],
      };

      const mockQuote = {
        id: 'quote-1',
        currency: 'EUR',
        validUntil,
        notes: 'Special terms apply',
      };

      vi.mocked(db.salesQuote.create).mockResolvedValue(mockQuote as any);

      const result = await service.create(orgId, input);

      expect(db.salesQuote.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          currency: 'EUR',
          validUntil,
          notes: 'Special terms apply',
        }),
        include: expect.any(Object),
      });
    });
  });

  describe('getById', () => {
    it('returns quote with lines and customer', async () => {
      const mockQuote = {
        id: 'quote-1',
        orgId,
        quoteNumber: 'QT-000001',
        customer: { id: 'cust-1', name: 'Acme Corp' },
        lines: [
          { id: 'line-1', product: { id: 'prod-1', name: 'Widget' } },
        ],
      };

      vi.mocked(db.salesQuote.findUnique).mockResolvedValue(mockQuote as any);

      const result = await service.getById(orgId, 'quote-1');

      expect(result).toEqual(mockQuote);
      expect(db.salesQuote.findUnique).toHaveBeenCalledWith({
        where: { id: 'quote-1', orgId },
        include: { lines: { include: { product: true } }, customer: true },
      });
    });
  });

  describe('getByNumber', () => {
    it('returns quote by quote number', async () => {
      const mockQuote = {
        id: 'quote-1',
        quoteNumber: 'QT-000001',
      };

      vi.mocked(db.salesQuote.findUnique).mockResolvedValue(mockQuote as any);

      const result = await service.getByNumber(orgId, 'QT-000001');

      expect(result?.quoteNumber).toBe('QT-000001');
      expect(db.salesQuote.findUnique).toHaveBeenCalledWith({
        where: { orgId_quoteNumber: { orgId, quoteNumber: 'QT-000001' } },
        include: { lines: { include: { product: true } }, customer: true },
      });
    });
  });

  describe('list', () => {
    it('returns paginated quotes', async () => {
      const mockQuotes = [
        { id: 'quote-1', quoteNumber: 'QT-000001' },
        { id: 'quote-2', quoteNumber: 'QT-000002' },
      ];

      vi.mocked(db.salesQuote.findMany).mockResolvedValue(mockQuotes as any);
      vi.mocked(db.salesQuote.count).mockResolvedValue(2);

      const result = await service.list(orgId, { page: 1, pageSize: 20 });

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
      expect(result.page).toBe(1);
    });

    it('filters by status', async () => {
      vi.mocked(db.salesQuote.findMany).mockResolvedValue([]);
      vi.mocked(db.salesQuote.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, status: 'DRAFT' });

      expect(db.salesQuote.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'DRAFT',
          }),
        })
      );
    });

    it('filters by customerId', async () => {
      vi.mocked(db.salesQuote.findMany).mockResolvedValue([]);
      vi.mocked(db.salesQuote.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, customerId: 'cust-1' });

      expect(db.salesQuote.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            customerId: 'cust-1',
          }),
        })
      );
    });

    it('orders by createdAt desc by default', async () => {
      vi.mocked(db.salesQuote.findMany).mockResolvedValue([]);
      vi.mocked(db.salesQuote.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20 });

      expect(db.salesQuote.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { createdAt: 'desc' },
        })
      );
    });
  });

  describe('updateStatus', () => {
    it('updates quote status', async () => {
      const mockUpdated = {
        id: 'quote-1',
        status: 'SENT',
      };

      vi.mocked(db.salesQuote.update).mockResolvedValue(mockUpdated as any);

      const result = await service.updateStatus(orgId, 'quote-1', 'SENT');

      expect(result.status).toBe('SENT');
      expect(db.salesQuote.update).toHaveBeenCalledWith({
        where: { id: 'quote-1', orgId },
        data: { status: 'SENT' },
        include: { lines: { include: { product: true } }, customer: true },
      });
    });
  });

  describe('updateLines', () => {
    it('replaces all lines with new ones', async () => {
      const newLines = [
        { productId: 'prod-1', quantity: 3, unitPrice: 15 },
        { productId: 'prod-2', quantity: 1, unitPrice: 50 },
      ];

      vi.mocked(db.salesQuoteLine.deleteMany).mockResolvedValue({ count: 1 });
      vi.mocked(db.salesQuoteLine.createMany).mockResolvedValue({ count: 2 });
      vi.mocked(db.salesQuote.update).mockResolvedValue({
        id: 'quote-1',
        subtotal: 95, // (3*15) + (1*50)
        total: 95,
        lines: newLines,
      } as any);

      const result = await service.updateLines(orgId, 'quote-1', newLines);

      expect(db.salesQuoteLine.deleteMany).toHaveBeenCalledWith({
        where: { quoteId: 'quote-1' },
      });
      expect(db.salesQuoteLine.createMany).toHaveBeenCalled();
      expect(db.salesQuote.update).toHaveBeenCalledWith({
        where: { id: 'quote-1', orgId },
        data: expect.objectContaining({
          subtotal: 95,
          total: 95,
        }),
        include: { lines: { include: { product: true } }, customer: true },
      });
    });
  });

  describe('update', () => {
    it('updates quote metadata', async () => {
      const validUntil = new Date('2024-12-31');
      const mockUpdated = {
        id: 'quote-1',
        validUntil,
        notes: 'Updated notes',
      };

      vi.mocked(db.salesQuote.update).mockResolvedValue(mockUpdated as any);

      const result = await service.update(orgId, 'quote-1', {
        validUntil,
        notes: 'Updated notes',
      });

      expect(result.notes).toBe('Updated notes');
      expect(db.salesQuote.update).toHaveBeenCalledWith({
        where: { id: 'quote-1', orgId },
        data: { validUntil, notes: 'Updated notes' },
        include: { lines: { include: { product: true } }, customer: true },
      });
    });
  });
});
