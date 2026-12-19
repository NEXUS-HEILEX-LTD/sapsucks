import { describe, expect, it } from 'vitest';
import {
  allocationTotals,
  applicationsFrom,
  autoAllocate,
  centsToAmount,
  openBalanceCents,
  toCents,
} from './payment-allocation';

describe('payment allocation', () => {
  it('works in whole cents', () => {
    expect(toCents('0.29')).toBe(29);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents('abc')).toBe(0);
    expect(centsToAmount(1005)).toBe('10.05');
    expect(openBalanceCents({ total: '110.10', paidAmount: '20.05' })).toBe(9005);
    expect(openBalanceCents({ total: '10', paidAmount: '10' })).toBe(0);
    expect(openBalanceCents({ total: '110.10', paidAmount: '20.05', creditedAmount: '0.05', writtenOffAmount: '10' })).toBe(8000);
  });

  it('allocates oldest documents first until the payment runs out', () => {
    expect(autoAllocate(10_000, [
      { id: 'oldest', balanceCents: 3_000 },
      { id: 'settled', balanceCents: 0 },
      { id: 'middle', balanceCents: 5_000 },
      { id: 'newest', balanceCents: 4_000 },
    ])).toEqual({ oldest: '30.00', middle: '50.00', newest: '20.00' });
  });

  it('leaves the remainder of a large payment on account', () => {
    const allocations = autoAllocate(10_000, [{ id: 'only', balanceCents: 2_550 }]);

    expect(allocations).toEqual({ only: '25.50' });
    expect(allocationTotals(10_000, allocations)).toEqual({
      appliedCents: 2_550,
      unappliedCents: 7_450,
      overApplied: false,
    });
  });

  it('flags allocations above the amount available', () => {
    expect(allocationTotals(1_000, { a: '6', b: '4.01' })).toMatchObject({ overApplied: true, unappliedCents: -1 });
  });

  it('turns allocations into API applications, skipping blanks and zeros', () => {
    expect(applicationsFrom({ a: '12.50', b: '', c: '0', d: '0.07' }, 'invoiceId')).toEqual([
      { invoiceId: 'a', amount: 12.5 },
      { invoiceId: 'd', amount: 0.07 },
    ]);
  });
});
