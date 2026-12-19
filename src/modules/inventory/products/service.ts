import { Prisma, type InvProduct } from '@prisma/client';
import { db } from '@/shared/db/client';
import { refreshAutomaticStatuses } from '@/shared/db/automatic-statuses';
import { writeAudit, writeAudits, type TransactionClient } from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';
import type { DecimalValue } from '@/shared/money';
import { assertProductCanBeRetired } from '../retirement';

export interface CreateProductInput {
  sku: string;
  name: string;
  description?: string;
  unit?: string;
  cost?: DecimalValue;
  reorderLevel?: DecimalValue | null;
  category?: string;
}

/** null clears an optional field; undefined leaves it unchanged. */
interface UpdateProductInput {
  name?: string;
  description?: string | null;
  unit?: string;
  cost?: number;
  reorderLevel?: number | null;
  category?: string | null;
  isActive?: boolean;
}

interface ListOptions {
  page: number;
  pageSize: number;
  search?: string;
  category?: string;
  isActive?: boolean;
  ids?: string[];
}

interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

function auditSnapshot(product: InvProduct): Prisma.InputJsonObject {
  return {
    sku: product.sku,
    name: product.name,
    unit: product.unit,
    cost: String(product.cost),
    reorderLevel: product.reorderLevel === null || product.reorderLevel === undefined
      ? null
      : String(product.reorderLevel),
    category: product.category,
    isActive: product.isActive,
  };
}

function newProduct(orgId: string, input: CreateProductInput) {
  return {
    orgId,
    sku: input.sku,
    name: input.name,
    description: input.description,
    unit: input.unit,
    cost: input.cost,
    reorderLevel: input.reorderLevel ?? undefined,
    category: input.category,
  };
}

export class ProductService {
  async create(orgId: string, input: CreateProductInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      const product = await tx.invProduct.create({ data: newProduct(orgId, input) });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'InvProduct',
        entityId: product.id,
        action: 'CREATE',
        newValues: auditSnapshot(product),
      });
      return product;
    });
  }

  /** Creates the products of an import, in its transaction. */
  async createMany(tx: TransactionClient, orgId: string, inputs: CreateProductInput[], actorId: string) {
    const products = await tx.invProduct.createManyAndReturn({ data: inputs.map((input) => newProduct(orgId, input)) });
    await writeAudits(tx, products.map((product) => ({
      orgId, userId: actorId, entityType: 'InvProduct', entityId: product.id, action: 'CREATE', newValues: auditSnapshot(product),
    })));
    return products;
  }

  async getById(orgId: string, id: string) {
    return db.invProduct.findUnique({
      where: { id, orgId, deletedAt: null },
    });
  }

  async getBySku(orgId: string, sku: string) {
    return db.invProduct.findUnique({
      where: { orgId_sku: { orgId, sku }, deletedAt: null },
    });
  }

  async list(
    orgId: string,
    options: ListOptions
  ): Promise<PaginatedResult<InvProduct>> {
    const { page, pageSize, search, category, isActive, ids } = options;
    const skip = (page - 1) * pageSize;

    const where: Prisma.InvProductWhereInput = {
      orgId,
      deletedAt: null,
    };

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { sku: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (category) {
      where.category = category;
    }

    if (isActive !== undefined) {
      where.isActive = isActive;
    }

    if (ids && ids.length > 0) {
      where.id = { in: ids };
    }

    const [data, total] = await Promise.all([
      db.invProduct.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
      db.invProduct.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async update(orgId: string, id: string, input: UpdateProductInput, actorId?: string) {
    // Expired quotes no longer need the product.
    if (input.isActive === false) await refreshAutomaticStatuses(orgId);
    return db.$transaction(async (tx) => {
      const product = await tx.invProduct.findUnique({
        where: { id, orgId, deletedAt: null },
      });
      if (!product) throw new DomainError('Product not found', 'NOT_FOUND');
      if (input.isActive === false && product.isActive) {
        await assertProductCanBeRetired(tx, orgId, id, 'deactivated');
      }

      if (
        input.cost !== undefined &&
        !new Prisma.Decimal(input.cost).equals(product.cost)
      ) {
        const stock = await tx.invStock.aggregate({
          where: { orgId, productId: id },
          _sum: { quantity: true },
        });
        if ((stock._sum.quantity ?? new Prisma.Decimal(0)).greaterThan(0)) {
          throw new DomainError(
            'Product cost cannot be changed while inventory is on hand; receive inventory to update moving-average cost',
            'CONFLICT'
          );
        }
      }

      const updated = await tx.invProduct.update({
        where: { id, orgId },
        data: input,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'InvProduct',
        entityId: id,
        action: 'UPDATE',
        oldValues: auditSnapshot(product),
        newValues: auditSnapshot(updated),
      });
      return updated;
    }, transactionOptions);
  }

  async delete(orgId: string, id: string, actorId?: string) {
    await refreshAutomaticStatuses(orgId);
    return db.$transaction(async (tx) => {
      const product = await tx.invProduct.findUnique({
        where: { id, orgId, deletedAt: null },
      });
      if (!product) throw new DomainError('Product not found', 'NOT_FOUND');
      await assertProductCanBeRetired(tx, orgId, id, 'deleted');
      const deleted = await tx.invProduct.update({
        where: { id, orgId },
        data: { deletedAt: new Date() },
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'InvProduct',
        entityId: id,
        action: 'DELETE',
        oldValues: auditSnapshot(product),
      });
      return deleted;
    }, transactionOptions);
  }

  async restore(orgId: string, id: string, actorId?: string) {
    return db.$transaction(async (tx) => {
      const product = await tx.invProduct.findFirst({ where: { id, orgId } });
      if (!product) throw new DomainError('Product not found', 'NOT_FOUND');
      const restored = await tx.invProduct.update({
        where: { id, orgId },
        data: { deletedAt: null },
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'InvProduct',
        entityId: id,
        action: 'RESTORE',
        newValues: auditSnapshot(restored),
      });
      return restored;
    });
  }

  async listCategories(orgId: string) {
    return db.invProduct.findMany({
      where: { orgId, deletedAt: null, category: { not: null } },
      select: { category: true },
      distinct: ['category'],
      orderBy: { category: 'asc' },
    });
  }
}
