/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pageOf, queryResult } from '@/test/trpc-mock';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
const authState = vi.hoisted(() => ({ user: { id: 'user-1', role: 'ACCOUNTANT', permissions: ['finance.*'] } }));

vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => authState }));

import { ReportsPage } from './reports-page';
import { configureFormatting } from './utils';

const reconciliation = (difference: string) => ({
  asOf: new Date('2026-11-18T03:30:00.000Z'),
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

// Dates arrive as Date objects (superjson), decimals as strings.
const ledgerLine = (description: string, runningBalance: string, date = '2026-11-10T00:00:00.000Z') => ({
  id: `line-${description}`,
  description,
  debit: '0',
  credit: '100',
  runningBalance,
  journal: { date: new Date(date), journalNumber: 'JE-000001', description: 'Journal' },
});

describe('ReportsPage tables and export', () => {
  let exported: string[];
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    configureFormatting({ locale: 'en-US', timeZone: 'America/Los_Angeles' });
    authState.user.permissions = ['finance.*'];
    exported = [];
    vi.stubGlobal('Blob', class {
      constructor(parts: string[]) {
        exported.push(parts.join(''));
      }
    });
    URL.createObjectURL = () => 'blob:report';
    URL.revokeObjectURL = () => undefined;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });
  afterEach(() => {
    configureFormatting({});
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  });

  function show(report: string, data: unknown) {
    trpcCalls.query.mockReset().mockImplementation((path: string) => {
      if (path === 'auth.preferences') return queryResult({ currency: 'USD', locale: 'en-US', timezone: 'America/Los_Angeles' });
      if (path === 'finance.accounts.list') return queryResult(pageOf([{ id: 'account-1', code: '1000', name: 'Cash' }]));
      if (path === `finance.reports.${report}`) return queryResult(data);
      return queryResult(undefined);
    });
    render(<ReportsPage />);
  }

  function openLedger(rows: unknown[]) {
    show('generalLedger', { openingBalance: '0', closingBalance: '0', rows });
    fireEvent.click(screen.getByRole('button', { name: /General ledger/ }));
    fireEvent.change(document.querySelector('#report-account')!, { target: { value: 'account-1' } });
  }

  /** Exports the report; returns the exported cells of a column, found by its label. */
  function exportCsv() {
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(exported).toHaveLength(1);
    // Every cell is quoted, with quotes inside doubled.
    const [header, ...rows] = exported[0].split('\n')
      .map((line) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((match) => match[1].replaceAll('""', '"')));
    return (label: string) => {
      expect(header).toContain(label);
      return rows.map((cells) => cells[header.indexOf(label)]);
    };
  }

  function column(label: string) {
    const headers = screen.getAllByRole('columnheader').map((header) => header.textContent);
    expect(headers).toContain(label);
    return screen.getAllByRole('row').slice(1).map((row) => row.querySelectorAll('td')[headers.indexOf(label)].textContent);
  }

  it('shows and exports the date of each general ledger line', () => {
    openLedger([ledgerLine('Opening balance', '100')]);

    // A calendar date stays on its day in every time zone.
    expect(column('Date')).toEqual(['Nov 10, 2026']);
    expect(exportCsv()('Date')).toEqual(['Nov 10, 2026']);
  });

  it('shows the issue date of each invoice in the sales summary', () => {
    show('salesSummary', {
      invoiceCount: 1, revenue: '100', tax: '8', paid: '0',
      invoices: [{
        invoiceNumber: 'INV-000001', customer: { name: 'Northwind' }, issueDate: new Date('2026-11-10T00:00:00.000Z'),
        status: 'SENT', subtotal: '100', taxAmount: '8', total: '108', paidAmount: '0',
      }],
    });
    fireEvent.click(screen.getByRole('button', { name: /Sales summary/ }));

    expect(column('Issue Date')).toEqual(['Nov 10, 2026']);
  });

  /** The value of a summary card, found by its label. */
  const card = (label: string) => screen.queryByText(label)?.nextElementSibling?.textContent;

  it('shows the dates of the balance sheet in its summary as calendar days', () => {
    show('balanceSheet', {
      // The cut-off is the end of the chosen day, whatever the time zone of the organization.
      asOf: new Date('2026-11-30T23:59:59.999Z'),
      fiscalYearStart: new Date('2026-04-01T00:00:00.000Z'),
      assets: [], liabilities: [], equity: [],
      retainedEarnings: '10', currentYearEarnings: '5', totalAssets: '15', totalLiabilities: '0', totalEquity: '15',
    });
    fireEvent.click(screen.getByRole('button', { name: /Balance sheet/ }));

    expect(card('As Of')).toBe('Nov 30, 2026');
    expect(card('Fiscal Year Start')).toBe('Apr 1, 2026');
    expect(card('Total Assets')).toBe('$15.00');
  });

  it.each([['arAging', /AR aging/, 'customers'], ['apAging', /AP aging/, 'vendors']] as const)('shows the day of %s in its summary', (report, button, partners) => {
    show(report, { asOf: new Date('2026-11-30T23:59:59.999Z'), buckets: { current: '0', total: '0' }, [partners]: [] });
    fireEvent.click(screen.getByRole('button', { name: button }));

    expect(card('As Of')).toBe('Nov 30, 2026');
  });

  it('shows the moment of the reconciliation in the time zone of the organization', () => {
    show('reconciliation', reconciliation('0'));
    fireEvent.click(screen.getByRole('button', { name: /Ledger reconciliation/ }));

    // Already the next day in UTC.
    expect(card('As Of')).toBe('Nov 17, 2026, 7:30 PM');
    expect(card('Mismatches')).toBe('0');
  });

  it('shows every decimal of inventory values, so that the rows add up to the total', () => {
    const stock = (sku: string, quantity: string, cost: string, value: string) =>
      ({ id: `stock-${sku}`, quantity, value, product: { id: sku, sku, name: sku, cost }, warehouse: { name: 'Main' } });
    show('inventoryValuation', {
      // The exact values are quantity x cost; only their sum is rounded.
      rows: [stock('A', '3.0000', '1.1111', '3.3333'), stock('B', '0.3333', '10.0003', '3.33309999'), stock('C', '1000.0000', '1.2500', '1250')],
      totalValue: '1256.67',
    });
    fireEvent.click(screen.getByRole('button', { name: /Inventory valuation/ }));

    expect(column('Unit Cost')).toEqual(['$1.1111', '$10.0003', '$1.25']);
    expect(column('Value')).toEqual(['$3.3333', '$3.33309999', '$1,250.00']);
    const sum = column('Value').reduce((total, value) => total + Number(value!.replace(/[$,]/g, '')), 0);
    expect(card('Total Value')).toBe(`$${sum.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
  });

  it('exports text that a spreadsheet would run as a formula as plain text, and numbers as numbers', () => {
    openLedger([
      ledgerLine('=HYPERLINK("https://example.test","Open")', '-100.0000'),
      ledgerLine('+1+2', '-200'),
      ledgerLine('-3+4', '0.5'),
      ledgerLine('@SUM(A1)', '1'),
      ledgerLine('\tTabbed', '2'),
      ledgerLine('\rReturned', '3'),
      ledgerLine('Ordinary text', '4'),
    ]);

    const csv = exportCsv();
    expect(csv('Description')).toEqual([
      '\'=HYPERLINK("https://example.test","Open")',
      '\'+1+2',
      '\'-3+4',
      '\'@SUM(A1)',
      '\'\tTabbed',
      '\'\rReturned',
      'Ordinary text',
    ]);
    expect(csv('Running Balance')).toEqual(['-100.0000', '-200', '0.5', '1', '2', '3', '4']);
  });
});
