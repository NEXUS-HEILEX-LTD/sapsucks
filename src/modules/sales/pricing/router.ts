import { z } from 'zod';
import { anyPermissionProcedure, createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { pagedListInput } from '@/shared/listing';
import { PricingService } from './service';

const pricingService = new PricingService();

const priceListsRouter = createTRPCRouter({
  create: permissionProcedure('sales.pricing.create')
    .input(
      z.object({
        name: z.string().min(1, 'Name is required'),
        currency: z.string().optional(),
        isDefault: z.boolean().optional(),
        validFrom: z.date().optional(),
        validTo: z.date().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return pricingService.createPriceList(ctx.user.orgId, input, ctx.user.id);
    }),

  getById: permissionProcedure('sales.pricing.read')
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return pricingService.getPriceListById(ctx.user.orgId, input.id);
    }),

  // Customer maintainers pick a customer's price list, so they may list price lists too.
  list: anyPermissionProcedure(['sales.pricing.read', 'sales.customers.create', 'sales.customers.update'])
    .input(
      z.object({
        isActive: z.boolean().optional(),
        ...pagedListInput,
      })
    )
    .query(async ({ ctx, input }) => {
      return pricingService.listPriceLists(ctx.user.orgId, input);
    }),

  getDefault: permissionProcedure('sales.pricing.read').query(async ({ ctx }) => {
    return pricingService.getDefaultPriceList(ctx.user.orgId);
  }),

  update: permissionProcedure('sales.pricing.update')
    .input(
      z.object({
        id: z.string(),
        name: z.string().min(1).optional(),
        currency: z.string().optional(),
        isDefault: z.boolean().optional(),
        validFrom: z.date().nullable().optional(),
        validTo: z.date().nullable().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return pricingService.updatePriceList(ctx.user.orgId, id, data, ctx.user.id);
    }),

  delete: permissionProcedure('sales.pricing.delete')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await pricingService.deletePriceList(ctx.user.orgId, input.id, ctx.user.id);
      return { success: true };
    }),
});

const pricesRouter = createTRPCRouter({
  set: permissionProcedure('sales.pricing.update')
    .input(
      z.object({
        priceListId: z.string(),
        productId: z.string(),
        unitPrice: z.number().min(0),
        minQuantity: z.number().min(1).default(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return pricingService.setPrice(ctx.user.orgId, input.priceListId, input.productId, {
        unitPrice: input.unitPrice,
        minQuantity: input.minQuantity,
      }, ctx.user.id);
    }),

  get: permissionProcedure('sales.pricing.read')
    .input(
      z.object({
        priceListId: z.string(),
        productId: z.string(),
        quantity: z.number().min(1).default(1),
      })
    )
    .query(async ({ ctx, input }) => {
      return pricingService.getPrice(
        ctx.user.orgId,
        input.priceListId,
        input.productId,
        input.quantity
      );
    }),

  // Everyone who prices quote or order lines may look up the default list price.
  resolve: anyPermissionProcedure([
    'sales.pricing.read',
    'sales.quotes.create',
    'sales.quotes.update',
    'sales.orders.create',
    'sales.orders.update',
  ])
    .input(
      z.object({
        customerId: z.string().optional(),
        productId: z.string().min(1),
        quantity: z.number().positive().default(1),
      })
    )
    .query(async ({ ctx, input }) => {
      return pricingService.resolvePrice(ctx.user.orgId, input);
    }),

  forProduct: permissionProcedure('sales.pricing.read')
    .input(z.object({ productId: z.string() }))
    .query(async ({ ctx, input }) => {
      return pricingService.getPricesForProduct(ctx.user.orgId, input.productId);
    }),

  remove: permissionProcedure('sales.pricing.delete')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await pricingService.removePrice(ctx.user.orgId, input.id, ctx.user.id);
      return { success: true };
    }),

  bulkSet: permissionProcedure('sales.pricing.update')
    .input(
      z.object({
        priceListId: z.string(),
        prices: z.array(
          z.object({
            productId: z.string(),
            unitPrice: z.number().min(0),
            minQuantity: z.number().min(1).default(1),
          })
        ),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const results = await pricingService.bulkSetPrices(
        ctx.user.orgId,
        input.priceListId,
        input.prices,
        ctx.user.id
      );
      return { success: true, count: results.length };
    }),
});

export const pricingRouter = createTRPCRouter({
  priceLists: priceListsRouter,
  prices: pricesRouter,
});
