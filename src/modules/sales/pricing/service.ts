import type { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { assertBaseCurrency, assertProducts, writeAudit } from '@/shared/db/erp';
import { idsFilter, pageArgs, pageResult, type PagedListOptions } from '@/shared/listing';
import { pricingContext, resolveListPrice } from './resolution';
import {
  defaultPriceListIdFor,
  organizationSettings,
  setOrganizationDefault,
} from '@/shared/db/organization-defaults';

interface CreatePriceListInput {
  name: string;
  currency?: string;
  isDefault?: boolean;
  validFrom?: Date;
  validTo?: Date;
}

type UpdatePriceListInput = Omit<Partial<CreatePriceListInput>, 'validFrom' | 'validTo'> & {
  validFrom?: Date | null;
  validTo?: Date | null;
  isActive?: boolean;
};

interface SetPriceInput {
  unitPrice: number;
  minQuantity: number;
}

interface BulkPriceInput extends SetPriceInput {
  productId: string;
}

export class PricingService {
  async createPriceList(orgId: string, input: CreatePriceListInput, actorId?: string) {
    if (input.validFrom && input.validTo && input.validFrom > input.validTo) {
      throw new DomainError('Valid-from date must precede valid-to date');
    }
    return db.$transaction(async (tx) => {
      const currency = await assertBaseCurrency(tx, orgId, input.currency);
      if (input.isDefault) {
        await tx.salesPriceList.updateMany({ where: { orgId, isDefault: true }, data: { isDefault: false } });
      }
      const priceList = await tx.salesPriceList.create({
        data: {
          orgId,
          name: input.name.trim(),
          currency,
          isDefault: input.isDefault ?? false,
          validFrom: input.validFrom,
          validTo: input.validTo,
        },
      });
      if (priceList.isDefault) await setOrganizationDefault(tx, orgId, 'defaultPriceListId', priceList.id);
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesPriceList',
        entityId: priceList.id,
        action: 'CREATE',
      });
      return priceList;
    });
  }

  async getPriceListById(orgId: string, id: string) {
    const priceList = await db.salesPriceList.findFirst({
      where: { id, orgId },
      include: { prices: { include: { product: true }, orderBy: { minQuantity: 'asc' } } },
    });
    if (!priceList) throw new DomainError('Price list not found', 'NOT_FOUND');
    return priceList;
  }

  async listPriceLists(
    orgId: string,
    options: Partial<PagedListOptions> & { isActive?: boolean } = {}
  ) {
    const where: Prisma.SalesPriceListWhereInput = {
      orgId,
      ...idsFilter(options.ids),
      ...(options.isActive === undefined ? {} : { isActive: options.isActive }),
      ...(options.search ? { name: { contains: options.search, mode: 'insensitive' } } : {}),
    };
    const window = { page: options.page ?? 1, pageSize: options.pageSize ?? 20 };
    const [data, total] = await Promise.all([
      db.salesPriceList.findMany({
        where,
        orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
        include: { _count: { select: { prices: true } } },
        ...pageArgs(window),
      }),
      db.salesPriceList.count({ where }),
    ]);
    return pageResult(data, total, window);
  }

  /**
   * The organization's default price list, the one pricing applies: Organization settings when
   * they name an active list, otherwise the active list flagged as default.
   */
  async getDefaultPriceList(orgId: string) {
    const id = await defaultPriceListIdFor(db, orgId, await organizationSettings(db, orgId));
    if (!id) return null;
    return db.salesPriceList.findFirst({
      where: { id, orgId },
      include: { prices: { include: { product: true }, orderBy: { minQuantity: 'asc' } } },
    });
  }

  async updatePriceList(orgId: string, id: string, input: UpdatePriceListInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      const existing = await tx.salesPriceList.findFirst({ where: { id, orgId } });
      if (!existing) throw new DomainError('Price list not found', 'NOT_FOUND');
      if (input.currency !== undefined) {
        await assertBaseCurrency(tx, orgId, input.currency);
      }
      const from = input.validFrom === undefined ? existing.validFrom : input.validFrom;
      const to = input.validTo === undefined ? existing.validTo : input.validTo;
      if (from && to && from > to) throw new DomainError('Valid-from date must precede valid-to date');
      if (input.isDefault) {
        await tx.salesPriceList.updateMany({
          where: { orgId, isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }
      const updated = await tx.salesPriceList.update({
        where: { id },
        data: { ...input, currency: input.currency === undefined ? undefined : input.currency.trim().toUpperCase() },
      });
      if (input.isDefault === true) {
        await setOrganizationDefault(tx, orgId, 'defaultPriceListId', id);
      } else if (input.isDefault === false && existing.isDefault) {
        await setOrganizationDefault(tx, orgId, 'defaultPriceListId', null);
      }
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesPriceList',
        entityId: id,
        action: 'UPDATE',
      });
      return updated;
    });
  }

  async deletePriceList(orgId: string, id: string, actorId?: string) {
    return db.$transaction(async (tx) => {
      const existing = await tx.salesPriceList.findFirst({ where: { id, orgId } });
      if (!existing) throw new DomainError('Price list not found', 'NOT_FOUND');
      if (existing.isDefault) throw new DomainError('The default price list cannot be deleted', 'CONFLICT');
      await tx.salesPriceList.delete({ where: { id } });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesPriceList',
        entityId: id,
        action: 'DELETE',
      });
    });
  }

  async setPrice(orgId: string, priceListId: string, productId: string, input: SetPriceInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      const list = await tx.salesPriceList.findFirst({ where: { id: priceListId, orgId, isActive: true } });
      if (!list) throw new DomainError('Price list not found', 'NOT_FOUND');
      await assertProducts(tx, orgId, [productId]);
      const price = await tx.salesPrice.upsert({
        where: { priceListId_productId_minQuantity: { priceListId, productId, minQuantity: input.minQuantity } },
        create: { priceListId, productId, unitPrice: input.unitPrice, minQuantity: input.minQuantity },
        update: { unitPrice: input.unitPrice },
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesPrice',
        entityId: price.id,
        action: 'UPSERT',
      });
      return price;
    });
  }

  async getPrice(orgId: string, priceListId: string, productId: string, quantity: number) {
    return db.salesPrice.findFirst({
      where: { priceListId, productId, minQuantity: { lte: quantity }, priceList: { orgId, isActive: true } },
      orderBy: { minQuantity: 'desc' },
      include: { priceList: true, product: true },
    });
  }

  /** The default unit price for a quote or order line (customer list, then default list). */
  async resolvePrice(orgId: string, input: { customerId?: string; productId: string; quantity: number }) {
    const context = await pricingContext(db, orgId, input.customerId);
    return resolveListPrice(db, orgId, context, input.productId, input.quantity);
  }

  async getPricesForProduct(orgId: string, productId: string) {
    return db.salesPrice.findMany({
      where: { productId, priceList: { orgId, isActive: true } },
      include: { priceList: true },
      orderBy: [{ priceList: { name: 'asc' } }, { minQuantity: 'asc' }],
    });
  }

  async removePrice(orgId: string, priceId: string, actorId?: string) {
    return db.$transaction(async (tx) => {
      const price = await tx.salesPrice.findFirst({ where: { id: priceId, priceList: { orgId } } });
      if (!price) throw new DomainError('Price not found', 'NOT_FOUND');
      await tx.salesPrice.delete({ where: { id: priceId } });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesPrice',
        entityId: priceId,
        action: 'DELETE',
      });
    });
  }

  async bulkSetPrices(orgId: string, priceListId: string, prices: BulkPriceInput[], actorId?: string) {
    return db.$transaction(async (tx) => {
      const list = await tx.salesPriceList.findFirst({ where: { id: priceListId, orgId, isActive: true } });
      if (!list) throw new DomainError('Price list not found', 'NOT_FOUND');
      await assertProducts(tx, orgId, prices.map((price) => price.productId));
      const results = [];
      for (const price of prices) {
        results.push(
          await tx.salesPrice.upsert({
            where: {
              priceListId_productId_minQuantity: {
                priceListId,
                productId: price.productId,
                minQuantity: price.minQuantity,
              },
            },
            create: { priceListId, ...price },
            update: { unitPrice: price.unitPrice },
          })
        );
      }
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesPriceList',
        entityId: priceListId,
        action: 'BULK_SET_PRICES',
        newValues: { count: results.length } as Prisma.InputJsonValue,
      });
      return results;
    });
  }
}
