import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { calendarDay } from '@/shared/business-date';
import { MAX_PAGE_SIZE, searchSchema } from '@/shared/listing';
import { openingChecklist, setCutOverDate } from './checklist';
import { enterOpeningDocument, listOpeningDocuments, undoOpeningDocuments } from './documents';

const readProcedure = permissionProcedure('finance.opening-balances.read');
const createProcedure = permissionProcedure('finance.opening-balances.create');
const reverseProcedure = permissionProcedure('finance.opening-balances.reverse');

const listInput = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
  search: searchSchema,
});
const oneEntry = z.object({ id: z.string().min(1) });

const calendarDate = z.date().transform(calendarDay);
const documentNumber = z.string().trim().min(1).max(100);
const openDocument = { issueDate: calendarDate, dueDate: calendarDate, amount: z.number().finite() };

const invoicesRouter = createTRPCRouter({
  list: readProcedure
    .input(listInput)
    .query(({ ctx, input }) => listOpeningDocuments(ctx.user.orgId, 'invoices', input)),
  enter: createProcedure
    .input(z.object({ customerId: z.string().min(1), invoiceNumber: documentNumber, ...openDocument }))
    .mutation(({ ctx, input: { customerId, invoiceNumber, ...invoice } }) =>
      enterOpeningDocument(ctx.user, 'invoices', { ...invoice, partnerId: customerId, number: invoiceNumber })),
  undo: reverseProcedure
    .input(oneEntry)
    .mutation(({ ctx, input }) => undoOpeningDocuments(ctx.user, 'invoices', input.id)),
  undoAll: reverseProcedure.mutation(({ ctx }) => undoOpeningDocuments(ctx.user, 'invoices')),
});

const billsRouter = createTRPCRouter({
  list: readProcedure
    .input(listInput)
    .query(({ ctx, input }) => listOpeningDocuments(ctx.user.orgId, 'bills', input)),
  enter: createProcedure
    .input(z.object({ vendorId: z.string().min(1), billNumber: documentNumber, ...openDocument }))
    .mutation(({ ctx, input: { vendorId, billNumber, ...bill } }) =>
      enterOpeningDocument(ctx.user, 'bills', { ...bill, partnerId: vendorId, number: billNumber })),
  undo: reverseProcedure
    .input(oneEntry)
    .mutation(({ ctx, input }) => undoOpeningDocuments(ctx.user, 'bills', input.id)),
  undoAll: reverseProcedure.mutation(({ ctx }) => undoOpeningDocuments(ctx.user, 'bills')),
});

export const openingBalancesRouter = createTRPCRouter({
  checklist: readProcedure.query(({ ctx }) => openingChecklist(ctx.user.orgId)),
  setCutOverDate: createProcedure
    .input(z.object({ date: z.date() }))
    .mutation(({ ctx, input }) => setCutOverDate(ctx.user, input.date)),
  invoices: invoicesRouter,
  bills: billsRouter,
});
