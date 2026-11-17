/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryResult } from '@/test/trpc-mock';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
const authState = vi.hoisted(() => ({ user: { id: 'user-1', role: 'ACCOUNTANT', permissions: ['finance.*'] } }));

vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => authState }));

import { ReportsPage } from './reports-page';

const reconciliation = (difference: string) => ({
  asOf: '2026-11-17T12:00:00.000Z',
  rows: [{ code: '1200', name: 'Inventory', subledger: 'Posted values', ledgerBalance: '3.34', subledgerBalance: '3.34', difference: '0', status: 'BALANCED' }],
  mismatches: 0,
  stockValue: '3.33',
  inventoryValuationDifference: difference,
});

describe('ReportsPage reconciliation', () => {
  beforeEach(() => {
    authState.user.permissions = ['finance.*'];
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  function show(difference: string) {
    trpcCalls.query.mockReset().mockImplementation((path: string) => {
      if (path === 'auth.preferences') return queryResult({ currency: 'USD', locale: 'en-US', timezone: 'UTC' });
      if (path === 'finance.reports.reconciliation') return queryResult(reconciliation(difference));
      return queryResult(undefined);
    });
    render(<ReportsPage />);
    fireEvent.click(screen.getByRole('button', { name: /Ledger reconciliation/ }));
  }

  it('posts a valuation adjustment when posted inventory values drift from moving-average cost', async () => {
    show('-0.01');

    fireEvent.click(screen.getByRole('button', { name: 'Post valuation adjustment' }));

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith('inventory.valuation.revalue', undefined));
  });

  it('offers no adjustment without drift', () => {
    show('0');
    expect(screen.queryByRole('button', { name: 'Post valuation adjustment' })).toBeNull();
  });

  it('hides the adjustment from users who cannot post it', () => {
    authState.user.permissions = ['finance.reports.read'];
    show('-0.01');
    expect(screen.queryByRole('button', { name: 'Post valuation adjustment' })).toBeNull();
  });
});
