import { z } from 'zod';
import { createTRPCRouter, protectedProcedure } from '@/server/trpc/trpc';
import { CustomerService } from './service';

const customerService = new CustomerService();

const addressSchema = z.object({
  street: z.string(),
  city: z.string(),
  state: z.string(),
  zip: z.string(),
  country: z.string(),
});

export const customersRouter = createTRPCRouter({
  create: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1, 'Name is required'),
        email: z.string().email().optional(),
        phone: z.string().optional(),
        billingAddress: addressSchema.optional(),
        shippingAddress: addressSchema.optional(),
        taxId: z.string().optional(),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return customerService.create(ctx.user.orgId, input);
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return customerService.getById(ctx.user.orgId, input.id);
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
      return customerService.list(ctx.user.orgId, {
        page: input.page,
        pageSize: input.pageSize,
        search: input.search,
        isActive: input.isActive,
      });
    }),

  update: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().min(1).optional(),
        email: z.string().email().optional(),
        phone: z.string().optional(),
        billingAddress: addressSchema.optional(),
        shippingAddress: addressSchema.optional(),
        taxId: z.string().optional(),
        notes: z.string().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return customerService.update(ctx.user.orgId, id, data);
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await customerService.delete(ctx.user.orgId, input.id);
      return { success: true };
    }),

  restore: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await customerService.restore(ctx.user.orgId, input.id);
      return { success: true };
    }),
});
