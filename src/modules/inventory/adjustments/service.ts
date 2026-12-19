import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import {
  applyOnHandDelta,
  assertInventoryOwnership,
  decimal,
} from '../stock/operations';
import { postInventoryAdjustmentJournal } from '../accounting';
import { writeAudit } from '@/shared/db/erp';
import { roundUnit } from '@/shared/money';

type AdjustmentReason =
  | 'CYCLE_COUNT'
  | 'DAMAGE'
  | 'THEFT'
  | 'CORRECTION'
  | 'OTHER';

interface CreateAdjustmentInput {
  warehouseId: string;
  reason: AdjustmentReason;
  notes?: string;
  lines: Array<{ productId: string; newQuantity: number }>;
}

interface ListAdjustmentOptions {
  page: number;
  pageSize: number;
  warehouseId?: string;
  reason?: AdjustmentReason;
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

const adjustmentInclude = {
  warehouse: true,
  creator: { select: { id: true, name: true, email: true } },
  lines: { include: { product: true } },
} as const;

export class AdjustmentService {
  async create(orgId: string, userId: string, input: CreateAdjustmentInput) {
    if (input.lines.length === 0) {
      throw new DomainError('At least one adjustment line is required');
    }

    const productIds = input.lines.map((line) => line.productId);
    if (new Set(productIds).size !== productIds.length) {
      throw new DomainError('Each product may appear only once per adjustment');
    }
    if (
      input.lines.some(
        (line) => !Number.isFinite(line.newQuantity) || line.newQuantity < 0
      )
    ) {
      throw new DomainError('New quantity must be zero or greater');
    }
    // Stock is kept to four decimals: count, move and value exactly what is stored.
    const targetByProduct = new Map(
      input.lines.map((line) => [line.productId, roundUnit(line.newQuantity)])
    );

    return db.$transaction(async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, orgId, isActive: true, deletedAt: null },
        select: { id: true },
      });
      if (!user) {
        throw new DomainError('User not found or inactive', 'NOT_FOUND');
      }

      await assertInventoryOwnership(
        tx,
        orgId,
        [input.warehouseId],
        productIds
      );

      const [stocks, products] = await Promise.all([
        tx.invStock.findMany({
          where: {
            orgId,
            warehouseId: input.warehouseId,
            productId: { in: productIds },
          },
        }),
        tx.invProduct.findMany({
          where: {
            id: { in: productIds },
            orgId,
            isActive: true,
            deletedAt: null,
          },
          select: { id: true, cost: true },
        }),
      ]);
      const stockByProduct = new Map(
        stocks.map((stock) => [stock.productId, stock])
      );
      const costByProduct = new Map(
        products.map((product) => [product.id, product.cost])
      );

      for (const line of input.lines) {
        const target = targetByProduct.get(line.productId)!;
        const reserved = stockByProduct.get(line.productId)?.reserved ?? decimal(0);
        if (target.lessThan(reserved)) {
          throw new DomainError(
            `Cannot set ${line.productId} below its reserved quantity`,
            'CONFLICT'
          );
        }
      }

      const adjustment = await tx.invAdjustment.create({
        data: {
          orgId,
          warehouseId: input.warehouseId,
          reason: input.reason,
          notes: input.notes,
          createdBy: userId,
          lines: {
            create: input.lines.map((line) => ({
              productId: line.productId,
              oldQty:
                stockByProduct.get(line.productId)?.quantity ?? decimal(0),
              newQty: targetByProduct.get(line.productId)!,
            })),
          },
        },
      });

      const valuedDeltas: Array<{
        productId: string;
        delta: Prisma.Decimal;
        unitCost: Prisma.Decimal;
      }> = [];
      for (const line of input.lines) {
        const oldQuantity =
          stockByProduct.get(line.productId)?.quantity ?? decimal(0);
        const delta = targetByProduct.get(line.productId)!.minus(oldQuantity);
        if (delta.isZero()) continue;
        valuedDeltas.push({
          productId: line.productId,
          delta,
          unitCost: costByProduct.get(line.productId) ?? decimal(0),
        });

        await applyOnHandDelta(tx, {
          orgId,
          warehouseId: input.warehouseId,
          productId: line.productId,
          delta,
          type: 'ADJUSTMENT',
          reference: {
            referenceType: 'INVENTORY_ADJUSTMENT',
            referenceId: adjustment.id,
            reason: input.reason,
            notes: input.notes,
          },
        });
      }

      await postInventoryAdjustmentJournal(tx, {
        orgId,
        actorId: userId,
        referenceId: adjustment.id,
        referenceType: 'INVENTORY_ADJUSTMENT',
        description: `Stock adjustment (${input.reason.toLowerCase().replaceAll('_', ' ')})`,
        values: valuedDeltas,
      });
      await writeAudit(tx, {
        orgId,
        userId,
        entityType: 'InvAdjustment',
        entityId: adjustment.id,
        action: 'CREATE',
        newValues: {
          warehouseId: input.warehouseId,
          reason: input.reason,
          lines: valuedDeltas.map((line) => ({
            productId: line.productId,
            delta: line.delta.toNumber(),
            unitCost: line.unitCost.toNumber(),
          })),
        },
      });

      return tx.invAdjustment.findUniqueOrThrow({
        where: { id: adjustment.id },
        include: adjustmentInclude,
      });
    }, transactionOptions);
  }

  async getById(orgId: string, id: string) {
    return db.invAdjustment.findUnique({
      where: { id, orgId },
      include: adjustmentInclude,
    });
  }

  async list(orgId: string, options: ListAdjustmentOptions) {
    const { page, pageSize, warehouseId, reason } = options;
    const where = {
      orgId,
      ...(warehouseId ? { warehouseId } : {}),
      ...(reason ? { reason } : {}),
    };
    const [data, total] = await Promise.all([
      db.invAdjustment.findMany({
        where,
        include: {
          warehouse: true,
          creator: { select: { id: true, name: true, email: true } },
          _count: { select: { lines: true } },
        },
        // Break creation-time ties so pages never repeat or skip an adjustment.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.invAdjustment.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }
}
