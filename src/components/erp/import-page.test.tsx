/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pageOf, queryResult } from '@/test/trpc-mock';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn(), invalidate: vi.fn() }));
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
  usePathname: () => '/administration/import',
  useRouter: () => ({ replace: () => undefined }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

import { getEffectivePermissions } from '@/core/permissions';
import { unpackFile } from '@/modules/imports/unpack';
import { AppShell } from './app-shell';
import { resourceConfigs } from './configs';
import { ImportPage } from './import-page';
import { ResourcePage } from './resource-page';
import { configureFormatting } from './utils';

const signInAs = (role: string) => Object.assign(auth, { role, permissions: getEffectivePermissions(role) });
const problem = (row: number | null, message: string, column: string | null = 'Name') => ({ row, column, message });
const report = (changes: Record<string, unknown> = {}) => ({
  rowCount: 2, problems: [], problemCount: 0, notices: [], total: null,
  preview: { columns: ['Name', 'Email'], rows: [['Harbor Hotel', 'a@harbor.example'], ['Pier Cafe', '']] },
  ...changes,
});
const CSV = 'Name,Email\nHarbor Hotel,a@harbor.example\nPier Cafe,';

/** What was sent, with the file as the server reads it. */
const sent = () => trpcCalls.mutate.mock.calls.map(([path, { packed, ...input }]) => [path, { csv: unpackFile(packed), ...input }]);

const button = (name: string | RegExp) => screen.queryByRole('button', { name }) as HTMLButtonElement | null;
const paste = (csv: string) => fireEvent.change(screen.getByLabelText('Cells from your spreadsheet'), { target: { value: csv } });
const choose = (name: string, content: Uint8Array) => {
  // jsdom can't read files.
  const file = Object.assign(new File([], name), { arrayBuffer: async () => Uint8Array.from(content).buffer });
  fireEvent.change(screen.getByLabelText('Choose a CSV file'), { target: { files: [file] } });
};

describe('ImportPage', () => {
  beforeEach(() => {
    signInAs('OWNER');
    configureFormatting({ locale: 'en-US' });
    window.history.replaceState(null, '', '/administration/import');
    trpcCalls.query.mockReset().mockImplementation((path: string) => queryResult(path === 'auth.preferences' ? { currency: 'USD' } : pageOf([])));
    trpcCalls.mutate.mockReset().mockResolvedValue({ ...report(), idempotencyKey: 'key-1' });
    trpcCalls.invalidate.mockReset();
  });
  afterEach(() => {
    cleanup();
    configureFormatting({});
    window.history.replaceState(null, '', '/');
  });

  it('checks first, shows the rows as they were read, and then imports them', async () => {
    render(<ImportPage />);
    expect(button('Check the file')!.disabled).toBe(true);
    paste(CSV);
    fireEvent.click(button('Check the file')!);

    expect(await screen.findByText(/No problems found in 2 customers/)).toBeTruthy();
    expect(sent()).toEqual([['imports.customers.check', { csv: CSV }]]);
    expect([...screen.getByRole('table', { name: 'First rows' }).querySelectorAll('tr')].map((row) => [...row.children].map((cell) => cell.textContent)))
      .toEqual([['Name', 'Email'], ['Harbor Hotel', 'a@harbor.example'], ['Pier Cafe', '']]);

    trpcCalls.mutate.mockResolvedValueOnce({ imported: 2, report: null });
    expect(trpcCalls.invalidate).not.toHaveBeenCalled();
    fireEvent.click(button('Import 2 customers')!);

    expect((await screen.findByText(/were imported/)).textContent).toBe('2 customers were imported. See them');
    // Every list is loaded again, not only the one of customers.
    expect(trpcCalls.invalidate).toHaveBeenCalledWith('');
    expect(sent().at(-1)).toEqual(['imports.customers.run', { csv: CSV, idempotencyKey: 'key-1' }]);
    expect(screen.getByRole('link', { name: 'See them' }).getAttribute('href')).toBe('/sales/customers');
    expect((screen.getByLabelText('Cells from your spreadsheet') as HTMLTextAreaElement).value).toBe('');
  });

  it('shows what the amounts add up to, to compare with the previous system', async () => {
    window.history.replaceState(null, '', '/administration/import?kind=openingInvoices');
    trpcCalls.mutate.mockResolvedValueOnce({ ...report({ rowCount: 1, total: '1200.5' }), idempotencyKey: 'key-1' });
    render(<ImportPage />);
    paste('Customer,Invoice number');
    fireEvent.click(button('Check the file')!);

    expect(await screen.findByText('No problems found in 1 open invoice, with an open amount of $1,200.50. These are the first rows:')).toBeTruthy();
    expect(button('Import 1 open invoice')).toBeTruthy();
  });

  it('lists every problem with its row, and imports nothing until the file is checked again', async () => {
    const problems = [problem(null, 'The column “Name” is missing', null), ...Array.from({ length: 60 }, (_, index) => problem(index + 2, `Problem ${index + 2}`))];
    trpcCalls.mutate.mockResolvedValueOnce({ ...report({ problems, problemCount: 61, notices: ['Columns that are not known are left out: “Fax”'] }), idempotencyKey: 'key-1' });
    render(<ImportPage />);
    paste(CSV);
    fireEvent.click(button('Check the file')!);

    const list = await screen.findByRole('region', { name: 'Problems' });
    expect(list.textContent).toContain('61 problems to solve. Nothing has been imported.');
    const rows = () => within(list).getAllByRole('row').slice(1).map((row) => [...row.children].map((cell) => cell.textContent));
    expect(rows()).toHaveLength(50);
    expect(rows().slice(0, 2)).toEqual([['File', '', 'The column “Name” is missing'], ['2', 'Name', 'Problem 2']]);
    fireEvent.click(within(list).getByRole('button', { name: 'Next' }));
    expect(rows()).toHaveLength(11);
    expect(rows().at(-1)).toEqual(['61', 'Name', 'Problem 61']);
    expect(screen.getByText('Columns that are not known are left out: “Fax”')).toBeTruthy();
    expect(button(/^Import/)).toBeNull();

    paste(`${CSV}\nQuay Bar,`);
    expect(screen.queryByRole('region', { name: 'Problems' })).toBeNull();
    fireEvent.click(button('Check the file')!);
    expect(await screen.findByText(/No problems found/)).toBeTruthy();
    // A change after the check has to be checked too.
    paste(CSV);
    expect(button(/^Import/)).toBeNull();
    expect(button('Check the file')).toBeTruthy();
  });

  it('shows problems that came up since the check', async () => {
    render(<ImportPage />);
    paste(CSV);
    fireEvent.click(button('Check the file')!);
    await screen.findByText(/No problems found/);
    trpcCalls.mutate.mockResolvedValueOnce({ imported: null, report: report({ problems: [problem(2, 'There is a customer named “Harbor Hotel” already')], problemCount: 1 }) });
    fireEvent.click(button('Import 2 customers')!);

    expect((await screen.findByRole('region', { name: 'Problems' })).textContent).toContain('1 problem to solve');
    expect(screen.queryByText(/were imported/)).toBeNull();
  });

  it('shows nothing about a file that was replaced while it was checked', async () => {
    const { promise, resolve: answer } = Promise.withResolvers();
    trpcCalls.mutate.mockReturnValueOnce(promise);
    render(<ImportPage />);
    paste(CSV);
    fireEvent.click(button('Check the file')!);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    paste('Name\nQuay Bar');
    await act(async () => answer({ ...report(), idempotencyKey: 'key-1' }));

    expect(screen.queryByText(/No problems found/)).toBeNull();
    expect(button(/^Import/)).toBeNull();
    expect(button('Check the file')!.disabled).toBe(false);
  });

  it('repeats an import whose answer was lost with the same key, so that it is done once', async () => {
    render(<ImportPage />);
    paste(CSV);
    fireEvent.click(button('Check the file')!);
    await screen.findByText(/No problems found/);
    trpcCalls.mutate.mockRejectedValueOnce(new Error('Failed to fetch'));
    fireEvent.click(button('Import 2 customers')!);
    expect((await screen.findByRole('alert')).textContent).toBe('Failed to fetch');

    trpcCalls.mutate.mockResolvedValueOnce({ imported: 2, report: null });
    fireEvent.click(button('Import 2 customers')!);
    await screen.findByText(/were imported/);

    expect(trpcCalls.mutate.mock.calls.filter(([path]) => path === 'imports.customers.run').map(([, { idempotencyKey }]) => idempotencyKey))
      .toEqual(['key-1', 'key-1']);
  });

  it('reads a file, or says why it cannot', async () => {
    render(<ImportPage />);
    choose('customers.csv', Buffer.from(`\uFEFF${CSV}`));
    expect(await screen.findByText('customers.csv')).toBeTruthy();
    expect(screen.queryByLabelText('Cells from your spreadsheet')).toBeNull();
    fireEvent.click(button('Check the file')!);
    await waitFor(() => expect(sent()).toEqual([['imports.customers.check', { csv: CSV }]]));

    choose('customers.xlsx', new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
    expect((await screen.findByRole('alert')).textContent).toContain('This is a workbook');
    expect(screen.queryByText('customers.csv')).toBeNull();
    expect(button('Check the file')!.disabled).toBe(true);
  });

  it('explains the columns and offers a template', () => {
    const created = vi.fn<(blob: Blob) => string>(() => 'blob:template');
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    render(<ImportPage />);
    // Folded away until someone wants to know.
    const cells = screen.getAllByRole('cell', { hidden: true }).map((cell) => cell.textContent);
    expect(cells).toEqual(expect.arrayContaining(['Name *', 'Example Hotel', 'Billing postal code']));

    fireEvent.click(button('Download the template')!);

    expect(click).toHaveBeenCalledTimes(1);
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('customers-template.csv');
    expect(created.mock.calls[0][0].type).toContain('text/csv');
    click.mockRestore();
  });

  it('offers what the account can create, starting with what the link asked for', () => {
    window.history.replaceState(null, '', '/administration/import?kind=products');
    const options = () => within(screen.getByLabelText('What do you want to import?')).getAllByRole('option').map((option) => option.textContent);
    const { unmount } = render(<ImportPage />);
    expect((screen.getByLabelText('What do you want to import?') as HTMLSelectElement).value).toBe('products');
    expect(options()).toEqual(['Customers', 'Vendors', 'Products', 'Open customer invoices', 'Open vendor bills', 'Stock on hand']);
    unmount();

    signInAs('ACCOUNTANT');
    const accountant = render(<ImportPage />);
    expect(options()).toEqual(['Open customer invoices', 'Open vendor bills', 'Stock on hand']);
    accountant.unmount();

    signInAs('SALES_REP');
    const other = render(<ImportPage />);
    expect(options()).toEqual(['Customers']);
    other.unmount();

    signInAs('VIEWER');
    render(<ImportPage />);
    expect(screen.queryByLabelText('What do you want to import?')).toBeNull();
    expect(screen.getByText(/Your account cannot create any records/)).toBeTruthy();
  });

  it('is linked from the menu and the lists for people who can use it', async () => {
    for (const [role, visible] of [['SALES_REP', true], ['WAREHOUSE', true], ['VIEWER', false]] as const) {
      signInAs(role);
      render(<AppShell>content</AppShell>);
      await waitFor(() => expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeTruthy());
      expect(Boolean(screen.queryByRole('link', { name: 'Import' })), role).toBe(visible);
      cleanup();
    }
    for (const [config, role, href] of [
      [resourceConfigs.customers, 'SALES_REP', '/administration/import?kind=customers'],
      [resourceConfigs.products, 'WAREHOUSE', '/administration/import?kind=products'],
      [resourceConfigs.vendors, 'WAREHOUSE', null],
    ] as const) {
      signInAs(role);
      render(<ResourcePage config={config} />);
      expect(screen.queryByRole('link', { name: 'Import' })?.getAttribute('href') ?? null).toBe(href);
      cleanup();
    }
  });
});
