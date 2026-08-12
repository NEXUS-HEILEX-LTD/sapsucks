import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PricingService } from './service';

vi.mock('@/shared/db/client', () => ({
  db: {
    salesPriceList: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    salesPrice: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
      upsert: vi.fn(),
    },
  },
}));

import { db } from '@/shared/db/client';

describe('PricingService', () => {
  let service: PricingService;
  const orgId = 'org-123';

  beforeEach(() => {
    service = new PricingService();
    vi.clearAllMocks();
  });

  describe('Price Lists', () => {
    describe('createPriceList', () => {
      it('creates a price list with required fields', async () => {
        const input = { name: 'Standard Pricing' };

        const mockPriceList = {
          id: 'pl-1',
          orgId,
          name: 'Standard Pricing',
          currency: 'USD',
          isDefault: false,
          isActive: true,
          validFrom: null,
          validTo: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        vi.mocked(db.salesPriceList.create).mockResolvedValue(mockPriceList);

        const result = await service.createPriceList(orgId, input);

        expect(result).toEqual(mockPriceList);
        expect(db.salesPriceList.create).toHaveBeenCalledWith({
          data: {
            orgId,
            name: 'Standard Pricing',
            currency: undefined,
            isDefault: undefined,
            validFrom: undefined,
            validTo: undefined,
          },
        });
      });

      it('creates a price list with all optional fields', async () => {
        const validFrom = new Date('2024-01-01');
        const validTo = new Date('2024-12-31');
        const input = {
          name: 'Holiday Pricing',
          currency: 'EUR',
          isDefault: true,
          validFrom,
          validTo,
        };

        const mockPriceList = {
          id: 'pl-2',
          orgId,
          ...input,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        vi.mocked(db.salesPriceList.create).mockResolvedValue(mockPriceList);

        const result = await service.createPriceList(orgId, input);

        expect(result.currency).toBe('EUR');
        expect(result.isDefault).toBe(true);
      });
    });

    describe('getPriceListById', () => {
      it('returns price list with prices', async () => {
        const mockPriceList = {
          id: 'pl-1',
          orgId,
          name: 'Standard Pricing',
          prices: [
            { id: 'price-1', productId: 'prod-1', unitPrice: 10 },
          ],
        };

        vi.mocked(db.salesPriceList.findUnique).mockResolvedValue(mockPriceList as any);

        const result = await service.getPriceListById(orgId, 'pl-1');

        expect(result).toEqual(mockPriceList);
        expect(db.salesPriceList.findUnique).toHaveBeenCalledWith({
          where: { id: 'pl-1', orgId },
          include: { prices: { include: { product: true } } },
        });
      });
    });

    describe('listPriceLists', () => {
      it('returns all price lists for org', async () => {
        const mockPriceLists = [
          { id: 'pl-1', name: 'Standard' },
          { id: 'pl-2', name: 'Premium' },
        ];

        vi.mocked(db.salesPriceList.findMany).mockResolvedValue(mockPriceLists as any);

        const result = await service.listPriceLists(orgId);

        expect(result).toHaveLength(2);
        expect(db.salesPriceList.findMany).toHaveBeenCalledWith({
          where: { orgId },
          orderBy: { name: 'asc' },
        });
      });

      it('filters by isActive', async () => {
        vi.mocked(db.salesPriceList.findMany).mockResolvedValue([]);

        await service.listPriceLists(orgId, { isActive: true });

        expect(db.salesPriceList.findMany).toHaveBeenCalledWith({
          where: { orgId, isActive: true },
          orderBy: { name: 'asc' },
        });
      });
    });

    describe('getDefaultPriceList', () => {
      it('returns the default price list', async () => {
        const mockPriceList = {
          id: 'pl-1',
          name: 'Standard',
          isDefault: true,
        };

        vi.mocked(db.salesPriceList.findFirst).mockResolvedValue(mockPriceList as any);

        const result = await service.getDefaultPriceList(orgId);

        expect(result?.isDefault).toBe(true);
        expect(db.salesPriceList.findFirst).toHaveBeenCalledWith({
          where: { orgId, isDefault: true, isActive: true },
          include: { prices: { include: { product: true } } },
        });
      });
    });

    describe('updatePriceList', () => {
      it('updates price list fields', async () => {
        const mockUpdated = {
          id: 'pl-1',
          name: 'Updated Pricing',
          isActive: false,
        };

        vi.mocked(db.salesPriceList.update).mockResolvedValue(mockUpdated as any);

        const result = await service.updatePriceList(orgId, 'pl-1', {
          name: 'Updated Pricing',
          isActive: false,
        });

        expect(result.name).toBe('Updated Pricing');
        expect(db.salesPriceList.update).toHaveBeenCalledWith({
          where: { id: 'pl-1', orgId },
          data: { name: 'Updated Pricing', isActive: false },
        });
      });
    });

    describe('deletePriceList', () => {
      it('deletes price list and its prices', async () => {
        vi.mocked(db.salesPriceList.delete).mockResolvedValue({} as any);

        await service.deletePriceList(orgId, 'pl-1');

        expect(db.salesPriceList.delete).toHaveBeenCalledWith({
          where: { id: 'pl-1', orgId },
        });
      });
    });
  });

  describe('Prices', () => {
    describe('setPrice', () => {
      it('creates or updates price for product in price list', async () => {
        const mockPrice = {
          id: 'price-1',
          priceListId: 'pl-1',
          productId: 'prod-1',
          unitPrice: 29.99,
          minQuantity: 1,
        };

        vi.mocked(db.salesPrice.upsert).mockResolvedValue(mockPrice as any);

        const result = await service.setPrice('pl-1', 'prod-1', {
          unitPrice: 29.99,
          minQuantity: 1,
        });

        expect(result).toEqual(mockPrice);
        expect(db.salesPrice.upsert).toHaveBeenCalledWith({
          where: {
            priceListId_productId_minQuantity: {
              priceListId: 'pl-1',
              productId: 'prod-1',
              minQuantity: 1,
            },
          },
          create: {
            priceListId: 'pl-1',
            productId: 'prod-1',
            unitPrice: 29.99,
            minQuantity: 1,
          },
          update: {
            unitPrice: 29.99,
          },
        });
      });
    });

    describe('getPrice', () => {
      it('returns price for product considering quantity tiers', async () => {
        const mockPrice = {
          id: 'price-1',
          priceListId: 'pl-1',
          productId: 'prod-1',
          unitPrice: 25.00,
          minQuantity: 10,
        };

        vi.mocked(db.salesPrice.findFirst).mockResolvedValue(mockPrice as any);

        const result = await service.getPrice('pl-1', 'prod-1', 15);

        expect(result?.unitPrice).toBe(25.00);
        expect(db.salesPrice.findFirst).toHaveBeenCalledWith({
          where: {
            priceListId: 'pl-1',
            productId: 'prod-1',
            minQuantity: { lte: 15 },
          },
          orderBy: { minQuantity: 'desc' },
        });
      });
    });

    describe('getPricesForProduct', () => {
      it('returns all prices for a product across price lists', async () => {
        const mockPrices = [
          { id: 'price-1', priceListId: 'pl-1', unitPrice: 30 },
          { id: 'price-2', priceListId: 'pl-2', unitPrice: 28 },
        ];

        vi.mocked(db.salesPrice.findMany).mockResolvedValue(mockPrices as any);

        const result = await service.getPricesForProduct(orgId, 'prod-1');

        expect(result).toHaveLength(2);
        expect(db.salesPrice.findMany).toHaveBeenCalledWith({
          where: {
            productId: 'prod-1',
            priceList: { orgId },
          },
          include: { priceList: true },
          orderBy: { minQuantity: 'asc' },
        });
      });
    });

    describe('removePrice', () => {
      it('removes price from price list', async () => {
        vi.mocked(db.salesPrice.delete).mockResolvedValue({} as any);

        await service.removePrice('price-1');

        expect(db.salesPrice.delete).toHaveBeenCalledWith({
          where: { id: 'price-1' },
        });
      });
    });

    describe('bulkSetPrices', () => {
      it('sets multiple prices at once', async () => {
        const prices = [
          { productId: 'prod-1', unitPrice: 10, minQuantity: 1 },
          { productId: 'prod-2', unitPrice: 20, minQuantity: 1 },
        ];

        vi.mocked(db.salesPrice.upsert).mockResolvedValue({} as any);

        await service.bulkSetPrices('pl-1', prices);

        expect(db.salesPrice.upsert).toHaveBeenCalledTimes(2);
      });
    });
  });
});
