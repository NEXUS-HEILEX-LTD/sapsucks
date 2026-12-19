import { describe, expect, it } from 'vitest';
import { toDecimal } from '@/shared/money';
import { openBalance, settlement, settlementStatus } from './settlement';

const invoice = (paid: number, credited: number, writtenOff = 0, total = 100) => ({
  total: toDecimal(total), paidAmount: toDecimal(paid), creditedAmount: toDecimal(credited), writtenOffAmount: toDecimal(writtenOff), paidAt: null,
});

describe('invoice settlement', () => {
  it.each([
    [0, 0, 0, 'SENT', 100],
    [30, 0, 0, 'PARTIAL', 70],
    [100, 0, 0, 'PAID', 0],
    // A credit note is no payment: it leaves less to pay.
    [0, 40, 0, 'SENT', 60],
    [30, 40, 0, 'PARTIAL', 30],
    [60, 40, 0, 'PAID', 0],
    [0, 100, 0, 'CREDITED', 0],
    // Neither is a write-off: what is written off was not paid.
    [0, 0, 25, 'SENT', 75],
    [30, 0, 25, 'PARTIAL', 45],
    [0, 0, 100, 'WRITTEN_OFF', 0],
    [99.5, 0, 0.5, 'WRITTEN_OFF', 0],
    [0, 60, 40, 'WRITTEN_OFF', 0],
  ] as const)('with %d paid, %d credited and %d written off of 100 is %s with %d to pay', (paid, credited, writtenOff, status, balance) => {
    expect(settlementStatus(invoice(paid, credited, writtenOff))).toBe(status);
    expect(openBalance(invoice(paid, credited, writtenOff))).toEqual(balance);
  });

  it('calls an invoice over nothing paid, as there is nothing to collect', () => {
    expect(settlementStatus(invoice(0, 0, 0, 0))).toBe('PAID');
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
