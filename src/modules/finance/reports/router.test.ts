import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ trialBalance: vi.fn(), trialBalanceReport: vi.fn() }));

vi.mock('./service', () => ({
  ReportsService: class {
    trialBalance = mocks.trialBalance;
    trialBalanceReport = mocks.trialBalanceReport;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('reportsRouter', () => {
  const createCaller = createCallerFactory(appRouter);
  const accountant = {
    id: 'user-1',
    email: 'accountant@example.com',
    orgId: 'org-1',
    role: 'ACCOUNTANT',
    permissions: [],
  };

  beforeEach(() => vi.clearAllMocks());

  it('serves the trial balance report, with balances brought forward', async () => {
    mocks.trialBalanceReport.mockResolvedValue({ rows: [] });
    const range = { fromDate: new Date('2026-01-01T00:00:00Z'), toDate: new Date('2026-12-31T23:59:59.999Z') };

    await createCaller({ user: accountant }).finance.reports.trialBalance(range);

    expect(mocks.trialBalanceReport).toHaveBeenCalledWith('org-1', range);
    expect(mocks.trialBalance).not.toHaveBeenCalled();
  });
});
