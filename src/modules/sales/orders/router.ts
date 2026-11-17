import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { idsSchema } from '@/shared/listing';
import { OrderService } from './service';

const orderService = new OrderService();

const orderLineSchema = z.object({
  productId: z.string(),
  quantity: z.number().min(0.01),
  unitPrice: z.number().min(0).optional(),
  discount: z.number().min(0).max(100).optional(),
});

const orderStatusSchema = z.enum([
  'DRAFT',
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED',
]);

export const ordersRouter = createTRPCRouter({
  create: permissionProcedure('sales.orders.create')
    .input(
      z.object({
        customerId: z.string(),
        // Omitted: the organization's default warehouse.
        warehouseId: z.string().min(1).optional(),
        currency: z.string().optional(),
        taxRate: z.number().min(0).max(100).optional(),
        notes: z.string().optional(),
        lines: z.array(orderLineSchema).min(1, 'At least one line is required'),
      }).strict()
    )
    .mutation(async ({ ctx, input }) => {
      return orderService.create(ctx.user.orgId, input, ctx.user.id);
    }),

  createFromQuote: permissionProcedure('sales.orders.create')
    .input(z.object({ quoteId: z.string(), warehouseId: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      return orderService.createFromQuote(ctx.user.orgId, input.quoteId, input.warehouseId, ctx.user.id);
    }),

  getById: permissionProcedure('sales.orders.read')
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return orderService.getById(ctx.user.orgId, input.id);
    }),

  getByNumber: permissionProcedure('sales.orders.read')
    .input(z.object({ orderNumber: z.string() }))
    .query(async ({ ctx, input }) => {
      return orderService.getByNumber(ctx.user.orgId, input.orderNumber);
    }),

  list: permissionProcedure('sales.orders.read')
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        status: orderStatusSchema.optional(),
        statuses: z.array(orderStatusSchema).max(6).optional(),
        customerId: z.string().optional(),
        search: z.string().optional(),
        ids: idsSchema,
      })
    )
    .query(async ({ ctx, input }) => {
      return orderService.list(ctx.user.orgId, {
        page: input.page,
        pageSize: input.pageSize,
        status: input.status,
        statuses: input.statuses,
        customerId: input.customerId,
        search: input.search,
        ids: input.ids,
      });
    }),

  updateStatus: permissionProcedure('sales.orders.update')
    .input(
      z.object({
        id: z.string(),
        status: orderStatusSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      return orderService.updateStatus(ctx.user.orgId, input.id, input.status, ctx.user.id);
    }),

  reverseShipment: permissionProcedure('sales.orders.update')
    .input(
      z.object({
        id: z.string().min(1),
        reason: z.string().trim().min(1).max(2_000),
      }).strict()
    )
    .mutation(async ({ ctx, input }) => {
      return orderService.reverseShipment(
        ctx.user.orgId,
        input.id,
        input.reason,
        ctx.user.id
      );
    }),

  updateLines: permissionProcedure('sales.orders.update')
    .input(
      z.object({
        id: z.string(),
        lines: z.array(orderLineSchema).min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return orderService.updateLines(ctx.user.orgId, input.id, input.lines, ctx.user.id);
    }),

  update: permissionProcedure('sales.orders.update')
    .input(
      z.object({
        id: z.string(),
        customerId: z.string().min(1).optional(),
        warehouseId: z.string().nullable().optional(),
        taxRate: z.number().min(0).max(100).optional(),
        notes: z.string().nullable().optional(),
        lines: z.array(orderLineSchema).min(1).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return orderService.update(ctx.user.orgId, id, data, ctx.user.id);
    }),
});
