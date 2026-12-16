import { beforeEach, describe, expect, it, vi } from 'vitest';

const helpers = vi.hoisted(() => ({ assertBaseCurrency: vi.fn(), assertProducts: vi.fn(), writeAudit: vi.fn() }));
const { tx } = vi.hoisted(() => ({
  tx: {
    salesPriceList: {
      create: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    salesPrice: { findFirst: vi.fn(), upsert: vi.fn(), delete: vi.fn() },
    organization: { findUnique: vi.fn(async () => ({ settings: {} })), update: vi.fn() },
  },
}));

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    salesPriceList: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    salesPrice: { findFirst: vi.fn(), findMany: vi.fn() },
    organization: { findUnique: vi.fn(async () => ({ settings: {} })) },
  },
}));

vi.mock('@/shared/db/erp', () => helpers);

import { db } from '@/shared/db/client';
import { PricingService } from './service';

describe('PricingService', () => {
  const orgId = 'org-a';
  const actorId = 'user-a';
  let service: PricingService;

  beforeEach(() => {
    service = new PricingService();
    vi.clearAllMocks();
    helpers.assertBaseCurrency.mockResolvedValue('USD');
  });

  it('makes a list created as the default the configured default, flags following settings', async () => {
    tx.salesPriceList.create.mockResolvedValue({ id: 'list-1', name: 'Standard', isDefault: false });
    tx.salesPriceList.findUniqueOrThrow.mockResolvedValue({ id: 'list-1', name: 'Standard', isDefault: true });

    await service.createPriceList(orgId, { name: '  Standard  ', isDefault: true }, actorId);

    expect(tx.organization.update).toHaveBeenCalledWith({
      where: { id: orgId },
      data: { settings: { defaultPriceListId: 'list-1' } },
    });
    expect(tx.salesPriceList.updateMany).toHaveBeenCalledWith({
      where: { orgId, isDefault: true, id: { not: 'list-1' } },
      data: { isDefault: false },
    });
    expect(tx.salesPriceList.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ orgId, name: 'Standard', currency: 'USD' }),
    });
    expect(helpers.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ entityId: 'list-1', action: 'CREATE', userId: actorId })
    );
  });

  it('rejects inverted validity dates without mutating data', async () => {
    await expect(
      service.createPriceList(orgId, {
        name: 'Invalid',
        validFrom: new Date('2026-12-31'),
        validTo: new Date('2026-01-01'),
      })
    ).rejects.toThrow('Valid-from date must precede');
    expect(tx.salesPriceList.create).not.toHaveBeenCalled();
  });

  it('clears validity dates sent as null, keeps omitted ones and checks the dates that remain', async () => {
    tx.salesPriceList.findFirst.mockResolvedValue({
      id: 'list-1',
      isActive: true,
      isDefault: false,
      validFrom: new Date('2026-01-01'),
      validTo: new Date('2026-06-30'),
    });
    tx.salesPriceList.findUniqueOrThrow.mockResolvedValue({ id: 'list-1' });

    // A start after the kept end is refused, but allowed when the same change clears the end.
    await expect(service.updatePriceList(orgId, 'list-1', { validFrom: new Date('2026-09-01') }, actorId))
      .rejects.toThrow('Valid-from date must precede');
    await service.updatePriceList(orgId, 'list-1', { validFrom: new Date('2026-09-01'), validTo: null }, actorId);
    await service.updatePriceList(orgId, 'list-1', { validFrom: null }, actorId);

    expect(tx.salesPriceList.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'list-1' },
      data: expect.objectContaining({ validFrom: new Date('2026-09-01'), validTo: null }),
    });
    const startCleared = tx.salesPriceList.update.mock.calls[1][0].data;
    expect(startCleared.validFrom).toBeNull();
    expect(startCleared.validTo).toBeUndefined();
  });

  it('scopes list lookup and the default lookup to the tenant', async () => {
    vi.mocked(db.salesPriceList.findMany).mockResolvedValue([]);
    vi.mocked(db.salesPriceList.count).mockResolvedValue(0);
    vi.mocked(db.salesPriceList.findFirst).mockResolvedValue(null);

    await service.listPriceLists(orgId, { isActive: true });
    await expect(service.getDefaultPriceList(orgId)).resolves.toBeNull();

    expect(db.salesPriceList.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId, isActive: true } })
    );
    expect(db.salesPriceList.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId, isDefault: true, isActive: true } })
    );
  });

  it('returns the default list that pricing applies: the configured one before the flagged one', async () => {
    vi.mocked(db.organization.findUnique).mockResolvedValueOnce({ settings: { defaultPriceListId: 'list-2' } } as never);
    vi.mocked(db.salesPriceList.findFirst)
      .mockResolvedValueOnce({ id: 'list-2' } as never)
      .mockResolvedValueOnce({ id: 'list-2', name: 'Configured', prices: [] } as never);

    await expect(service.getDefaultPriceList(orgId)).resolves.toMatchObject({ id: 'list-2', name: 'Configured' });

    expect(db.salesPriceList.findFirst).toHaveBeenNthCalledWith(1, {
      where: { id: 'list-2', orgId, isActive: true },
      select: { id: true },
    });
    expect(db.salesPriceList.findFirst).toHaveBeenLastCalledWith({
      where: { id: 'list-2', orgId },
      include: { prices: { include: { product: true }, orderBy: { minQuantity: 'asc' } } },
    });
  });

  it('does not disclose a price list from another tenant', async () => {
    vi.mocked(db.salesPriceList.findFirst).mockResolvedValue(null);

    await expect(service.getPriceListById(orgId, 'list-from-org-b')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(db.salesPriceList.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'list-from-org-b', orgId } })
    );
  });

  it('validates the tenant and product before upserting a quantity tier', async () => {
    tx.salesPriceList.findFirst.mockResolvedValue({ id: 'list-1', orgId, isActive: true });
    tx.salesPrice.upsert.mockResolvedValue({ id: 'price-1', unitPrice: 19.99 });

    await service.setPrice(
      orgId,
      'list-1',
      'product-1',
      { unitPrice: 19.99, minQuantity: 10 },
      actorId
    );

    expect(tx.salesPriceList.findFirst).toHaveBeenCalledWith({
      where: { id: 'list-1', orgId, isActive: true },
    });
    expect(helpers.assertProducts).toHaveBeenCalledWith(tx, orgId, ['product-1']);
    expect(tx.salesPrice.upsert).toHaveBeenCalledWith({
      where: {
        priceListId_productId_minQuantity: {
          priceListId: 'list-1',
          productId: 'product-1',
          minQuantity: 10,
        },
      },
      create: { priceListId: 'list-1', productId: 'product-1', unitPrice: 19.99, minQuantity: 10 },
      update: { unitPrice: 19.99 },
    });
  });

  it('selects the best eligible active tier within the tenant', async () => {
    vi.mocked(db.salesPrice.findFirst).mockResolvedValue({ id: 'price-2' } as never);

    await service.getPrice(orgId, 'list-1', 'product-1', 25);

    expect(db.salesPrice.findFirst).toHaveBeenCalledWith({
      where: {
        priceListId: 'list-1',
        productId: 'product-1',
        minQuantity: { lte: 25 },
        priceList: { orgId, isActive: true },
      },
      orderBy: { minQuantity: 'desc' },
      include: { priceList: true, product: true },
    });
  });

  it('prevents deleting the price list settings name as the default, whatever its flag', async () => {
    tx.salesPriceList.findFirst.mockResolvedValue({ id: 'list-1', isDefault: false });
    tx.organization.findUnique.mockResolvedValueOnce({ settings: { defaultPriceListId: 'list-1' } });

    await expect(service.deletePriceList(orgId, 'list-1', actorId)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(tx.salesPriceList.delete).not.toHaveBeenCalled();
  });

  it('removes a price only after a tenant-scoped relation lookup', async () => {
    tx.salesPrice.findFirst.mockResolvedValue({ id: 'price-1' });

    await service.removePrice(orgId, 'price-1', actorId);

    expect(tx.salesPrice.findFirst).toHaveBeenCalledWith({
      where: { id: 'price-1', priceList: { orgId } },
    });
    expect(tx.salesPrice.delete).toHaveBeenCalledWith({ where: { id: 'price-1' } });
  });

  it('bulk-upserts all tiers after one tenant and product validation pass', async () => {
    tx.salesPriceList.findFirst.mockResolvedValue({ id: 'list-1' });
    tx.salesPrice.upsert
      .mockResolvedValueOnce({ id: 'price-1' })
      .mockResolvedValueOnce({ id: 'price-2' });
    const prices = [
      { productId: 'product-1', unitPrice: 20, minQuantity: 1 },
      { productId: 'product-2', unitPrice: 15, minQuantity: 5 },
    ];

    const result = await service.bulkSetPrices(orgId, 'list-1', prices, actorId);

    expect(helpers.assertProducts).toHaveBeenCalledWith(tx, orgId, ['product-1', 'product-2']);
    expect(tx.salesPrice.upsert).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(2);
    expect(helpers.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'BULK_SET_PRICES', newValues: { count: 2 } })
    );
  });
});
