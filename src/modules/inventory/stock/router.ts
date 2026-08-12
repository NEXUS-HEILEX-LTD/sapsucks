import { z } from 'zod';
import { createTRPCRouter, protectedProcedure } from '@/server/trpc/trpc';
import { StockService } from './service';

const stockService = new StockService();

const movementTypeSchema = z.enum(['IN', 'OUT', 'TRANSFER', 'ADJUSTMENT']);

export const stockRouter = createTRPCRouter({
  getStock: protectedProcedure
    .input(
      z.object({
        warehouseId: z.string(),
        productId: z.string(),
      })
    )
    .query(async ({ ctx, input }) => {
      return stockService.getStock(ctx.user.orgId, input.warehouseId, input.productId);
    }),

  getStockByProduct: protectedProcedure
    .input(z.object({ productId: z.string() }))
    .query(async ({ ctx, input }) => {
      return stockService.getStockByProduct(ctx.user.orgId, input.productId);
    }),

  getStockByWarehouse: protectedProcedure
    .input(z.object({ warehouseId: z.string() }))
    .query(async ({ ctx, input }) => {
      return stockService.getStockByWarehouse(ctx.user.orgId, input.warehouseId);
    }),

  adjust: protectedProcedure
    .input(
      z.object({
        warehouseId: z.string(),
        productId: z.string(),
        quantity: z.number().min(0.01, 'Quantity must be positive'),
        type: movementTypeSchema,
        reason: z.string().optional(),
        referenceId: z.string().optional(),
        referenceType: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return stockService.adjustStock(ctx.user.orgId, input);
    }),

  reserve: protectedProcedure
    .input(
      z.object({
        warehouseId: z.string(),
        productId: z.string(),
        quantity: z.number().min(0.01, 'Quantity must be positive'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return stockService.reserve(
        ctx.user.orgId,
        input.warehouseId,
        input.productId,
        input.quantity
      );
    }),

  release: protectedProcedure
    .input(
      z.object({
        warehouseId: z.string(),
        productId: z.string(),
        quantity: z.number().min(0.01, 'Quantity must be positive'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return stockService.release(
        ctx.user.orgId,
        input.warehouseId,
        input.productId,
        input.quantity
      );
    }),

  transfer: protectedProcedure
    .input(
      z.object({
        fromWarehouseId: z.string(),
        toWarehouseId: z.string(),
        productId: z.string(),
        quantity: z.number().min(0.01, 'Quantity must be positive'),
        reason: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.fromWarehouseId === input.toWarehouseId) {
        throw new Error('Cannot transfer to the same warehouse');
      }
      return stockService.transfer(ctx.user.orgId, input);
    }),

  getMovements: protectedProcedure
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
