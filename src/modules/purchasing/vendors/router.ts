import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { idsSchema } from '@/shared/listing';
import { VendorService } from './service';

const vendorService = new VendorService();

const addressSchema = z.object({
  street: z.string().max(200),
  city: z.string().max(100),
  state: z.string().max(100),
  zip: z.string().max(30),
  country: z.string().max(100),
}).partial();

/** A new vendor, entered in the form or imported. */
export const newVendorSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  code: z.string().min(1, 'Code is required'),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  address: addressSchema.optional(),
  taxId: z.string().optional(),
  paymentTerms: z.string().max(100).optional(),
  notes: z.string().max(2_000).optional(),
});

export const vendorsRouter = createTRPCRouter({
  create: permissionProcedure('purchasing.vendors.create')
    .input(newVendorSchema)
    .mutation(async ({ ctx, input }) => {
      return vendorService.create(ctx.user.orgId, input, ctx.user.id);
    }),

  getById: permissionProcedure('purchasing.vendors.read')
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return vendorService.getById(ctx.user.orgId, input.id);
    }),

  getByCode: permissionProcedure('purchasing.vendors.read')
    .input(z.object({ code: z.string() }))
    .query(async ({ ctx, input }) => {
      return vendorService.getByCode(ctx.user.orgId, input.code);
    }),

  list: permissionProcedure('purchasing.vendors.read')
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
      return vendorService.list(ctx.user.orgId, input);
    }),

  update: permissionProcedure('purchasing.vendors.update')
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        email: z.string().email().nullable().optional(),
        phone: z.string().nullable().optional(),
        address: addressSchema.nullable().optional(),
        taxId: z.string().nullable().optional(),
        paymentTerms: z.string().max(100).nullable().optional(),
        notes: z.string().max(2_000).nullable().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return vendorService.update(ctx.user.orgId, id, data, ctx.user.id);
    }),

  delete: permissionProcedure('purchasing.vendors.delete')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return vendorService.delete(ctx.user.orgId, input.id, ctx.user.id);
    }),

  restore: permissionProcedure('purchasing.vendors.update')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return vendorService.restore(ctx.user.orgId, input.id, ctx.user.id);
    }),
});
