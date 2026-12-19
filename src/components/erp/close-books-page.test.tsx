/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    isAuthenticated: true,
    isLoading: false,
    clearAuth: () => undefined,
  }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/finance/close-books',
  useRouter: () => ({ replace: () => undefined }),
}));

import { getEffectivePermissions } from '@/core/permissions';
import { AppShell } from './app-shell';
import { CloseBooksPage } from './close-books-page';
import { configureFormatting } from './utils';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const noDrafts = { journals: { total: 0, data: [] }, invoices: { total: 0, data: [] } };

describe('CloseBooksPage', () => {
  let lockedThrough: string | null;
  let drafts: unknown;
  let confirm: ReturnType<typeof vi.spyOn>;

  const signInAs = (role: string) => Object.assign(auth, { role, permissions: getEffectivePermissions(role) });
  const input = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;
  const draftRequests = () => trpcCalls.query.mock.calls
    .filter(([path, , options]) => path === 'finance.books.draftsInPeriod' && options.enabled)
    .map(([, request]) => request);

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-11-17T12:00:00.000Z'), toFake: ['Date'] });
    configureFormatting({ locale: 'en-US', timeZone: 'UTC' });
    signInAs('OWNER');
    lockedThrough = '2026-09-30';
    drafts = noDrafts;
    confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    trpcCalls.mutate.mockReset().mockImplementation(async (_path: string, change: { through: Date | null }) => ({ lockedThrough: change.through }));
    trpcCalls.query.mockReset().mockImplementation((path: string, _input: unknown, options?: { enabled?: boolean }) => {
      if (options?.enabled === false) return queryResult(undefined);
      if (path === 'finance.books.status') return queryResult({ lockedThrough: lockedThrough && day(lockedThrough) });
      if (path === 'finance.books.draftsInPeriod') return queryResult(drafts);
      if (path === 'finance.books.history') {
        return queryResult(pageOf([
          { id: 'event-2', changedAt: new Date('2026-10-02T09:30:00.000Z'), changedBy: 'Example Accountant', from: null, to: '2026-09-30' },
        ]));
      }
      return queryResult(undefined);
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    configureFormatting({});
  });

  it('shows the current lock and its history', () => {
    render(<CloseBooksPage />);

    expect(screen.getByText('Locked through Sep 30, 2026')).toBeTruthy();
    const cells = screen.getAllByRole('cell').map((cell) => cell.textContent);
    expect(cells).toEqual(['Oct 2, 2026, 9:30 AM', 'Example Accountant', 'Not locked', 'Sep 30, 2026']);
  });

  it('suggests the end of last month, asks first, and locks through the chosen day', async () => {
    render(<CloseBooksPage />);
    expect(input(/Lock the books through/).value).toBe('2026-10-31');
    expect(input(/Lock the books through/).min).toBe('2026-10-01');
    expect(input(/Lock the books through/).max).toBe('2026-11-17');
    fireEvent.change(input(/Lock the books through/), { target: { value: '2026-10-15' } });

    confirm.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Lock the books' }));
    expect(trpcCalls.mutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Lock the books' }));
    expect(confirm).toHaveBeenLastCalledWith('Lock the books through Oct 15, 2026? Nothing can be posted on or before that day afterwards.');
    expect(await screen.findByText('The books are now locked through Oct 15, 2026.')).toBeTruthy();
    expect(trpcCalls.mutate.mock.calls).toEqual([['finance.books.close', { through: day('2026-10-15') }]]);
  });

  it('suggests nothing once last month is locked', () => {
    lockedThrough = '2026-10-31';
    render(<CloseBooksPage />);

    expect(input(/Lock the books through/).value).toBe('');
    expect((screen.getByRole('button', { name: 'Lock the books' }) as HTMLButtonElement).disabled).toBe(true);
    expect(draftRequests()).toEqual([]);
  });

  it.each(['2026-09-30', '2026-11-18'])('says which days can be chosen when %s cannot', (chosen) => {
    render(<CloseBooksPage />);
    fireEvent.change(input(/Lock the books through/), { target: { value: chosen } });

    expect(screen.getByRole('alert').textContent).toBe('Choose a day from Oct 1, 2026 to today.');
    expect((screen.getByRole('button', { name: 'Lock the books' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('warns about drafts dated in the period being closed', () => {
    drafts = {
      journals: {
        total: 12,
        data: [{ id: 'journal-1', journalNumber: 'JE-000007', date: day('2026-10-20'), description: 'Accrual' }],
      },
      invoices: {
        total: 1,
        data: [{ id: 'invoice-1', invoiceNumber: 'INV-000003', issueDate: day('2026-10-21'), customer: { name: 'Example Customer' } }],
      },
    };
    render(<CloseBooksPage />);

    expect(draftRequests()).toEqual([{ through: day('2026-10-31') }]);
    expect(screen.getByText('12 draft journals are dated in this period')).toBeTruthy();
    expect(screen.getByText('JE-000007 · Oct 20, 2026 · Accrual')).toBeTruthy();
    expect(screen.getByText('and 11 more')).toBeTruthy();
    expect(screen.getByText('1 draft invoice is dated in this period')).toBeTruthy();
    expect(screen.getByText('INV-000003 · Oct 21, 2026 · Example Customer')).toBeTruthy();
    expect(screen.queryByText('No drafts are dated in this period.')).toBeNull();
  });

  it('moves the lock back, or removes it when no day is given', async () => {
    render(<CloseBooksPage />);
    expect(input(/Keep the books locked through/).max).toBe('2026-09-29');
    fireEvent.change(input(/Keep the books locked through/), { target: { value: '2026-08-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move the lock back' }));
    await screen.findByText('The books are now locked through Aug 31, 2026.');

    fireEvent.click(screen.getByRole('button', { name: 'Remove the lock' }));
    await screen.findByText('The books are no longer locked.');

    expect(trpcCalls.mutate.mock.calls).toEqual([
      ['finance.books.reopen', { through: day('2026-08-31') }],
      ['finance.books.reopen', { through: null }],
    ]);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('shows why the server refused a change', async () => {
    trpcCalls.mutate.mockRejectedValue(new Error('The books are already locked through 2026-10-31; choose a later date'));
    render(<CloseBooksPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Lock the books' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The books are already locked through 2026-10-31; choose a later date');
    expect(screen.queryByText(/are now locked/)).toBeNull();
  });

  it.each([
    ['ADMIN', true, true],
    ['ACCOUNTANT', true, false],
    ['VIEWER', false, false],
  ])('offers %s only the changes the role allows', (role, canClose, canReopen) => {
    signInAs(role);
    render(<CloseBooksPage />);

    expect(Boolean(screen.queryByRole('button', { name: 'Lock the books' }))).toBe(canClose);
    expect(Boolean(screen.queryByRole('button', { name: 'Remove the lock' }))).toBe(canReopen);
    expect(screen.getByText('Locked through Sep 30, 2026')).toBeTruthy();
    expect(draftRequests()).toHaveLength(canClose ? 1 : 0);
  });

  it('is in the navigation only for people who can read it', async () => {
    for (const [role, visible] of [['ACCOUNTANT', true], ['VIEWER', true], ['SALES_MANAGER', false]] as const) {
      signInAs(role);
      render(<AppShell>content</AppShell>);
      await waitFor(() => expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeTruthy());

      const link = screen.queryByRole('link', { name: 'Close the books' });
      expect(link?.getAttribute('href') ?? null).toBe(visible ? '/finance/close-books' : null);
      cleanup();
    }
  });
});
