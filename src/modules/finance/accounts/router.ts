import { z } from 'zod';
import { createTRPCRouter, protectedProcedure } from '@/server/trpc/trpc';
import { AccountService } from './service';

const accountService = new AccountService();

const accountTypeSchema = z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']);

export const accountsRouter = createTRPCRouter({
  create: protectedProcedure
    .input(
      z.object({
        code: z.string().min(1, 'Code is required'),
        name: z.string().min(1, 'Name is required'),
        type: accountTypeSchema,
        parentId: z.string().optional(),
        description: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return accountService.create(ctx.user.orgId, input);
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return accountService.getById(ctx.user.orgId, input.id);
    }),

  getByCode: protectedProcedure
    .input(z.object({ code: z.string() }))
    .query(async ({ ctx, input }) => {
      return accountService.getByCode(ctx.user.orgId, input.code);
    }),

  list: protectedProcedure
    .input(
      z.object({
        type: accountTypeSchema.optional(),
        isActive: z.boolean().optional(),
        topLevelOnly: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return accountService.list(ctx.user.orgId, input);
    }),

  getTree: protectedProcedure.query(async ({ ctx }) => {
    return accountService.getTree(ctx.user.orgId);
  }),

  update: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        description: z.string().nullable().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return accountService.update(ctx.user.orgId, id, data);
    }),
});
