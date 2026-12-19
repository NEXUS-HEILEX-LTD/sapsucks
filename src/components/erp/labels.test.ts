import { describe, expect, it } from 'vitest';
import { describeAction, describeCode } from './labels';

describe('describeCode', () => {
  it.each([
    ['BANK_TRANSFER', 'Bank transfer'],
    ['PURCHASE_RECEIPT_REVERSAL', 'Purchase receipt reversal'],
    ['CASH', 'Cash'],
    ['PurOrder', 'Purchase order'],
    ['FIN_PAYMENT', 'Payment'],
    ['OPENING_INVOICE', 'Opening invoice'],
    ['OPENING_INVENTORY', 'Opening stock'],
    ['InvOpeningStock', 'Opening stock'],
  ])('puts %s into words', (code, words) => {
    expect(describeCode(code)).toBe(words);
  });

  it.each(['ACH', 'Wire to savings', 'Lease 2026', ''])('keeps %j as it was written', (text) => {
    expect(describeCode(text)).toBe(text);
  });
});

describe('describeAction', () => {
  it('says what was done, also for actions added later', () => {
    expect(describeAction('CREATE_FROM_ORDER')).toBe('Created from order');
    expect(describeAction('SOMETHING_NEW')).toBe('Something new');
  });
});
