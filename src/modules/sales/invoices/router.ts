import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { idsSchema } from '@/shared/listing';
import { InvoiceService } from './service';

const invoiceService = new InvoiceService();

const invoiceLineSchema = z.object({
  productId: z.string(),
  quantity: z.number().min(0.01),
  unitPrice: z.number().min(0),
  discount: z.number().min(0).max(100).optional(),
});

const invoiceStatusSchema = z.enum([
  'DRAFT',
  'SENT',
  'PARTIAL',
  'PAID',
  'OVERDUE',
  'CANCELLED',
  'CREDITED',
]);

export const invoicesRouter = createTRPCRouter({
  create: permissionProcedure('sales.invoices.create')
    .input(
      z.object({
        customerId: z.string(),
        orderId: z.string().min(1),
        dueDate: z.date(),
        currency: z.string().optional(),
        taxRate: z.number().min(0).max(100).optional(),
        notes: z.string().optional(),
        lines: z.array(invoiceLineSchema).min(1, 'At least one line is required'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return invoiceService.create(ctx.user.orgId, input, ctx.user.id);
    }),

  createFromOrder: permissionProcedure('sales.invoices.create')
    .input(z.object({ orderId: z.string(), dueDate: z.date() }))
    .mutation(async ({ ctx, input }) => {
      return invoiceService.createFromOrder(ctx.user.orgId, input.orderId, input.dueDate, ctx.user.id);
    }),

  getById: permissionProcedure('sales.invoices.read')
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return invoiceService.getById(ctx.user.orgId, input.id);
    }),

  getByNumber: permissionProcedure('sales.invoices.read')
    .input(z.object({ invoiceNumber: z.string() }))
    .query(async ({ ctx, input }) => {
      return invoiceService.getByNumber(ctx.user.orgId, input.invoiceNumber);
    }),

  list: permissionProcedure('sales.invoices.read')
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        status: invoiceStatusSchema.optional(),
        statuses: z.array(invoiceStatusSchema).max(invoiceStatusSchema.options.length).optional(),
        customerId: z.string().optional(),
        overdue: z.boolean().optional(),
        search: z.string().optional(),
        ids: idsSchema,
        sort: z.enum(['newest', 'dueDate']).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return invoiceService.list(ctx.user.orgId, {
        sort: input.sort,
        page: input.page,
        pageSize: input.pageSize,
        status: input.status,
        statuses: input.statuses,
        customerId: input.customerId,
        overdue: input.overdue,
        search: input.search,
        ids: input.ids,
      });
    }),

  updateStatus: permissionProcedure('sales.invoices.update')
    .input(
      z.object({
        id: z.string(),
        // Only a credit note makes an invoice CREDITED.
        status: invoiceStatusSchema.exclude(['CREDITED']),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return invoiceService.updateStatus(ctx.user.orgId, input.id, input.status, ctx.user.id);
    }),

  recordPayment: permissionProcedure('finance.payments.create')
    .input(
      z.object({
        id: z.string(),
        amount: z.number().min(0.01, 'Amount must be positive'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return invoiceService.recordPayment(ctx.user.orgId, input.id, input.amount, ctx.user.id);
    }),

  update: permissionProcedure('sales.invoices.update')
    .input(
      z.object({
        id: z.string(),
        dueDate: z.date().optional(),
        taxRate: z.number().min(0).max(100).optional(),
        notes: z.string().nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return invoiceService.update(ctx.user.orgId, id, data, ctx.user.id);
    }),
});
