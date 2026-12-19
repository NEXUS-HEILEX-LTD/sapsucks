import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const report = () => vi.fn().mockResolvedValue({ rows: [] });
  return {
    reports: {
      trialBalance: report(),
      trialBalanceReport: report(),
      generalLedger: report(),
      balanceSheet: report(),
      incomeStatement: report(),
      cashFlow: report(),
      salesSummary: report(),
      inventoryValuation: report(),
      reconciliation: report(),
      taxSummary: report(),
    },
    ReportsService: vi.fn(),
    transaction: vi.fn(),
  };
});

vi.mock('./service', () => ({ ReportsService: mocks.ReportsService }));
vi.mock('@/shared/db/client', () => ({ db: { $transaction: mocks.transaction } }));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('reportsRouter', () => {
  const reports = () => createCallerFactory(appRouter)({
    user: { id: 'user-1', email: 'accountant@example.com', orgId: 'org-1', role: 'ACCOUNTANT', permissions: [] },
  }).finance.reports;
  const snapshot = { name: 'a client that reads one snapshot' };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.ReportsService.mockImplementation(function ReportsService() { return mocks.reports; });
    mocks.transaction.mockImplementation((read: (client: unknown) => unknown) => read(snapshot));
  });

  it('serves the trial balance report, with balances brought forward', async () => {
    const range = { fromDate: new Date('2026-01-01T00:00:00Z'), toDate: new Date('2026-12-31T23:59:59.999Z') };

    await reports().trialBalance(range);

    expect(mocks.reports.trialBalanceReport).toHaveBeenCalledWith('org-1', range);
    expect(mocks.reports.trialBalance).not.toHaveBeenCalled();
  });

  it.each([
    ['trialBalance', () => reports().trialBalance({})],
    ['generalLedger', () => reports().generalLedger({ accountId: 'account-1' })],
    ['balanceSheet', () => reports().balanceSheet({})],
    ['incomeStatement', () => reports().incomeStatement({})],
    ['cashFlow', () => reports().cashFlow({})],
    ['salesSummary', () => reports().salesSummary({})],
    ['inventoryValuation', () => reports().inventoryValuation()],
    ['reconciliation', () => reports().reconciliation()],
    ['taxSummary', () => reports().taxSummary({})],
  ])('reads all figures of %s from one snapshot', async (_report, read) => {
    await expect(read()).resolves.toEqual({ rows: [] });

    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ isolationLevel: 'RepeatableRead' })
    );
    expect(mocks.ReportsService).toHaveBeenCalledWith(snapshot);
  });
});
