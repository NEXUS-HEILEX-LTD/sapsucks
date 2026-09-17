import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { ReceiptService } from './service';

const receiptService = new ReceiptService();

export const receiptsRouter = createTRPCRouter({
  create: permissionProcedure('purchasing.receipts.create')
    .input(
      z.object({
        orderId: z.string().min(1),
        warehouseId: z.string().min(1).optional(),
        receivedAt: z.date().optional(),
        notes: z.string().max(2_000).optional(),
        lines: z
          .array(
            z.object({
              orderLineId: z.string().min(1),
              quantity: z.number().finite().positive(),
            })
          )
          .min(1),
      })
    )
    .mutation(({ ctx, input }) =>
      receiptService.create(ctx.user.orgId, ctx.user.id, input)
    ),

  reverse: permissionProcedure('purchasing.receipts.update')
    .input(
      z.object({
        id: z.string().min(1),
        reason: z.string().trim().min(1).max(2_000),
      })
    )
    .mutation(({ ctx, input }) =>
      receiptService.reverse(ctx.user.orgId, ctx.user.id, input.id, input.reason)
    ),

  getById: permissionProcedure('purchasing.receipts.read')
    .input(z.object({ id: z.string().min(1) }))
    .query(({ ctx, input }) => receiptService.getById(ctx.user.orgId, input.id)),

  list: permissionProcedure('purchasing.receipts.read')
    .input(
      z.object({
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(1).max(100).default(20),
        orderId: z.string().optional(),
        warehouseId: z.string().optional(),
        fromDate: z.date().optional(),
        toDate: z.date().optional(),
      })
    )
    .query(({ ctx, input }) => receiptService.list(ctx.user.orgId, input)),
});
