import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { MAX_PAGE_SIZE } from '@/shared/listing';
import { BooksService } from './service';

const service = new BooksService();
const readProcedure = permissionProcedure('finance.books.read');

export const booksRouter = createTRPCRouter({
  status: readProcedure.query(({ ctx }) => service.status(ctx.user.orgId)),
  draftsInPeriod: readProcedure
    .input(z.object({ through: z.date() }))
    .query(({ ctx, input }) => service.draftsInPeriod(ctx.user.orgId, input.through)),
  history: readProcedure
    .input(z.object({
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
    }))
    .query(({ ctx, input }) => service.history(ctx.user.orgId, input)),
  close: permissionProcedure('finance.books.close')
    .input(z.object({ through: z.date() }))
    .mutation(({ ctx, input }) => service.close(ctx.user.orgId, ctx.user.id, input.through)),
  // Not a finance.* permission: an accountant's access to finance must not include reopening.
  reopen: permissionProcedure('settings.books.reopen')
    .input(z.object({ through: z.date().nullable() }))
    .mutation(({ ctx, input }) => service.reopen(ctx.user.orgId, ctx.user.id, input.through)),
});
