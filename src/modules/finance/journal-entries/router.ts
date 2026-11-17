import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { JournalEntryService } from './service';

const journalEntryService = new JournalEntryService();

const journalLineSchema = z.object({
  accountId: z.string(),
  debit: z.number().finite().min(0).multipleOf(0.01).default(0),
  credit: z.number().finite().min(0).multipleOf(0.01).default(0),
  description: z.string().optional(),
}).refine((line) => (line.debit > 0) !== (line.credit > 0), {
  message: 'Enter either a debit or a credit on each line',
});

const journalStatusSchema = z.enum(['DRAFT', 'POSTED', 'REVERSED']);

export const journalEntriesRouter = createTRPCRouter({
  create: permissionProcedure('finance.journals.create')
    .input(
      z.object({
        date: z.date(),
        description: z.string().min(1, 'Description is required'),
        referenceType: z.string().optional(),
        referenceId: z.string().optional(),
        lines: z.array(journalLineSchema).min(2, 'At least two lines required'),
      }).superRefine((input, context) => {
        if (Boolean(input.referenceType) !== Boolean(input.referenceId)) {
          context.addIssue({
            code: 'custom',
            path: ['referenceId'],
            message: 'Reference type and reference ID must be provided together',
          });
        }
      })
    )
    .mutation(async ({ ctx, input }) => {
      return journalEntryService.create(ctx.user.orgId, ctx.user.id, input);
    }),

  getById: permissionProcedure('finance.journals.read')
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return journalEntryService.getById(ctx.user.orgId, input.id);
    }),

  getByNumber: permissionProcedure('finance.journals.read')
    .input(z.object({ journalNumber: z.string() }))
    .query(async ({ ctx, input }) => {
      return journalEntryService.getByNumber(ctx.user.orgId, input.journalNumber);
    }),

  list: permissionProcedure('finance.journals.read')
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        status: journalStatusSchema.optional(),
        accountId: z.string().optional(),
        fromDate: z.date().optional(),
        toDate: z.date().optional(),
        search: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return journalEntryService.list(ctx.user.orgId, input);
    }),

  update: permissionProcedure('finance.journals.update')
    .input(
      z.object({
        id: z.string(),
        date: z.date().optional(),
        description: z.string().min(1).optional(),
        referenceType: z.string().nullable().optional(),
        referenceId: z.string().nullable().optional(),
        lines: z.array(journalLineSchema).min(2, 'At least two lines required').optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return journalEntryService.update(ctx.user.orgId, id, ctx.user.id, data);
    }),

  delete: permissionProcedure('finance.journals.delete')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await journalEntryService.delete(ctx.user.orgId, input.id, ctx.user.id);
      return { success: true };
    }),

  post: permissionProcedure('finance.journals.post')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return journalEntryService.post(ctx.user.orgId, input.id, ctx.user.id);
    }),

  reverse: permissionProcedure('finance.journals.reverse')
    .input(
      z.object({
        id: z.string(),
        reason: z.string().min(1, 'Reversal reason is required'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return journalEntryService.reverse(ctx.user.orgId, input.id, input.reason, ctx.user.id);
    }),
});
