import { describe, expect, it } from 'vitest';
import { isoDay } from '@/shared/business-date';
import { sumDecimals, toDecimal } from '@/shared/money';
import { seededRandom } from '@/test/random';
import { planReleases } from './release';

const day = (number: number) => new Date(Date.UTC(2026, 10, number));
const application = (paymentId: string, amount: number, appliedOn: number) => ({
  paymentId, amount: toDecimal(amount), appliedOn: day(appliedOn),
});
const planned = (...args: Parameters<typeof planReleases>) =>
  planReleases(...args).map(({ paymentId, amount, appliedOn }) => [paymentId, amount.toNumber(), isoDay(appliedOn)]);

describe('planReleases', () => {
  it('releases the last applications first, from the day of the credit note', () => {
    const applications = [application('first', 60, 2), application('last', 40, 9)];

    expect(planned(applications, toDecimal(30), day(12))).toEqual([['last', 30, '2026-11-12']]);
    expect(planned(applications, toDecimal(70), day(12))).toEqual([['last', 40, '2026-11-12'], ['first', 30, '2026-11-12']]);
  });

  it('never releases an application before it was made', () => {
    // The credit note is dated between the two payments, or the second one is a post-dated cheque.
    const applications = [application('first', 60, 2), application('last', 40, 9)];

    expect(planned(applications, toDecimal(70), day(5))).toEqual([['last', 40, '2026-11-09'], ['first', 30, '2026-11-05']]);
  });

  it('leaves out what earlier credit notes released', () => {
    const applications = [application('first', 60, 2), application('last', 40, 9), application('last', -25, 10)];

    expect(planned(applications, toDecimal(35), day(12))).toEqual([['last', 15, '2026-11-12'], ['first', 20, '2026-11-12']]);
    expect(() => planReleases(applications, toDecimal(75.01), day(12))).toThrow('do not add up');
  });

  it('leaves the invoice settled, not overpaid, on every day from the credit note on', () => {
    const random = seededRandom(1219);
    for (let round = 0; round < 300; round += 1) {
      const applications = Array.from({ length: random.integer(1, 5) }, (_, index) =>
        application(`payment-${random.integer(0, index)}`, random.integer(1, 90), random.integer(1, 20)));
      const paid = sumDecimals(applications.map(({ amount }) => amount));
      const credited = toDecimal(random.integer(1, paid.toNumber()));
      const creditedOn = random.integer(1, 25);
      const all = [
        ...applications,
        ...planReleases(applications, credited, day(creditedOn)).map((release) => ({ ...release, amount: release.amount.negated() })),
      ];

      for (let today = creditedOn; today <= 30; today += 1) {
        const applied = sumDecimals(all.filter(({ appliedOn }) => appliedOn <= day(today)).map(({ amount }) => amount));
        const open = paid.minus(credited).minus(applied);
        expect(open.isNegative(), `round ${round}, day ${today}: ${open}`).toBe(false);
        if (today >= 25) expect(open.isZero(), `round ${round}`).toBe(true);
      }
    }
  });
});
