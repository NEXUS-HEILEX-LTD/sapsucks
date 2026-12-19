import { describe, expect, it } from 'vitest';
import { toDecimal } from '@/shared/money';
import { seededRandom } from '@/test/random';
import { averageWith, averageWithout } from './returns';

const d = toDecimal;

describe('average cost of returned goods', () => {
  it('weighs the goods that come back by the cost they were shipped at', () => {
    // Ten units at 5.00, and two that left at 3.50: 57.00 for twelve.
    expect(averageWith(d(10), d(5), d(2), d(7))).toEqual(4.75);
    // Everything was sold: what comes back is all there is.
    expect(averageWith(d(0), d(5), d(3), d('12.9999'))).toEqual(4.3333);
  });

  it('is restored exactly when the goods leave again and nothing else happened', () => {
    const random = seededRandom(20261219);
    for (let round = 0; round < 500; round += 1) {
      const [onHand, quantity] = [random.integer(0, 40), random.integer(1, 4000)].map((units) => d(units).dividedBy(random.pick([1, 4, 1000])));
      const [before, shipped] = [random.integer(0, 900_000), random.integer(0, 900_000)].map((cost) => d(cost).dividedBy(10_000));
      const value = quantity.times(shipped);
      const after = averageWith(onHand, before, quantity, value);
      const context = `${onHand} at ${before}, ${quantity} back at ${shipped}`;

      expect(averageWithout(onHand.plus(quantity), after, quantity, value, before)?.toString(), context).toBe(before.toString());
    }
  });

  it('keeps the rest of the stock at its value if other stock came or went meanwhile', () => {
    // 1 unit came back at 10.00; since then the stock has become 5 units at 6.00, worth 30.00.
    expect(averageWithout(d(5), d(6), d(1), d(10), d(4))).toEqual(5);
    // Only units of the same cost are left.
    expect(averageWithout(d(1), d(10), d(1), d(10), d(4))).toEqual(4);
  });

  it.each([
    ['nothing stays that could carry the difference', 1, 6],
    ['what stays is worth less than the difference', 2, 4],
  ])('gives none when %s', (_reason, onHand, cost) => {
    expect(averageWithout(d(onHand), d(cost), d(1), d(10), d(4))).toBeNull();
  });
});
