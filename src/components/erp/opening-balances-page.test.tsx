/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pageOf, queryResult } from '@/test/trpc-mock';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
const auth = vi.hoisted(() => ({ role: 'OWNER', permissions: ['*'] as string[] }));

vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'user-1', email: 'user@example.com', name: 'Example User', ...auth },
    isAuthenticated: true, isLoading: false, clearAuth: () => undefined,
  }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/finance/opening-balances',
  useRouter: () => ({ replace: () => undefined }),
}));

import { getEffectivePermissions } from '@/core/permissions';
import { AppShell } from './app-shell';
import { OpeningBalancesPage } from './opening-balances-page';
import { configureFormatting } from './utils';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const none = { count: 0, total: '0' };
const account = { id: 'account-1', code: '3900', name: 'Opening Balances' };
const empty = {
  date: null, locked: false, account, invoices: none, bills: none, stock: none, lookalikeNumber: null, trialBalance: [], remaining: '0',
};
const entered = {
  ...empty,
  date: day('2026-12-31'),
  invoices: { count: 2, total: '1200.5' },
  bills: { count: 1, total: '300' },
  trialBalance: [
    { id: 'a', code: '1100', name: 'Accounts Receivable', debit: '1200.5', credit: '0' },
    { id: 'b', code: '2000', name: 'Accounts Payable', debit: '0', credit: '300' },
    { id: 'c', code: '3900', name: 'Opening Balances', debit: '0', credit: '900.5' },
  ],
  remaining: '900.5',
};
const invoiceRows = [
  { id: 'invoice-1', number: '2041', partner: 'Harbor Hotel', issueDate: day('2026-11-20'), dueDate: day('2026-12-20'), amount: '1000', balance: '400' },
  { id: 'invoice-2', number: '2042', partner: 'Pier Cafe', issueDate: day('2026-12-01'), dueDate: day('2026-12-31'), amount: '200.5', balance: '200.5' },
];

