import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { PaymentService } from './service';

const service = new PaymentService();
const base = {
  accountId: z.string().optional(),
  amount: z.number().positive(),
  method: z.string().min(1),
  reference: z.string().optional(),
  date: z.date(),
  notes: z.string().optional(),
};

export const paymentsRouter = createTRPCRouter({
  list: permissionProcedure('finance.payments.read')
    .input(z.object({
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(1).max(100).default(20),
      type: z.enum(['CUSTOMER_PAYMENT', 'VENDOR_PAYMENT']).optional(),
      fromDate: z.date().optional(),
      toDate: z.date().optional(),
    }))
    .query(({ ctx, input }) => service.list(ctx.user.orgId, input)),
  getById: permissionProcedure('finance.payments.read')
    .input(z.object({ id: z.string() }))
    .query(({ ctx, input }) => service.getById(ctx.user.orgId, input.id)),
  createCustomer: permissionProcedure('finance.payments.create')
    .input(z.object({
      ...base,
      customerId: z.string(),
      applications: z.array(z.object({ invoiceId: z.string(), amount: z.number().positive() })).min(1),
    }))
    .mutation(({ ctx, input }) => service.createCustomer(ctx.user.orgId, input, ctx.user.id)),
  createVendor: permissionProcedure('finance.payments.create')
    .input(z.object({
      ...base,
      vendorId: z.string(),
      applications: z.array(z.object({ billId: z.string(), amount: z.number().positive() })).min(1),
    }))
    .mutation(({ ctx, input }) => service.createVendor(ctx.user.orgId, input, ctx.user.id)),
  reverse: permissionProcedure('finance.payments.reverse')
    .input(z.object({ id: z.string(), reason: z.string().min(1) }))
    .mutation(({ ctx, input }) => service.reverse(ctx.user.orgId, input.id, input.reason, ctx.user.id)),
});
