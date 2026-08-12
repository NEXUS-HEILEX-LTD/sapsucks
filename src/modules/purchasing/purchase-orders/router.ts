import { z } from 'zod';
import { createTRPCRouter, protectedProcedure } from '@/server/trpc/trpc';
import { PurchaseOrderService } from './service';

const poService = new PurchaseOrderService();

const poLineSchema = z.object({
  productId: z.string(),
  quantity: z.number().min(0.01),
  unitPrice: z.number().min(0),
});

const poStatusSchema = z.enum([
  'DRAFT',
  'PENDING',
  'SENT',
  'PARTIAL',
  'RECEIVED',
  'CANCELLED',
]);

export const purchaseOrdersRouter = createTRPCRouter({
  create: protectedProcedure
    .input(
      z.object({
        vendorId: z.string(),
        warehouseId: z.string(),
        expectedDate: z.date().optional(),
        currency: z.string().optional(),
        taxRate: z.number().min(0).max(100).optional(),
        notes: z.string().optional(),
        lines: z.array(poLineSchema).min(1, 'At least one line is required'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return poService.create(ctx.user.orgId, input);
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return poService.getById(ctx.user.orgId, input.id);
    }),

  getByNumber: protectedProcedure
    .input(z.object({ poNumber: z.string() }))
    .query(async ({ ctx, input }) => {
      return poService.getByNumber(ctx.user.orgId, input.poNumber);
    }),

  list: protectedProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        status: poStatusSchema.optional(),
        vendorId: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return poService.list(ctx.user.orgId, input);
    }),

  updateStatus: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        status: poStatusSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      return poService.updateStatus(ctx.user.orgId, input.id, input.status);
    }),

  receive: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        lines: z.array(
          z.object({
            lineId: z.string(),
            quantity: z.number().min(0.01),
          })
        ),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return poService.receive(ctx.user.orgId, id, data);
    }),

  cancel: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return poService.cancel(ctx.user.orgId, input.id);
    }),
});
