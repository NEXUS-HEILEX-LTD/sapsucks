import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { pagedListInput } from '@/shared/listing';
import { WarehouseService } from './service';

const warehouseService = new WarehouseService();

const addressSchema = z.object({
  street: z.string().max(200),
  city: z.string().max(100),
  state: z.string().max(100),
  zip: z.string().max(30),
  country: z.string().max(100),
}).partial();

export const warehousesRouter = createTRPCRouter({
  create: permissionProcedure('inventory.warehouses.create')
    .input(
      z.object({
        name: z.string().min(1, 'Name is required'),
        code: z.string().min(1, 'Code is required'),
        address: addressSchema.optional(),
        isDefault: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return warehouseService.create(ctx.user.orgId, input, ctx.user.id);
    }),

  getById: permissionProcedure('inventory.warehouses.read')
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return warehouseService.getById(ctx.user.orgId, input.id);
    }),

  getByCode: permissionProcedure('inventory.warehouses.read')
    .input(z.object({ code: z.string() }))
    .query(async ({ ctx, input }) => {
      return warehouseService.getByCode(ctx.user.orgId, input.code);
    }),

  getDefault: permissionProcedure('inventory.warehouses.read').query(async ({ ctx }) => {
    return warehouseService.getDefault(ctx.user.orgId);
  }),

  list: permissionProcedure('inventory.warehouses.read')
    .input(
      z.object({
        isActive: z.boolean().optional(),
        ...pagedListInput,
      })
    )
    .query(async ({ ctx, input }) => {
      return warehouseService.list(ctx.user.orgId, input);
    }),

  update: permissionProcedure('inventory.warehouses.update')
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        address: addressSchema.nullable().optional(),
        isDefault: z.boolean().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return warehouseService.update(ctx.user.orgId, id, data, ctx.user.id);
    }),

  delete: permissionProcedure('inventory.warehouses.delete')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return warehouseService.delete(ctx.user.orgId, input.id, ctx.user.id);
    }),

  restore: permissionProcedure('inventory.warehouses.update')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return warehouseService.restore(ctx.user.orgId, input.id, ctx.user.id);
    }),
});
