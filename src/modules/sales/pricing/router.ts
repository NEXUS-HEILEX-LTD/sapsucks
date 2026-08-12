import { z } from 'zod';
import { createTRPCRouter, protectedProcedure } from '@/server/trpc/trpc';
import { PricingService } from './service';

const pricingService = new PricingService();

const priceListsRouter = createTRPCRouter({
  create: protectedProcedure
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
      return pricingService.createPriceList(ctx.user.orgId, input);
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return pricingService.getPriceListById(ctx.user.orgId, input.id);
    }),

  list: protectedProcedure
    .input(
      z.object({
        isActive: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return pricingService.listPriceLists(ctx.user.orgId, input);
    }),

  getDefault: protectedProcedure.query(async ({ ctx }) => {
    return pricingService.getDefaultPriceList(ctx.user.orgId);
  }),

  update: protectedProcedure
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
      return pricingService.updatePriceList(ctx.user.orgId, id, data);
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await pricingService.deletePriceList(ctx.user.orgId, input.id);
      return { success: true };
    }),
});

const pricesRouter = createTRPCRouter({
  set: protectedProcedure
    .input(
      z.object({
        priceListId: z.string(),
        productId: z.string(),
        unitPrice: z.number().min(0),
        minQuantity: z.number().min(1).default(1),
      })
    )
    .mutation(async ({ input }) => {
      return pricingService.setPrice(input.priceListId, input.productId, {
        unitPrice: input.unitPrice,
        minQuantity: input.minQuantity,
      });
    }),

  get: protectedProcedure
    .input(
      z.object({
        priceListId: z.string(),
        productId: z.string(),
        quantity: z.number().min(1).default(1),
      })
    )
    .query(async ({ input }) => {
      return pricingService.getPrice(
        input.priceListId,
        input.productId,
        input.quantity
      );
    }),

  forProduct: protectedProcedure
    .input(z.object({ productId: z.string() }))
    .query(async ({ ctx, input }) => {
      return pricingService.getPricesForProduct(ctx.user.orgId, input.productId);
    }),

  remove: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      await pricingService.removePrice(input.id);
      return { success: true };
    }),

  bulkSet: protectedProcedure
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
    .mutation(async ({ input }) => {
      const results = await pricingService.bulkSetPrices(
        input.priceListId,
        input.prices
      );
      return { success: true, count: results.length };
    }),
});

export const pricingRouter = createTRPCRouter({
  priceLists: priceListsRouter,
  prices: pricesRouter,
});
