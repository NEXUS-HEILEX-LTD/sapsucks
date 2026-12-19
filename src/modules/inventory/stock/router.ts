import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { StockService } from './service';
import { DomainError } from '@/shared/domain';

const stockService = new StockService();

const adjustmentMovementTypeSchema = z.enum(['IN', 'OUT', 'ADJUSTMENT']);
const movementTypeSchema = z.enum([
  'IN',
  'OUT',
  'TRANSFER',
  'ADJUSTMENT',
  'RESERVE',
  'UNRESERVE',
]);

const referenceFields = {
  reason: z.string().max(500).optional(),
  notes: z.string().max(2_000).optional(),
  referenceId: z.string().optional(),
  referenceType: z.string().max(100).optional(),
};

export const stockRouter = createTRPCRouter({
  getStock: permissionProcedure('inventory.stock.read')
    .input(
      z.object({
        warehouseId: z.string(),
        productId: z.string(),
      })
    )
    .query(async ({ ctx, input }) => {
      return stockService.getStock(ctx.user.orgId, input.warehouseId, input.productId);
    }),

  getStockByProduct: permissionProcedure('inventory.stock.read')
    .input(z.object({ productId: z.string() }))
    .query(async ({ ctx, input }) => {
      return stockService.getStockByProduct(ctx.user.orgId, input.productId);
    }),

  getStockByWarehouse: permissionProcedure('inventory.stock.read')
    .input(z.object({ warehouseId: z.string() }))
    .query(async ({ ctx, input }) => {
      return stockService.getStockByWarehouse(ctx.user.orgId, input.warehouseId);
    }),

  adjust: permissionProcedure('inventory.stock.adjust')
    .input(
      z.object({
        warehouseId: z.string(),
        productId: z.string(),
        quantity: z.number().finite(),
        type: adjustmentMovementTypeSchema,
        ...referenceFields,
      }).superRefine((input, context) => {
        if (input.quantity === 0) {
          context.addIssue({
            code: 'custom',
            path: ['quantity'],
            message: 'Quantity must be non-zero',
          });
        }
        if (input.type !== 'ADJUSTMENT' && input.quantity < 0) {
          context.addIssue({
            code: 'custom',
            path: ['quantity'],
            message: 'Quantity must be positive',
          });
        }
      })
    )
    .mutation(async ({ ctx, input }) => {
      return stockService.adjustStock(ctx.user.orgId, ctx.user.id, input);
    }),

  transfer: permissionProcedure('inventory.stock.transfer')
    .input(
      z.object({
        fromWarehouseId: z.string(),
        toWarehouseId: z.string(),
        productId: z.string(),
        quantity: z.number().min(0.01, 'Quantity must be positive'),
        ...referenceFields,
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.fromWarehouseId === input.toWarehouseId) {
        throw new DomainError('Cannot transfer to the same warehouse');
      }
      return stockService.transfer(ctx.user.orgId, ctx.user.id, input);
    }),

  getMovements: permissionProcedure('inventory.stock.read')
    .input(
      z.object({
        productId: z.string().optional(),
        warehouseId: z.string().optional(),
        type: movementTypeSchema.optional(),
        limit: z.number().min(1).max(100).default(50).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return stockService.getMovements(ctx.user.orgId, input);
    }),
});
