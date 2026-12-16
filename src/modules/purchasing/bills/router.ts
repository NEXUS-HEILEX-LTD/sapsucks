import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { idsSchema, searchSchema } from '@/shared/listing';
import { BillService } from './service';

const billService = new BillService();

const billStatusSchema = z.enum([
  'DRAFT',
  'RECEIVED',
  'PARTIAL',
  'PAID',
  'OVERDUE',
  'CANCELLED',
]);

export const billsRouter = createTRPCRouter({
  create: permissionProcedure('purchasing.bills.create')
    .input(
      z.object({
        vendorId: z.string().min(1),
        orderId: z.string().min(1),
        billNumber: z.string().min(1).max(100),
        issueDate: z.date().optional(),
        dueDate: z.date(),
        currency: z.string().length(3).optional(),
        taxRate: z.number().finite().min(0).max(100).optional(),
        notes: z.string().max(2_000).optional(),
        lines: z
          .array(
            z.object({
              orderLineId: z.string().min(1),
              quantity: z.number().finite().positive(),
              unitCost: z.number().finite().min(0),
            })
          )
          .min(1),
      })
    )
    .mutation(({ ctx, input }) => billService.create(ctx.user.orgId, input, ctx.user.id)),

  getById: permissionProcedure('purchasing.bills.read')
    .input(z.object({ id: z.string().min(1) }))
    .query(({ ctx, input }) => billService.getById(ctx.user.orgId, input.id)),

  getByNumber: permissionProcedure('purchasing.bills.read')
    .input(z.object({ vendorId: z.string().min(1), billNumber: z.string().min(1) }))
    .query(({ ctx, input }) =>
      billService.getByNumber(ctx.user.orgId, input.vendorId, input.billNumber)
    ),

  list: permissionProcedure('purchasing.bills.read')
    .input(
      z.object({
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(1).max(100).default(20),
        status: billStatusSchema.optional(),
        statuses: z.array(billStatusSchema).max(6).optional(),
        vendorId: z.string().optional(),
        search: searchSchema,
        ids: idsSchema,
        sort: z.enum(['newest', 'dueDate']).optional(),
      })
    )
    .query(({ ctx, input }) => billService.list(ctx.user.orgId, input)),

  updateStatus: permissionProcedure('purchasing.bills.update')
    .input(z.object({ id: z.string().min(1), status: billStatusSchema }))
    .mutation(({ ctx, input }) =>
      billService.updateStatus(ctx.user.orgId, input.id, input.status, ctx.user.id)
    ),
});
