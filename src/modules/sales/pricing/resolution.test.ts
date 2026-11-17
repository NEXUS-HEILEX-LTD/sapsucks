import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  organizationDefaultPriceListId,
  pricingContext,
  resolveListPrice,
  withListPrices,
} from './resolution';

function makeClient() {
  return {
    organization: { findUnique: vi.fn() },
    salesCustomer: { findFirst: vi.fn() },
    salesPriceList: { findFirst: vi.fn() },
    salesPrice: { findFirst: vi.fn() },
  };
}

const price = (unitPrice: number, list: { id: string; name: string }, minQuantity = 1) => ({
  unitPrice: new Prisma.Decimal(unitPrice),
  minQuantity: new Prisma.Decimal(minQuantity),
  priceList: list,
});

describe('price list resolution', () => {
  let client: ReturnType<typeof makeClient>;

  beforeEach(() => {
    client = makeClient();
  });

  it('prefers the configured default price list over the default flag', async () => {
    client.salesPriceList.findFirst.mockResolvedValueOnce({ id: 'configured' });

    await expect(
      organizationDefaultPriceListId(client as never, 'org-1', { defaultPriceListId: 'configured' })
    ).resolves.toBe('configured');
    expect(client.salesPriceList.findFirst).toHaveBeenCalledWith({
      where: { id: 'configured', orgId: 'org-1', isActive: true },
      select: { id: true },
    });
  });

  it('falls back to the flagged default list when the configured one is inactive or unset', async () => {
    client.salesPriceList.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'flagged' });

    await expect(
      organizationDefaultPriceListId(client as never, 'org-1', { defaultPriceListId: 'retired' })
    ).resolves.toBe('flagged');
    expect(client.salesPriceList.findFirst).toHaveBeenLastCalledWith({
      where: { orgId: 'org-1', isDefault: true, isActive: true },
      select: { id: true },
    });
  });

  it('builds the context from the tenant customer and the organisation time zone', async () => {
    client.organization.findUnique.mockResolvedValue({ settings: { timezone: 'Asia/Tokyo' } });
    client.salesCustomer.findFirst.mockResolvedValue({ priceListId: 'wholesale' });
    client.salesPriceList.findFirst.mockResolvedValue({ id: 'retail' });

    // 2026-11-17 20:00 UTC is already 18 November in Tokyo.
    const context = await pricingContext(client as never, 'org-1', 'customer-1', new Date('2026-11-17T20:00:00Z'));

    expect(context).toEqual({
      day: new Date('2026-11-18T00:00:00Z'),
      customerListId: 'wholesale',
      defaultListId: 'retail',
    });
    expect(client.salesCustomer.findFirst).toHaveBeenCalledWith({
      where: { id: 'customer-1', orgId: 'org-1' },
      select: { priceListId: true },
    });
  });

  it('uses the best quantity break of the customer list valid today', async () => {
    client.salesPrice.findFirst.mockResolvedValueOnce(price(8.5, { id: 'wholesale', name: 'Wholesale' }, 10));
    const day = new Date('2026-11-17T00:00:00Z');

    const result = await resolveListPrice(
      client as never,
      'org-1',
      { day, customerListId: 'wholesale', defaultListId: 'retail' },
      'product-1',
      12
    );

    expect(result).toMatchObject({ unitPrice: 8.5, minQuantity: 10, priceListId: 'wholesale', source: 'CUSTOMER' });
    expect(client.salesPrice.findFirst).toHaveBeenCalledWith({
      where: {
        priceListId: 'wholesale',
        productId: 'product-1',
        minQuantity: { lte: new Prisma.Decimal(12) },
        priceList: {
          orgId: 'org-1',
          isActive: true,
          AND: [
            { OR: [{ validFrom: null }, { validFrom: { lt: new Date('2026-11-18T00:00:00Z') } }] },
            { OR: [{ validTo: null }, { validTo: { gte: day } }] },
          ],
        },
      },
      orderBy: { minQuantity: 'desc' },
      select: expect.any(Object),
    });
  });

  it('prices a fraction of a unit at the one-unit break', async () => {
    client.salesPrice.findFirst.mockResolvedValueOnce(price(10, { id: 'retail', name: 'Retail' }, 1));

    const result = await resolveListPrice(
      client as never,
      'org-1',
      { day: new Date('2026-11-17T00:00:00Z'), customerListId: null, defaultListId: 'retail' },
      'product-1',
      0.5
    );

    expect(result).toMatchObject({ unitPrice: 10, source: 'DEFAULT' });
    expect(client.salesPrice.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ minQuantity: { lte: new Prisma.Decimal(1) } }),
    }));
  });

  it('falls back to the default list when the customer list has no price', async () => {
    client.salesPrice.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(price(10, { id: 'retail', name: 'Retail' }));

    const result = await resolveListPrice(
      client as never,
      'org-1',
      { day: new Date('2026-11-17T00:00:00Z'), customerListId: 'wholesale', defaultListId: 'retail' },
      'product-1',
      1
    );

    expect(result).toMatchObject({ unitPrice: 10, priceListId: 'retail', source: 'DEFAULT' });
    expect(client.salesPrice.findFirst).toHaveBeenCalledTimes(2);
  });

  it('returns null when no list prices the product', async () => {
    client.salesPrice.findFirst.mockResolvedValue(null);

    await expect(resolveListPrice(
      client as never,
      'org-1',
      { day: new Date('2026-11-17T00:00:00Z'), customerListId: null, defaultListId: 'retail' },
      'product-1',
      1
    )).resolves.toBeNull();
  });

  it('fills only missing line prices, keeping manual prices', async () => {
    client.organization.findUnique.mockResolvedValue({ settings: {} });
    client.salesCustomer.findFirst.mockResolvedValue({ priceListId: null });
    client.salesPriceList.findFirst.mockResolvedValue({ id: 'retail' });
    client.salesPrice.findFirst.mockResolvedValue(price(10, { id: 'retail', name: 'Retail' }));

    const lines = await withListPrices(client as never, 'org-1', 'customer-1', [
      { productId: 'product-1', quantity: 2 },
      { productId: 'product-2', quantity: 1, unitPrice: 3.25 },
    ]);

    expect(lines).toEqual([
      { productId: 'product-1', quantity: 2, unitPrice: new Prisma.Decimal(10) },
      { productId: 'product-2', quantity: 1, unitPrice: 3.25 },
    ]);
    expect(client.salesPrice.findFirst).toHaveBeenCalledTimes(1);
  });

  it('does not query price lists when every line has a price', async () => {
    await withListPrices(client as never, 'org-1', 'customer-1', [{ productId: 'product-1', quantity: 1, unitPrice: 0 }]);

    expect(client.organization.findUnique).not.toHaveBeenCalled();
  });

  it('asks for a manual price when no list prices a line', async () => {
    client.organization.findUnique.mockResolvedValue({ settings: {} });
    client.salesCustomer.findFirst.mockResolvedValue(null);
    client.salesPriceList.findFirst.mockResolvedValue(null);

    await expect(
      withListPrices(client as never, 'org-1', 'customer-1', [{ productId: 'product-1', quantity: 1 }])
    ).rejects.toThrow('enter a unit price');
  });
});
