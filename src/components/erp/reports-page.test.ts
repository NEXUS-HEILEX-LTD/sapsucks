import { describe, expect, it } from 'vitest';
import { reportRows } from './reports-page';

describe('report rows', () => {
  it('lists cash flow lines under their activity', () => {
    expect(reportRows('cashFlow', {
      sections: [
        { activity: 'OPERATING', label: 'Operating activities', lines: [{ code: '1100', name: 'Accounts Receivable', amount: '900' }] },
        { activity: 'INVESTING', label: 'Investing activities', lines: [] },
        { activity: 'FINANCING', label: 'Financing activities', lines: [{ code: '3000', name: 'Owner Equity', amount: '500' }] },
      ],
    })).toEqual([
      { activity: 'Operating activities', code: '1100', account: 'Accounts Receivable', amount: '900' },
      { activity: 'Financing activities', code: '3000', account: 'Owner Equity', amount: '500' },
    ]);
  });

  it('shows tax detail by direction and rate, including manual adjustments', () => {
    expect(reportRows('taxSummary', {
      rates: [
        { direction: 'OUTPUT', taxRate: '7.25', taxableAmount: '100', taxAmount: '7.25', postings: 1 },
        { direction: 'INPUT', taxRate: null, taxableAmount: '0', taxAmount: '2.05', postings: 0 },
      ],
    })).toEqual([
      { direction: 'Sales (output tax)', rate: '7.25%', taxableAmount: '100', taxAmount: '7.25', postings: 1 },
      { direction: 'Purchases (input tax)', rate: 'Other (manual journals)', taxableAmount: '0', taxAmount: '2.05', postings: 0 },
    ]);
  });

  it('shows each control account against its sub-ledger', () => {
    expect(reportRows('reconciliation', {
      rows: [{
        code: '1100', name: 'Accounts Receivable', subledger: 'Open invoice balances less unapplied customer payments',
        ledgerBalance: '50', subledgerBalance: '40', difference: '10', status: 'OUT_OF_BALANCE',
      }],
    })).toEqual([{
      code: '1100', account: 'Accounts Receivable', subledger: 'Open invoice balances less unapplied customer payments',
      ledgerBalance: '50', subledgerBalance: '40', difference: '10', result: 'Out of balance',
    }]);
  });
});
