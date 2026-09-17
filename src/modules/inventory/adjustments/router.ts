import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { AdjustmentService } from './service';

const adjustmentService = new AdjustmentService();

const reasonSchema = z.enum([
  'CYCLE_COUNT',
  'DAMAGE',
  'THEFT',
  'CORRECTION',
  'OTHER',
]);

export const adjustmentsRouter = createTRPCRouter({
  create: permissionProcedure('inventory.adjustments.create')
    .input(
      z.object({
        warehouseId: z.string().min(1),
        reason: reasonSchema,
        notes: z.string().max(2_000).optional(),
        lines: z
          .array(
            z.object({
              productId: z.string().min(1),
              newQuantity: z.number().finite().min(0),
            })
          )
          .min(1),
      })
    )
    .mutation(({ ctx, input }) =>
      adjustmentService.create(ctx.user.orgId, ctx.user.id, input)
    ),

  getById: permissionProcedure('inventory.adjustments.read')
    .input(z.object({ id: z.string().min(1) }))
    .query(({ ctx, input }) =>
      adjustmentService.getById(ctx.user.orgId, input.id)
    ),

  list: permissionProcedure('inventory.adjustments.read')
    .input(
      z.object({
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(1).max(100).default(20),
        warehouseId: z.string().optional(),
        reason: reasonSchema.optional(),
      })
    )
    .query(({ ctx, input }) => adjustmentService.list(ctx.user.orgId, input)),
});
