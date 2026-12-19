import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { idsSchema } from '@/shared/listing';
import { CustomerService } from './service';

const customerService = new CustomerService();

const addressSchema = z.object({
  street: z.string().max(200),
  city: z.string().max(100),
  state: z.string().max(100),
  zip: z.string().max(30),
  country: z.string().max(100),
}).partial();

/** A new customer, entered in the form or imported. */
export const newCustomerSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  billingAddress: addressSchema.optional(),
  shippingAddress: addressSchema.optional(),
  taxId: z.string().optional(),
  notes: z.string().optional(),
  priceListId: z.string().min(1).nullable().optional(),
});

export const customersRouter = createTRPCRouter({
  create: permissionProcedure('sales.customers.create')
    .input(newCustomerSchema)
    .mutation(async ({ ctx, input }) => {
      return customerService.create(ctx.user.orgId, input, ctx.user.id);
    }),

  getById: permissionProcedure('sales.customers.read')
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return customerService.getById(ctx.user.orgId, input.id);
    }),

  list: permissionProcedure('sales.customers.read')
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        search: z.string().optional(),
        isActive: z.boolean().optional(),
        ids: idsSchema,
      })
    )
    .query(async ({ ctx, input }) => {
      return customerService.list(ctx.user.orgId, {
        page: input.page,
        pageSize: input.pageSize,
        search: input.search,
        isActive: input.isActive,
        ids: input.ids,
      });
    }),

  update: permissionProcedure('sales.customers.update')
    .input(
      z.object({
        id: z.string(),
        name: z.string().min(1).optional(),
        // null clears an optional field; omitting it leaves it unchanged.
        email: z.string().email().nullable().optional(),
        phone: z.string().nullable().optional(),
        billingAddress: addressSchema.nullable().optional(),
        shippingAddress: addressSchema.nullable().optional(),
        taxId: z.string().nullable().optional(),
        notes: z.string().nullable().optional(),
        priceListId: z.string().min(1).nullable().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return customerService.update(ctx.user.orgId, id, data, ctx.user.id);
    }),

  delete: permissionProcedure('sales.customers.delete')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await customerService.delete(ctx.user.orgId, input.id, ctx.user.id);
      return { success: true };
    }),

  restore: permissionProcedure('sales.customers.update')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await customerService.restore(ctx.user.orgId, input.id, ctx.user.id);
      return { success: true };
    }),
});