describe('OpeningBalancesPage', () => {
  let checklist: unknown;
  let confirm: ReturnType<typeof vi.spyOn>;
  const signInAs = (role: string) => Object.assign(auth, { role, permissions: getEffectivePermissions(role) });
  const step = (title: string) => screen.getByRole('heading', { name: title }).closest('li')!;
  const button = (container: HTMLElement, name: string) => within(container).queryByRole('button', { name });

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-01-10T12:00:00.000Z'), toFake: ['Date'] });
    configureFormatting({ locale: 'en-US', timeZone: 'UTC' });
    signInAs('OWNER');
    checklist = entered;
    confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
    trpcCalls.query.mockReset().mockImplementation((path: string) => {
      if (path === 'auth.preferences') return queryResult({ currency: 'USD', locale: 'en-US', timezone: 'UTC', defaultWarehouseId: null });
      if (path === 'finance.openingBalances.checklist') return queryResult(checklist);
      if (path === 'finance.openingBalances.invoices.list') return queryResult(pageOf(invoiceRows));
      if (path === 'sales.customers.list') return queryResult(pageOf([{ id: 'customer-1', name: 'Harbor Hotel', email: 'ap@harbor.example' }]));
      return queryResult(pageOf([]));
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    configureFormatting({});
  });

  it('starts with the cut-over date, before which nothing can be entered', async () => {
    checklist = empty;
    render(<OpeningBalancesPage />);
    const date = within(step('Cut-over date')).getByLabelText('Cut-over date *') as HTMLInputElement;
    expect(date.max).toBe('2027-01-10');
    expect(screen.queryByRole('button', { name: /^New opening/ })).toBeNull();
    expect((button(step('Cut-over date'), 'Save date') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(date, { target: { value: '2026-12-31' } });
    fireEvent.click(button(step('Cut-over date'), 'Save date')!);

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith('finance.openingBalances.setCutOverDate', { date: day('2026-12-31') }));
  });

  it('shows what has been entered, how the accounts stand, and what to do with the rest', () => {
    render(<OpeningBalancesPage />);

    expect(step('Open customer invoices').textContent).toContain('2 invoices, $1,200.50');
    expect(step('Open vendor bills').textContent).toContain('1 bill, $300.00');
    expect(step('Stock on hand').textContent).toContain('None entered');
    expect(within(step('Cut-over date')).queryByLabelText('Cut-over date *')).toBeNull();
    expect(step('Cut-over date').textContent).toContain('To change it, undo what has been entered below first.');
    expect(within(screen.getByRole('table', { name: 'Trial balance' })).getAllByRole('row').map((row) => [...row.children].map((cell) => cell.textContent)))
      .toEqual([
        ['Account', 'Debit', 'Credit'],
        ['1100 Accounts Receivable', '$1,200.50', ''],
        ['2000 Accounts Payable', '', '$300.00'],
        ['3900 Opening Balances', '', '$900.50'],
        ['Total', '$1,200.50', '$1,200.50'],
      ]);
    const last = step('Move what is left to equity');
    expect(last.textContent).toContain('$900.50 left');
    expect(last.textContent).toContain('dated Dec 31, 2026: debit 3900 Opening Balances with $900.50, and credit those accounts');
    expect(within(last).getByRole('link').getAttribute('href')).toBe('/finance/journals?new=1');
  });

  it('says which way to move a company that owed more than it owned, and when everything is moved', () => {
    checklist = { ...entered, remaining: '-50' };
    const { unmount } = render(<OpeningBalancesPage />);
    expect(step('Move what is left to equity').textContent).toContain('credit 3900 Opening Balances with $50.00, and debit those accounts');
    unmount();

    checklist = { ...entered, remaining: '0' };
    render(<OpeningBalancesPage />);
    expect(step('Move what is left to equity').textContent).toContain('Nothing is left, so this is done.');
  });

  it('warns when an invoice from the previous system is numbered like new ones here', () => {
    const { unmount } = render(<OpeningBalancesPage />);
    expect(screen.queryByText(/looks like the numbers/)).toBeNull();
    unmount();

    checklist = { ...entered, lookalikeNumber: 'INV-000001' };
    render(<OpeningBalancesPage />);
    expect(step('Open customer invoices').textContent).toContain('INV-000001 looks like the numbers that your new invoices get here.');
    expect(within(step('Open customer invoices')).getByRole('link', { name: 'Organization settings' }).getAttribute('href')).toBe('/administration/organization');
  });

  it('links each kind to its import', () => {
    render(<OpeningBalancesPage />);
    const imports = screen.getAllByRole('link', { name: 'Import from a spreadsheet' }).map((link) => link.getAttribute('href'));
    expect(imports).toEqual(['openingInvoices', 'openingBills', 'openingStock'].map((kind) => `/administration/import?kind=${kind}`));
  });

  it('enters an open invoice', async () => {
    const { container } = render(<OpeningBalancesPage />);
    fireEvent.click(button(step('Open customer invoices'), 'New opening invoice')!);
    const set = (field: string, value: string) => fireEvent.change(container.querySelector(`#resource-${field}`)!, { target: { value } });
    set('customerId', 'customer-1');
    set('invoiceNumber', '2043');
    set('amount', '99.5');
    set('issueDate', '2026-12-01');
    set('dueDate', '2026-12-31');
    fireEvent.click(button(screen.getByRole('dialog'), 'Create opening invoice')!);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('finance.openingBalances.invoices.enter', {
      customerId: 'customer-1', invoiceNumber: '2043', amount: 99.5, issueDate: day('2026-12-01'), dueDate: day('2026-12-31'),
    });
  });

  it('lists what was entered and undoes one or all, after asking', async () => {
    render(<OpeningBalancesPage />);
    const invoices = step('Open customer invoices');
    expect(within(invoices).queryByText('2041')).toBeNull();
    fireEvent.click(button(invoices, 'Show what was entered')!);
    const row = within(invoices).getByText('2041').closest('tr')!;
    expect(row.textContent).toContain('$1,000.00');
    expect(row.textContent).toContain('$400.00');

    confirm.mockReturnValueOnce(false);
    fireEvent.click(button(row, 'Undo')!);
    expect(trpcCalls.mutate).not.toHaveBeenCalled();
    trpcCalls.mutate.mockRejectedValueOnce(new Error('2041 has been paid since'));
    fireEvent.click(button(row, 'Undo')!);
    expect((await within(row).findByRole('alert')).textContent).toContain('2041 has been paid since');
    expect(trpcCalls.mutate).toHaveBeenLastCalledWith('finance.openingBalances.invoices.undo', { id: 'invoice-1' });

    fireEvent.click(button(invoices, 'Undo all 2')!);
    expect(confirm).toHaveBeenLastCalledWith('Undo all 2 invoices, as if they had never been entered?');
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenLastCalledWith('finance.openingBalances.invoices.undoAll', undefined));
  });

  it('searches the list on the server', () => {
    render(<OpeningBalancesPage />);
    fireEvent.click(button(step('Open customer invoices'), 'Show what was entered')!);
    fireEvent.change(screen.getByLabelText('Search open customer invoices'), { target: { value: ' pier ' } });

    expect(trpcCalls.query).toHaveBeenLastCalledWith('finance.openingBalances.invoices.list', { page: 1, pageSize: 10, search: 'pier' }, expect.anything());
  });

  it('offers no changes while the cut-over date is closed, and says who can open it', () => {
    checklist = { ...entered, locked: true };
    render(<OpeningBalancesPage />);

    expect(screen.getByRole('status').textContent).toContain('The books are locked through a day on or after Dec 31, 2026');
    expect(screen.queryByRole('button', { name: /^New opening/ })).toBeNull();
    fireEvent.click(button(step('Open customer invoices'), 'Show what was entered')!);
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
  });

  it('lets people who can only read look, not change', () => {
    signInAs('VIEWER');
    checklist = { ...entered, invoices: entered.invoices, bills: none, stock: none };
    render(<OpeningBalancesPage />);

    expect(screen.queryByRole('button', { name: /^New opening|^Save/ })).toBeNull();
    fireEvent.click(button(step('Open customer invoices'), 'Show what was entered')!);
    expect(within(step('Open customer invoices')).getByText('2041')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
  });

  it('is in the navigation only for people who can read it', async () => {
    for (const [role, visible] of [['ACCOUNTANT', true], ['VIEWER', true], ['SALES_MANAGER', false], ['WAREHOUSE', false]] as const) {
      signInAs(role);
      render(<AppShell>content</AppShell>);
      await waitFor(() => expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeTruthy());

      const link = screen.queryByRole('link', { name: 'Opening balances' });
      expect(link?.getAttribute('href') ?? null).toBe(visible ? '/finance/opening-balances' : null);
      cleanup();
    }
  });
});
