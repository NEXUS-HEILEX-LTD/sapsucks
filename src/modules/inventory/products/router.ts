import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { idsSchema } from '@/shared/listing';
import { ProductService } from './service';

const productService = new ProductService();

/** A new product, entered in the form or imported. */
export const newProductSchema = z.object({
  sku: z.string().min(1, 'SKU is required'),
  name: z.string().min(1, 'Name is required'),
  description: z.string().optional(),
  unit: z.string().optional(),
  cost: z.number().min(0).optional(),
  reorderLevel: z.number().finite().min(0).nullable().optional(),
  category: z.string().optional(),
});

export const productsRouter = createTRPCRouter({
  create: permissionProcedure('inventory.products.create')
    .input(newProductSchema)
    .mutation(async ({ ctx, input }) => {
      return productService.create(ctx.user.orgId, input, ctx.user.id);
    }),

  getById: permissionProcedure('inventory.products.read')
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return productService.getById(ctx.user.orgId, input.id);
    }),

  getBySku: permissionProcedure('inventory.products.read')
    .input(z.object({ sku: z.string() }))
    .query(async ({ ctx, input }) => {
      return productService.getBySku(ctx.user.orgId, input.sku);
    }),

  list: permissionProcedure('inventory.products.read')
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        search: z.string().optional(),
        category: z.string().optional(),
        isActive: z.boolean().optional(),
        ids: idsSchema,
      })
    )
    .query(async ({ ctx, input }) => {
      return productService.list(ctx.user.orgId, {
        page: input.page,
        pageSize: input.pageSize,
        search: input.search,
        category: input.category,
        isActive: input.isActive,
        ids: input.ids,
      });
    }),

  update: permissionProcedure('inventory.products.update')
    .input(
      z.object({
        id: z.string(),
        name: z.string().min(1).optional(),
        // null clears an optional field; omitting it leaves the value unchanged.
        description: z.string().nullable().optional(),
        unit: z.string().optional(),
        cost: z.number().min(0).optional(),
        reorderLevel: z.number().finite().min(0).nullable().optional(),
        category: z.string().nullable().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return productService.update(ctx.user.orgId, id, data, ctx.user.id);
    }),

  delete: permissionProcedure('inventory.products.delete')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await productService.delete(ctx.user.orgId, input.id, ctx.user.id);
      return { success: true };
    }),

  restore: permissionProcedure('inventory.products.update')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await productService.restore(ctx.user.orgId, input.id, ctx.user.id);
      return { success: true };
    }),

  categories: permissionProcedure('inventory.products.read').query(async ({ ctx }) => {
    return productService.listCategories(ctx.user.orgId);
  }),
});
