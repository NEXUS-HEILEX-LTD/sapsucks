import { z } from 'zod';
import { createTRPCRouter, protectedProcedure } from '@/server/trpc/trpc';
import { InvoiceService } from './service';

const invoiceService = new InvoiceService();

const invoiceLineSchema = z.object({
  productId: z.string(),
  quantity: z.number().min(0.01),
  unitPrice: z.number().min(0),
  discount: z.number().min(0).max(100).optional(),
});

const invoiceStatusSchema = z.enum([
  'DRAFT',
  'SENT',
  'PARTIAL',
  'PAID',
  'OVERDUE',
  'CANCELLED',
]);

export const invoicesRouter = createTRPCRouter({
  create: protectedProcedure
    .input(
      z.object({
        customerId: z.string(),
        orderId: z.string().optional(),
        dueDate: z.date(),
        currency: z.string().optional(),
        notes: z.string().optional(),
        lines: z.array(invoiceLineSchema).min(1, 'At least one line is required'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return invoiceService.create(ctx.user.orgId, input);
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return invoiceService.getById(ctx.user.orgId, input.id);
    }),

  getByNumber: protectedProcedure
    .input(z.object({ invoiceNumber: z.string() }))
    .query(async ({ ctx, input }) => {
      return invoiceService.getByNumber(ctx.user.orgId, input.invoiceNumber);
    }),

  list: protectedProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        status: invoiceStatusSchema.optional(),
        customerId: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return invoiceService.list(ctx.user.orgId, {
        page: input.page,
        pageSize: input.pageSize,
        status: input.status,
        customerId: input.customerId,
      });
    }),

  updateStatus: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        status: invoiceStatusSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      return invoiceService.updateStatus(ctx.user.orgId, input.id, input.status);
    }),

  recordPayment: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        amount: z.number().min(0.01, 'Amount must be positive'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return invoiceService.recordPayment(ctx.user.orgId, input.id, input.amount);
    }),

  update: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        dueDate: z.date().optional(),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return invoiceService.update(ctx.user.orgId, id, data);
    }),
});
