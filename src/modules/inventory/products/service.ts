import { Prisma, type InvProduct } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';

interface CreateProductInput {
  sku: string;
  name: string;
  description?: string;
  unit?: string;
  cost?: number;
  category?: string;
}

interface UpdateProductInput {
  name?: string;
  description?: string;
  unit?: string;
  cost?: number;
  category?: string;
  isActive?: boolean;
}

interface ListOptions {
  page: number;
  pageSize: number;
  search?: string;
  category?: string;
  isActive?: boolean;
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

export class ProductService {
  async create(orgId: string, input: CreateProductInput) {
    return db.invProduct.create({
      data: {
        orgId,
        sku: input.sku,
        name: input.name,
        description: input.description,
        unit: input.unit,
        cost: input.cost,
        category: input.category,
      },
    });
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
    const { page, pageSize, search, category, isActive } = options;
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

    const [data, total] = await Promise.all([
      db.invProduct.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { name: 'asc' },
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

  async update(orgId: string, id: string, input: UpdateProductInput) {
    return db.$transaction(async (tx) => {
      const product = await tx.invProduct.findUnique({
        where: { id, orgId, deletedAt: null },
      });
      if (!product) throw new DomainError('Product not found', 'NOT_FOUND');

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

      return tx.invProduct.update({
        where: { id, orgId },
        data: input,
      });
    }, transactionOptions);
  }

  async delete(orgId: string, id: string) {
    return db.invProduct.update({
      where: { id, orgId },
      data: { deletedAt: new Date() },
    });
  }

  async restore(orgId: string, id: string) {
    return db.invProduct.update({
      where: { id, orgId },
      data: { deletedAt: null },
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
