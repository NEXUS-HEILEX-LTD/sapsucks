import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { QuoteService } from './service';

const quoteService = new QuoteService();

const quoteLineSchema = z.object({
  productId: z.string(),
  quantity: z.number().min(0.01),
  unitPrice: z.number().min(0).optional(),
  discount: z.number().min(0).max(100).optional(),
});

const quoteStatusSchema = z.enum([
  'DRAFT',
  'SENT',
  'ACCEPTED',
  'REJECTED',
  'EXPIRED',
  'CONVERTED',
]);

// CONVERTED is set only by converting the quote into an order (sales.orders.createFromQuote).
const quoteStatusChangeSchema = quoteStatusSchema.exclude(['CONVERTED']);

export const quotesRouter = createTRPCRouter({
  create: permissionProcedure('sales.quotes.create')
    .input(
      z.object({
        customerId: z.string(),
        currency: z.string().optional(),
        validUntil: z.date().optional(),
        taxRate: z.number().min(0).max(100).optional(),
        notes: z.string().optional(),
        lines: z.array(quoteLineSchema).min(1, 'At least one line is required'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return quoteService.create(ctx.user.orgId, input, ctx.user.id);
    }),

  getById: permissionProcedure('sales.quotes.read')
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return quoteService.getById(ctx.user.orgId, input.id);
    }),

  getByNumber: permissionProcedure('sales.quotes.read')
    .input(z.object({ quoteNumber: z.string() }))
    .query(async ({ ctx, input }) => {
      return quoteService.getByNumber(ctx.user.orgId, input.quoteNumber);
    }),

  list: permissionProcedure('sales.quotes.read')
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        status: quoteStatusSchema.optional(),
        customerId: z.string().optional(),
        search: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return quoteService.list(ctx.user.orgId, {
        page: input.page,
        pageSize: input.pageSize,
        status: input.status,
        customerId: input.customerId,
        search: input.search,
      });
    }),

  updateStatus: permissionProcedure('sales.quotes.update')
    .input(
      z.object({
        id: z.string(),
        status: quoteStatusChangeSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      return quoteService.updateStatus(ctx.user.orgId, input.id, input.status, ctx.user.id);
    }),

  updateLines: permissionProcedure('sales.quotes.update')
    .input(
      z.object({
        id: z.string(),
        lines: z.array(quoteLineSchema).min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return quoteService.updateLines(ctx.user.orgId, input.id, input.lines, ctx.user.id);
    }),

  update: permissionProcedure('sales.quotes.update')
    .input(
      z.object({
        id: z.string(),
        customerId: z.string().min(1).optional(),
        validUntil: z.date().nullable().optional(),
        notes: z.string().nullable().optional(),
        taxRate: z.number().min(0).max(100).optional(),
        lines: z.array(quoteLineSchema).min(1).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return quoteService.update(ctx.user.orgId, id, data, ctx.user.id);
    }),
});
