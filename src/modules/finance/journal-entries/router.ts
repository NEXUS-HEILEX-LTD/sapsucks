import { z } from 'zod';
import { createTRPCRouter, protectedProcedure } from '@/server/trpc/trpc';
import { JournalEntryService } from './service';

const journalEntryService = new JournalEntryService();

const journalLineSchema = z.object({
  accountId: z.string(),
  debit: z.number().min(0),
  credit: z.number().min(0),
  description: z.string().optional(),
});

const journalStatusSchema = z.enum(['DRAFT', 'POSTED', 'VOIDED']);

export const journalEntriesRouter = createTRPCRouter({
  create: protectedProcedure
    .input(
      z.object({
        date: z.date(),
        description: z.string().min(1, 'Description is required'),
        reference: z.string().optional(),
        lines: z.array(journalLineSchema).min(2, 'At least two lines required'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return journalEntryService.create(ctx.user.orgId, input);
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return journalEntryService.getById(ctx.user.orgId, input.id);
    }),

  getByNumber: protectedProcedure
    .input(z.object({ entryNumber: z.string() }))
    .query(async ({ ctx, input }) => {
      return journalEntryService.getByNumber(ctx.user.orgId, input.entryNumber);
    }),

  list: protectedProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        status: journalStatusSchema.optional(),
        fromDate: z.date().optional(),
        toDate: z.date().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return journalEntryService.list(ctx.user.orgId, input);
    }),

  post: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return journalEntryService.post(ctx.user.orgId, input.id);
    }),

  void: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        reason: z.string().min(1, 'Void reason is required'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return journalEntryService.void(ctx.user.orgId, input.id, input.reason);
    }),
});
