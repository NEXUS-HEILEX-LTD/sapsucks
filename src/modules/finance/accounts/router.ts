import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { pagedListInput } from '@/shared/listing';
import { AccountService } from './service';

const accountService = new AccountService();

const accountTypeSchema = z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']);

export const accountsRouter = createTRPCRouter({
  create: permissionProcedure('finance.accounts.create')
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
      return accountService.create(ctx.user.orgId, input, ctx.user.id);
    }),

  getById: permissionProcedure('finance.accounts.read')
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return accountService.getById(ctx.user.orgId, input.id);
    }),

  getByCode: permissionProcedure('finance.accounts.read')
    .input(z.object({ code: z.string() }))
    .query(async ({ ctx, input }) => {
      return accountService.getByCode(ctx.user.orgId, input.code);
    }),

  list: permissionProcedure('finance.accounts.read')
    .input(
      z.object({
        type: accountTypeSchema.optional(),
        isActive: z.boolean().optional(),
        topLevelOnly: z.boolean().optional(),
        codePrefix: z.string().trim().max(20).optional(),
        ...pagedListInput,
      })
    )
    .query(async ({ ctx, input }) => {
      return accountService.list(ctx.user.orgId, input);
    }),

  getTree: permissionProcedure('finance.accounts.read').query(async ({ ctx }) => {
    return accountService.getTree(ctx.user.orgId);
  }),

  update: permissionProcedure('finance.accounts.update')
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        description: z.string().nullable().optional(),
        parentId: z.string().nullable().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return accountService.update(ctx.user.orgId, id, data, ctx.user.id);
    }),
});
