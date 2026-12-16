import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockCreatePriceList,
  mockGetPriceListById,
  mockListPriceLists,
  mockGetDefaultPriceList,
  mockUpdatePriceList,
  mockDeletePriceList,
  mockSetPrice,
  mockGetPrice,
  mockGetPricesForProduct,
  mockRemovePrice,
  mockBulkSetPrices,
  mockResolvePrice,
} = vi.hoisted(() => ({
  mockCreatePriceList: vi.fn(),
  mockGetPriceListById: vi.fn(),
  mockListPriceLists: vi.fn(),
  mockGetDefaultPriceList: vi.fn(),
  mockUpdatePriceList: vi.fn(),
  mockDeletePriceList: vi.fn(),
  mockSetPrice: vi.fn(),
  mockGetPrice: vi.fn(),
  mockGetPricesForProduct: vi.fn(),
  mockRemovePrice: vi.fn(),
  mockBulkSetPrices: vi.fn(),
  mockResolvePrice: vi.fn(),
}));

vi.mock('./service', () => ({
  PricingService: class {
    createPriceList = mockCreatePriceList;
    getPriceListById = mockGetPriceListById;
    listPriceLists = mockListPriceLists;
    getDefaultPriceList = mockGetDefaultPriceList;
    updatePriceList = mockUpdatePriceList;
    deletePriceList = mockDeletePriceList;
    setPrice = mockSetPrice;
    getPrice = mockGetPrice;
    getPricesForProduct = mockGetPricesForProduct;
    removePrice = mockRemovePrice;
    bulkSetPrices = mockBulkSetPrices;
    resolvePrice = mockResolvePrice;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('pricing router', () => {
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

  describe('priceLists', () => {
    describe('create', () => {
      it('requires authentication', async () => {
        const caller = createCaller({ user: null });

        await expect(
          caller.sales.pricing.priceLists.create({ name: 'Standard' })
        ).rejects.toThrow('UNAUTHORIZED');
      });

      it('creates a price list', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockCreatePriceList.mockResolvedValue({
          id: 'pl-789',
          orgId: 'org-456',
          name: 'Standard',
          isDefault: false,
        });

        const result = await caller.sales.pricing.priceLists.create({
          name: 'Standard',
        });

        expect(result.id).toBe('pl-789');
        expect(mockCreatePriceList).toHaveBeenCalledWith(
          'org-456',
          { name: 'Standard' },
          'user-123'
        );
      });
    });

    describe('getById', () => {
      it('returns price list by id', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockGetPriceListById.mockResolvedValue({
          id: 'pl-123',
          name: 'Standard',
          prices: [],
        });

        const result = await caller.sales.pricing.priceLists.getById({
          id: 'pl-123',
        });

        expect(result?.id).toBe('pl-123');
        expect(mockGetPriceListById).toHaveBeenCalledWith('org-456', 'pl-123');
      });
    });

    describe('list', () => {
      it('returns all price lists', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockListPriceLists.mockResolvedValue({
          data: [
            { id: 'pl-1', name: 'Standard' },
            { id: 'pl-2', name: 'Premium' },
          ],
          total: 2,
          page: 1,
          pageSize: 20,
          totalPages: 1,
        });

        const result = await caller.sales.pricing.priceLists.list({});

        expect(result.data).toHaveLength(2);
        expect(mockListPriceLists).toHaveBeenCalledWith('org-456', { page: 1, pageSize: 20 });
      });

      it('filters by isActive', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockListPriceLists.mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 20, totalPages: 0 });

        await caller.sales.pricing.priceLists.list({ isActive: true, search: 'retail' });

        expect(mockListPriceLists).toHaveBeenCalledWith('org-456', {
          isActive: true,
          search: 'retail',
          page: 1,
          pageSize: 20,
        });
      });
    });

    describe('getDefault', () => {
      it('returns default price list', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockGetDefaultPriceList.mockResolvedValue({
          id: 'pl-1',
          name: 'Standard',
          isDefault: true,
        });

        const result = await caller.sales.pricing.priceLists.getDefault();

        expect(result?.isDefault).toBe(true);
        expect(mockGetDefaultPriceList).toHaveBeenCalledWith('org-456');
      });
    });

    describe('update', () => {
      it('updates price list', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockUpdatePriceList.mockResolvedValue({
          id: 'pl-123',
          name: 'Updated',
        });

        const result = await caller.sales.pricing.priceLists.update({
          id: 'pl-123',
          name: 'Updated',
        });

        expect(result.name).toBe('Updated');
        expect(mockUpdatePriceList).toHaveBeenCalledWith(
          'org-456',
          'pl-123',
          { name: 'Updated' },
          'user-123'
        );
      });

      it('accepts null validity dates so they can be cleared', async () => {
        const caller = createCaller({ user: authenticatedUser });
        mockUpdatePriceList.mockResolvedValue({ id: 'pl-123' });

        await caller.sales.pricing.priceLists.update({ id: 'pl-123', validFrom: null, validTo: null });

        expect(mockUpdatePriceList).toHaveBeenCalledWith(
          'org-456',
          'pl-123',
          { validFrom: null, validTo: null },
          'user-123'
        );
      });
    });

    describe('delete', () => {
      it('deletes price list', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockDeletePriceList.mockResolvedValue({});

        const result = await caller.sales.pricing.priceLists.delete({
          id: 'pl-123',
        });

        expect(result.success).toBe(true);
        expect(mockDeletePriceList).toHaveBeenCalledWith('org-456', 'pl-123', 'user-123');
      });
    });
  });

  describe('prices', () => {
    describe('set', () => {
      it('sets price for product', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockSetPrice.mockResolvedValue({
          id: 'price-1',
          priceListId: 'pl-1',
          productId: 'prod-1',
          unitPrice: 29.99,
          minQuantity: 1,
        });

        const result = await caller.sales.pricing.prices.set({
          priceListId: 'pl-1',
          productId: 'prod-1',
          unitPrice: 29.99,
          minQuantity: 1,
        });

        expect(result.unitPrice).toBe(29.99);
        expect(mockSetPrice).toHaveBeenCalledWith(
          'org-456',
          'pl-1',
          'prod-1',
          { unitPrice: 29.99, minQuantity: 1 },
          'user-123'
        );
      });
    });

    describe('get', () => {
      it('gets price for product at quantity', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockGetPrice.mockResolvedValue({
          id: 'price-1',
          unitPrice: 25.0,
          minQuantity: 10,
        });

        const result = await caller.sales.pricing.prices.get({
          priceListId: 'pl-1',
          productId: 'prod-1',
          quantity: 15,
        });

        expect(result?.unitPrice).toBe(25.0);
        expect(mockGetPrice).toHaveBeenCalledWith('org-456', 'pl-1', 'prod-1', 15);
      });
    });

    describe('forProduct', () => {
      it('returns all prices for a product', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockGetPricesForProduct.mockResolvedValue([
          { id: 'price-1', priceListId: 'pl-1', unitPrice: 30 },
          { id: 'price-2', priceListId: 'pl-2', unitPrice: 28 },
        ]);

        const result = await caller.sales.pricing.prices.forProduct({
          productId: 'prod-1',
        });

        expect(result).toHaveLength(2);
        expect(mockGetPricesForProduct).toHaveBeenCalledWith('org-456', 'prod-1');
      });
    });

    describe('remove', () => {
      it('removes price', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockRemovePrice.mockResolvedValue({});

        const result = await caller.sales.pricing.prices.remove({
          id: 'price-1',
        });

        expect(result.success).toBe(true);
        expect(mockRemovePrice).toHaveBeenCalledWith('org-456', 'price-1', 'user-123');
      });
    });

    describe('bulkSet', () => {
      it('sets multiple prices at once', async () => {
        const caller = createCaller({ user: authenticatedUser });

        mockBulkSetPrices.mockResolvedValue([{}, {}]);

        const result = await caller.sales.pricing.prices.bulkSet({
          priceListId: 'pl-1',
          prices: [
            { productId: 'prod-1', unitPrice: 10, minQuantity: 1 },
            { productId: 'prod-2', unitPrice: 20, minQuantity: 1 },
          ],
        });

        expect(result.success).toBe(true);
        expect(result.count).toBe(2);
        expect(mockBulkSetPrices).toHaveBeenCalledWith(
          'org-456',
          'pl-1',
          [
            { productId: 'prod-1', unitPrice: 10, minQuantity: 1 },
            { productId: 'prod-2', unitPrice: 20, minQuantity: 1 },
          ],
          'user-123'
        );
      });
    });
  });

  describe('list price resolution access', () => {
    const asRole = (role: string, permissions: string[]) => createCaller({
      user: { id: 'user-1', email: 'user@example.com', orgId: 'org-456', role, permissions },
    });

    it('lets sales reps price lines and pick customer price lists without pricing access', async () => {
      mockResolvePrice.mockResolvedValue(null);
      mockListPriceLists.mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 20, totalPages: 0 });
      const salesRep = asRole('SALES_REP', ['sales.customers.*', 'sales.orders.*', 'sales.quotes.*']);

      await salesRep.sales.pricing.prices.resolve({ customerId: 'c-1', productId: 'p-1', quantity: 2 });
      await salesRep.sales.pricing.priceLists.list({});

      expect(mockResolvePrice).toHaveBeenCalledWith('org-456', { customerId: 'c-1', productId: 'p-1', quantity: 2 });
      await expect(salesRep.sales.pricing.prices.forProduct({ productId: 'p-1' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });

    it('keeps list prices from roles that cannot sell', async () => {
      const warehouse = asRole('WAREHOUSE', ['inventory.*']);

      await expect(warehouse.sales.pricing.prices.resolve({ productId: 'p-1' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(warehouse.sales.pricing.priceLists.list({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });
  });
});
