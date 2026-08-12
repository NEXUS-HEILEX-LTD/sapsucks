import { z } from 'zod';
import { createTRPCRouter, protectedProcedure } from '@/server/trpc/trpc';
import { ProductService } from './service';

const productService = new ProductService();

export const productsRouter = createTRPCRouter({
  create: protectedProcedure
    .input(
      z.object({
        sku: z.string().min(1, 'SKU is required'),
        name: z.string().min(1, 'Name is required'),
        description: z.string().optional(),
        unit: z.string().optional(),
        cost: z.number().min(0).optional(),
        category: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return productService.create(ctx.user.orgId, input);
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return productService.getById(ctx.user.orgId, input.id);
    }),

  getBySku: protectedProcedure
    .input(z.object({ sku: z.string() }))
    .query(async ({ ctx, input }) => {
      return productService.getBySku(ctx.user.orgId, input.sku);
    }),

  list: protectedProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        search: z.string().optional(),
        category: z.string().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return productService.list(ctx.user.orgId, {
        page: input.page,
        pageSize: input.pageSize,
        search: input.search,
        category: input.category,
        isActive: input.isActive,
      });
    }),

  update: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        unit: z.string().optional(),
        cost: z.number().min(0).optional(),
        category: z.string().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return productService.update(ctx.user.orgId, id, data);
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await productService.delete(ctx.user.orgId, input.id);
      return { success: true };
    }),

  restore: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await productService.restore(ctx.user.orgId, input.id);
      return { success: true };
    }),

  categories: protectedProcedure.query(async ({ ctx }) => {
    return productService.listCategories(ctx.user.orgId);
  }),
});
