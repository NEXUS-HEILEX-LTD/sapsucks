import { describe, expect, it } from 'vitest';
import { toDecimal } from '@/shared/money';
import { openBalance, settlement, settlementStatus } from './settlement';

const invoice = (paid: number, credited: number, total = 100) => ({
  total: toDecimal(total), paidAmount: toDecimal(paid), creditedAmount: toDecimal(credited), paidAt: null,
});

describe('invoice settlement', () => {
  it.each([
    [0, 0, 'SENT', 100],
    [30, 0, 'PARTIAL', 70],
    [100, 0, 'PAID', 0],
    // A credit note is no payment: it leaves less to pay.
    [0, 40, 'SENT', 60],
    [30, 40, 'PARTIAL', 30],
    [60, 40, 'PAID', 0],
    [0, 100, 'CREDITED', 0],
  ] as const)('with %d paid and %d credited of 100 is %s with %d to pay', (paid, credited, status, balance) => {
    expect(settlementStatus(invoice(paid, credited))).toBe(status);
    expect(openBalance(invoice(paid, credited))).toEqual(balance);
  });

  it('calls an invoice over nothing paid, as there is nothing to collect', () => {
    expect(settlementStatus(invoice(0, 0, 0))).toBe('PAID');
  });

  it('notes when an invoice was paid, and keeps that day while it stays paid', () => {
    expect(settlement(invoice(0, 0), { paidAmount: toDecimal(100) })).toEqual({ paidAmount: 100, status: 'PAID', paidAt: expect.any(Date) });
    const paid = { ...invoice(100, 0), paidAt: new Date('2026-11-02T10:00:00.000Z') };
    expect(settlement(paid, { paidAmount: toDecimal(60), creditedAmount: toDecimal(40) }))
      .toEqual({ paidAmount: 60, creditedAmount: 40, status: 'PAID', paidAt: paid.paidAt });
    expect(settlement(paid, { paidAmount: toDecimal(0), creditedAmount: toDecimal(100) }))
      .toEqual({ paidAmount: 0, creditedAmount: 100, status: 'CREDITED', paidAt: null });
  });
});
