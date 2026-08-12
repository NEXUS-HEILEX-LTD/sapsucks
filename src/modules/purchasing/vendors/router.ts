import { z } from 'zod';
import { createTRPCRouter, protectedProcedure } from '@/server/trpc/trpc';
import { VendorService } from './service';

const vendorService = new VendorService();

const addressSchema = z.object({
  street: z.string(),
  city: z.string(),
  state: z.string(),
  zip: z.string(),
  country: z.string(),
});

export const vendorsRouter = createTRPCRouter({
  create: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1, 'Name is required'),
        code: z.string().min(1, 'Code is required'),
        email: z.string().email().optional(),
        phone: z.string().optional(),
        address: addressSchema.optional(),
        taxId: z.string().optional(),
        paymentTerms: z.number().min(0).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return vendorService.create(ctx.user.orgId, input);
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return vendorService.getById(ctx.user.orgId, input.id);
    }),

  getByCode: protectedProcedure
    .input(z.object({ code: z.string() }))
    .query(async ({ ctx, input }) => {
      return vendorService.getByCode(ctx.user.orgId, input.code);
    }),

  list: protectedProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        search: z.string().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return vendorService.list(ctx.user.orgId, input);
    }),

  update: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        email: z.string().email().nullable().optional(),
        phone: z.string().nullable().optional(),
        address: addressSchema.nullable().optional(),
        taxId: z.string().nullable().optional(),
        paymentTerms: z.number().min(0).optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return vendorService.update(ctx.user.orgId, id, data);
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return vendorService.delete(ctx.user.orgId, input.id);
    }),

  restore: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return vendorService.restore(ctx.user.orgId, input.id);
    }),
});
