import { db } from '@/shared/db/client';

interface CreatePriceListInput {
  name: string;
  currency?: string;
  isDefault?: boolean;
  validFrom?: Date;
  validTo?: Date;
}

interface UpdatePriceListInput {
  name?: string;
  currency?: string;
  isDefault?: boolean;
  validFrom?: Date | null;
  validTo?: Date | null;
  isActive?: boolean;
}

interface SetPriceInput {
  unitPrice: number;
  minQuantity: number;
}

interface BulkPriceInput {
  productId: string;
  unitPrice: number;
  minQuantity: number;
}

export class PricingService {
  // Price List Operations
  async createPriceList(orgId: string, input: CreatePriceListInput) {
    return db.salesPriceList.create({
      data: {
        orgId,
        name: input.name,
        currency: input.currency,
        isDefault: input.isDefault,
        validFrom: input.validFrom,
        validTo: input.validTo,
      },
    });
  }

  async getPriceListById(orgId: string, id: string) {
    return db.salesPriceList.findUnique({
      where: { id, orgId },
      include: { prices: { include: { product: true } } },
    });
  }

  async listPriceLists(orgId: string, options?: { isActive?: boolean }) {
    const where: any = { orgId };
    if (options?.isActive !== undefined) {
      where.isActive = options.isActive;
    }

    return db.salesPriceList.findMany({
      where,
      orderBy: { name: 'asc' },
    });
  }

  async getDefaultPriceList(orgId: string) {
    return db.salesPriceList.findFirst({
      where: { orgId, isDefault: true, isActive: true },
      include: { prices: { include: { product: true } } },
    });
  }

  async updatePriceList(orgId: string, id: string, input: UpdatePriceListInput) {
    return db.salesPriceList.update({
      where: { id, orgId },
      data: input,
    });
  }

  async deletePriceList(orgId: string, id: string) {
    return db.salesPriceList.delete({
      where: { id, orgId },
    });
  }

  // Price Operations
  async setPrice(priceListId: string, productId: string, input: SetPriceInput) {
    return db.salesPrice.upsert({
      where: {
        priceListId_productId_minQuantity: {
          priceListId,
          productId,
          minQuantity: input.minQuantity,
        },
      },
      create: {
        priceListId,
        productId,
        unitPrice: input.unitPrice,
        minQuantity: input.minQuantity,
      },
      update: {
        unitPrice: input.unitPrice,
      },
    });
  }

  async getPrice(priceListId: string, productId: string, quantity: number) {
    return db.salesPrice.findFirst({
      where: {
        priceListId,
        productId,
        minQuantity: { lte: quantity },
      },
      orderBy: { minQuantity: 'desc' },
    });
  }

  async getPricesForProduct(orgId: string, productId: string) {
    return db.salesPrice.findMany({
      where: {
        productId,
        priceList: { orgId },
      },
      include: { priceList: true },
      orderBy: { minQuantity: 'asc' },
    });
  }

  async removePrice(priceId: string) {
    return db.salesPrice.delete({
      where: { id: priceId },
    });
  }

  async bulkSetPrices(priceListId: string, prices: BulkPriceInput[]) {
    const operations = prices.map((price) =>
      db.salesPrice.upsert({
        where: {
          priceListId_productId_minQuantity: {
            priceListId,
            productId: price.productId,
            minQuantity: price.minQuantity,
          },
        },
        create: {
          priceListId,
          productId: price.productId,
          unitPrice: price.unitPrice,
          minQuantity: price.minQuantity,
        },
        update: {
          unitPrice: price.unitPrice,
        },
      })
    );

    return Promise.all(operations);
  }
}
