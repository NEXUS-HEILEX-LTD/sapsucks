import { z } from 'zod';
import { createTRPCRouter, permissionProcedure } from '@/server/trpc/trpc';
import { PayablesService } from '@/modules/finance/payables/service';
import { ReceivablesService } from '@/modules/finance/receivables/service';
import { readSnapshot } from '@/shared/db/snapshot';
import { ReportsService } from './service';

const receivables = new ReceivablesService();
const payables = new PayablesService();
const range = z.object({ fromDate: z.date().optional(), toDate: z.date().optional() });
const reportProcedure = permissionProcedure('finance.reports.read');

/** Reads a report from one snapshot of the database, so that all of its figures agree. */
const report = <T>(read: (reports: ReportsService) => Promise<T>) =>
  readSnapshot((client) => read(new ReportsService(client)));

export const reportsRouter = createTRPCRouter({
  trialBalance: reportProcedure.input(range).query(({ ctx, input }) => report((reports) => reports.trialBalanceReport(ctx.user.orgId, input))),
  generalLedger: reportProcedure.input(range.extend({ accountId: z.string() })).query(({ ctx, input }) => {
    const { accountId, ...dates } = input;
    return report((reports) => reports.generalLedger(ctx.user.orgId, accountId, dates));
  }),
  balanceSheet: reportProcedure.input(z.object({ asOf: z.date().optional() })).query(({ ctx, input }) => report((reports) => reports.balanceSheet(ctx.user.orgId, input.asOf))),
  incomeStatement: reportProcedure.input(range).query(({ ctx, input }) => report((reports) => reports.incomeStatement(ctx.user.orgId, input))),
  cashFlow: reportProcedure.input(range).query(({ ctx, input }) => report((reports) => reports.cashFlow(ctx.user.orgId, input))),
  salesSummary: reportProcedure.input(range).query(({ ctx, input }) => report((reports) => reports.salesSummary(ctx.user.orgId, input))),
  inventoryValuation: reportProcedure.query(({ ctx }) => report((reports) => reports.inventoryValuation(ctx.user.orgId))),
  reconciliation: reportProcedure.query(({ ctx }) => report((reports) => reports.reconciliation(ctx.user.orgId))),
  taxSummary: reportProcedure.input(range).query(({ ctx, input }) => report((reports) => reports.taxSummary(ctx.user.orgId, input))),
  // One query computes all amounts of an aging report.
  arAging: reportProcedure.input(z.object({ asOf: z.date().optional() })).query(({ ctx, input }) => receivables.aging(ctx.user.orgId, input.asOf)),
  apAging: reportProcedure.input(z.object({ asOf: z.date().optional() })).query(({ ctx, input }) => payables.aging(ctx.user.orgId, input.asOf)),
});
