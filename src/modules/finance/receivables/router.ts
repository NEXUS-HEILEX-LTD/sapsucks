import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { ReceivablesService } from './service';

const service = new ReceivablesService();

export const receivablesRouter = createTRPCRouter({
  list: permissionProcedure('finance.receivables.read')
    .input(z.object({
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(1).max(100).default(20),
      customerId: z.string().optional(),
      overdue: z.boolean().optional(),
    }))
    .query(({ ctx, input }) => service.list(ctx.user.orgId, input)),
  aging: permissionProcedure('finance.receivables.read')
    .input(z.object({ asOf: z.date().optional() }).default({}))
    .query(({ ctx, input }) => service.aging(ctx.user.orgId, input.asOf)),
});
