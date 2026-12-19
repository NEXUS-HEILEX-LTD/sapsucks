import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { pagedListInput } from '@/shared/listing';
import { CreditNoteService } from './service';

const service = new CreditNoteService();

const creditedLine = z.object({
  invoiceLineId: z.string().min(1),
  quantity: z.number().positive(),
  // Omitted: the invoiced price.
  unitPrice: z.number().min(0).optional(),
}).strict();
const MAX_LINES = 1_000;

// Whoever can read invoices can read what corrects them.
export const creditNotesRouter = createTRPCRouter({
  creditable: permissionProcedure('sales.invoices.credit')
    .input(z.object({ invoiceId: z.string() }))
    .query(({ ctx, input }) => service.creditable(ctx.user.orgId, input.invoiceId)),

  preview: permissionProcedure('sales.invoices.credit')
    .input(z.object({ invoiceId: z.string(), lines: z.array(creditedLine).min(1).max(MAX_LINES) }))
    .query(({ ctx, input }) => service.preview(ctx.user.orgId, input.invoiceId, input.lines)),

  create: permissionProcedure('sales.invoices.credit')
    .input(
      z.object({
        invoiceId: z.string(),
        date: z.date().optional(),
        reason: z.string().trim().min(1, 'Enter a reason').max(2_000),
        lines: z.array(creditedLine.extend({
          // Where the goods came back to; omitted if they didn't come back.
          warehouseId: z.string().min(1).optional(),
        })).min(1, 'Credit at least one line').max(MAX_LINES),
      }).strict()
    )
    .mutation(({ ctx, input }) => service.create(ctx.user.orgId, input, ctx.user.id)),

  cancel: permissionProcedure('sales.invoices.credit')
    .input(z.object({ id: z.string(), reason: z.string().trim().min(1, 'Enter a reason').max(2_000) }).strict())
    .mutation(({ ctx, input }) => service.cancel(ctx.user.orgId, input.id, input.reason, ctx.user.id)),

  getById: permissionProcedure('sales.invoices.read')
    .input(z.object({ id: z.string() }))
    .query(({ ctx, input }) => service.getById(ctx.user.orgId, input.id)),

  getByNumber: permissionProcedure('sales.invoices.read')
    .input(z.object({ creditNoteNumber: z.string() }))
    .query(({ ctx, input }) => service.getByNumber(ctx.user.orgId, input.creditNoteNumber)),

  list: permissionProcedure('sales.invoices.read')
    .input(
      z.object({
        ...pagedListInput,
        status: z.enum(['ISSUED', 'CANCELLED']).optional(),
        customerId: z.string().optional(),
        invoiceId: z.string().optional(),
      })
    )
    .query(({ ctx, input }) => service.list(ctx.user.orgId, input)),
});
