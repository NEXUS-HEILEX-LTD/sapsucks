import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { idsSchema, searchSchema } from '@/shared/listing';
import { PurchaseOrderService } from './service';

const poService = new PurchaseOrderService();

const poLineSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().finite().positive(),
  unitCost: z.number().finite().min(0),
});

const poStatusSchema = z.enum([
  'DRAFT',
  'PENDING',
  'APPROVED',
  'SENT',
  'PARTIAL',
  'RECEIVED',
  'CANCELLED',
]);

const manualPOStatusSchema = z.enum([
  'DRAFT',
  'PENDING',
  'APPROVED',
  'SENT',
  'CANCELLED',
]);

export const purchaseOrdersRouter = createTRPCRouter({
  create: permissionProcedure('purchasing.purchase-orders.create')
    .input(
      z.object({
        vendorId: z.string().min(1),
        // Omitted: the organization's default warehouse.
        warehouseId: z.string().min(1).optional(),
        expectedDate: z.date().optional(),
        currency: z.string().length(3).optional(),
        taxRate: z.number().finite().min(0).max(100).optional(),
        notes: z.string().max(2_000).optional(),
        lines: z.array(poLineSchema).min(1, 'At least one line is required'),
      })
    )
    .mutation(({ ctx, input }) => poService.create(ctx.user.orgId, input, ctx.user.id)),

  getById: permissionProcedure('purchasing.purchase-orders.read')
    .input(z.object({ id: z.string().min(1) }))
    .query(({ ctx, input }) => poService.getById(ctx.user.orgId, input.id)),

  getByNumber: permissionProcedure('purchasing.purchase-orders.read')
    .input(z.object({ orderNumber: z.string().min(1) }))
    .query(({ ctx, input }) =>
      poService.getByNumber(ctx.user.orgId, input.orderNumber)
    ),

  list: permissionProcedure('purchasing.purchase-orders.read')
    .input(
      z.object({
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(1).max(100).default(20),
        status: poStatusSchema.optional(),
        statuses: z.array(poStatusSchema).max(7).optional(),
        vendorId: z.string().optional(),
        warehouseId: z.string().optional(),
        search: searchSchema,
        ids: idsSchema,
      })
    )
    .query(({ ctx, input }) => poService.list(ctx.user.orgId, input)),

  updateStatus: permissionProcedure('purchasing.purchase-orders.update')
    .input(z.object({ id: z.string().min(1), status: manualPOStatusSchema }))
    .mutation(({ ctx, input }) =>
      poService.updateStatus(ctx.user.orgId, input.id, input.status, ctx.user.id)
    ),

  receive: permissionProcedure('purchasing.receipts.create')
    .input(
      z.object({
        id: z.string().min(1),
        warehouseId: z.string().min(1).optional(),
        receivedAt: z.date().optional(),
        lines: z
          .array(
            z.object({
              lineId: z.string().min(1),
              quantity: z.number().finite().positive(),
            })
          )
          .min(1),
        notes: z.string().max(2_000).optional(),
      })
    )
    .mutation(({ ctx, input }) => {
      const { id, ...data } = input;
      return poService.receive(ctx.user.orgId, ctx.user.id, id, data);
    }),

  update: permissionProcedure('purchasing.purchase-orders.update')
    .input(
      z.object({
        id: z.string().min(1),
        vendorId: z.string().min(1).optional(),
        warehouseId: z.string().min(1).optional(),
        expectedDate: z.date().nullable().optional(),
        taxRate: z.number().finite().min(0).max(100).optional(),
        notes: z.string().max(2_000).nullable().optional(),
        lines: z.array(poLineSchema).min(1).optional(),
      })
    )
    .mutation(({ ctx, input }) => {
      const { id, ...data } = input;
      return poService.update(ctx.user.orgId, id, data, ctx.user.id);
    }),

  delete: permissionProcedure('purchasing.purchase-orders.delete')
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      await poService.delete(ctx.user.orgId, input.id, ctx.user.id);
      return { success: true };
    }),

  cancel: permissionProcedure('purchasing.purchase-orders.update')
    .input(z.object({ id: z.string().min(1) }))
    .mutation(({ ctx, input }) => poService.cancel(ctx.user.orgId, input.id, ctx.user.id)),
});
