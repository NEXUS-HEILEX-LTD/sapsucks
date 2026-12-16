import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { ReportsService } from './service';

const service = new ReportsService();
const range = z.object({ fromDate: z.date().optional(), toDate: z.date().optional() });
const reportProcedure = permissionProcedure('finance.reports.read');

export const reportsRouter = createTRPCRouter({
  trialBalance: reportProcedure.input(range).query(({ ctx, input }) => service.trialBalanceReport(ctx.user.orgId, input)),
  generalLedger: reportProcedure.input(range.extend({ accountId: z.string() })).query(({ ctx, input }) => {
    const { accountId, ...dates } = input;
    return service.generalLedger(ctx.user.orgId, accountId, dates);
  }),
  balanceSheet: reportProcedure.input(z.object({ asOf: z.date().optional() })).query(({ ctx, input }) => service.balanceSheet(ctx.user.orgId, input.asOf)),
  incomeStatement: reportProcedure.input(range).query(({ ctx, input }) => service.incomeStatement(ctx.user.orgId, input)),
  cashFlow: reportProcedure.input(range).query(({ ctx, input }) => service.cashFlow(ctx.user.orgId, input)),
  salesSummary: reportProcedure.input(range).query(({ ctx, input }) => service.salesSummary(ctx.user.orgId, input)),
  inventoryValuation: reportProcedure.query(({ ctx }) => service.inventoryValuation(ctx.user.orgId)),
  reconciliation: reportProcedure.query(({ ctx }) => service.reconciliation(ctx.user.orgId)),
  taxSummary: reportProcedure.input(range).query(({ ctx, input }) => service.taxSummary(ctx.user.orgId, input)),
  arAging: reportProcedure.input(z.object({ asOf: z.date().optional() })).query(({ ctx, input }) => service.arAging(ctx.user.orgId, input.asOf)),
  apAging: reportProcedure.input(z.object({ asOf: z.date().optional() })).query(({ ctx, input }) => service.apAging(ctx.user.orgId, input.asOf)),
});
