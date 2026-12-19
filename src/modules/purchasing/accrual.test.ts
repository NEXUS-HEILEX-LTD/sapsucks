import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { roundMoney, sumDecimals, ZERO, type Decimal } from '@/shared/money';
import { seededRandom, type SeededRandom } from '@/test/random';
import { accruedBalance, leftoverAfterReversal, valueToAccrue, valueToClear } from './accrual';

const d = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value);
const cents = (value: Decimal) => value.toFixed(2);

interface Receipt { quantityReceived: Decimal; unitCost: Decimal; accruedValue: Decimal }
interface Bill { quantity: Decimal; total: Decimal; clearedValue: Decimal }

/**
 * A purchase-order line, its documents in effect, and the ledger balances (debits less credits)
 * after posting them as the receipt and bill services do.
 */
class PostedLine {
  receiptLines: Receipt[] = [];
  billLines: Bill[] = [];
  accrualRounding = ZERO;
  ledger = { inventory: ZERO, accrual: ZERO, payables: ZERO, rounding: ZERO };

  constructor(readonly unitCost: Decimal) {}

  get quantityReceived() {
    return sumDecimals(this.receiptLines.map((line) => line.quantityReceived));
  }

  get quantityBilled() {
    return sumDecimals(this.billLines.map((line) => line.quantity));
  }

  get unbilled() {
    return this.quantityReceived.minus(this.quantityBilled);
  }

  private post(entry: Partial<Record<keyof PostedLine['ledger'], Decimal>>) {
    expect(sumDecimals(Object.values(entry)).toFixed(4)).toBe('0.0000');
    for (const [account, amount] of Object.entries(entry)) {
      const key = account as keyof PostedLine['ledger'];
      this.ledger[key] = this.ledger[key].plus(amount);
    }
  }

  receive(quantity: Prisma.Decimal.Value) {
    const accruedValue = valueToAccrue(this, d(quantity));
    const receipt = { quantityReceived: d(quantity), unitCost: this.unitCost, accruedValue };
    this.post({ inventory: accruedValue, accrual: accruedValue.negated() });
    this.receiptLines.push(receipt);
    return receipt;
  }

  bill(quantity: Prisma.Decimal.Value) {
    const total = roundMoney(d(quantity).times(this.unitCost));
    const clearedValue = valueToClear(this, d(quantity));
    const bill = { quantity: d(quantity), total, clearedValue };
    this.post({ accrual: clearedValue, rounding: total.minus(clearedValue), payables: total.negated() });
    this.billLines.push(bill);
    return bill;
  }

  reverse(receipt: Receipt) {
    const leftover = leftoverAfterReversal(this, receipt);
    this.post({ inventory: receipt.accruedValue.negated(), accrual: receipt.accruedValue });
    this.post({ accrual: leftover, rounding: leftover.negated() });
    this.receiptLines = this.receiptLines.filter((line) => line !== receipt);
    this.accrualRounding = this.accrualRounding.plus(leftover);
  }

  cancel(bill: Bill) {
    this.post({
      accrual: bill.clearedValue.negated(),
      rounding: bill.clearedValue.minus(bill.total),
      payables: bill.total,
    });
    this.billLines = this.billLines.filter((line) => line !== bill);
  }
}

describe('goods received not invoiced', () => {
  it('holds the value of the goods that are not billed yet, however receipts and bills are split', () => {
    const line = new PostedLine(d('0.125'));
    expect([line.receive(1), line.receive(1), line.receive(1)].map((receipt) => cents(receipt.accruedValue)))
      .toEqual(['0.13', '0.12', '0.13']);

    expect([2, 1, 0].map((left) => {
      line.bill(1);
      return [left, cents(accruedBalance(line))];
    })).toEqual([[2, '0.25'], [1, '0.13'], [0, '0.00']]);
    // The vendor charges 0.13 three times: the cent more than was received goes to rounding.
    expect(cents(line.ledger.rounding)).toBe('0.01');
  });

  it('clears the line after an earlier bill is cancelled and the goods are billed again', () => {
    for (const cancelled of [0, 1]) {
      const line = new PostedLine(d('0.125'));
      line.receive(2);
      const bills = [line.bill(1), line.bill(1)];
      line.cancel(bills[cancelled]);
      line.bill(1);

      expect(cents(line.ledger.accrual)).toBe('0.00');
    }
  });

  it('values goods received again by what the receipts in effect posted', () => {
    const line = new PostedLine(d('0.125'));
    const earlier = line.receive(1);
    line.receive(1);
    line.reverse(earlier);

    expect(cents(line.receive(1).accruedValue)).toBe('0.13');
    expect(cents(line.ledger.inventory)).toBe('0.25');
    line.bill(2);
    expect(cents(line.ledger.accrual)).toBe('0.00');
    expect(cents(line.ledger.rounding)).toBe('0.00');
  });

  it('moves what a reversal would leave behind to rounding, and back when that bill is undone too', () => {
    const line = new PostedLine(d('0.125'));
    const [first, second] = [line.receive(1), line.receive(1)];
    const [kept, cancelled] = [line.bill(1), line.bill(1)];
    line.cancel(cancelled);

    // Goods worth 0.13 remain, and the bill for them took out 0.12.
    expect(cents(leftoverAfterReversal(line, second))).toBe('0.01');
    line.reverse(second);
    expect(cents(line.ledger.accrual)).toBe('0.00');

    line.cancel(kept);
    expect(leftoverAfterReversal(line, first).toFixed(2)).toBe('-0.01');
    line.reverse(first);
    expect(Object.values(line.ledger).map(cents)).toEqual(['0.00', '0.00', '0.00', '0.00']);
  });

  it('reads lines saved without their amounts as worth their rounded value', () => {
    const line = {
      unitCost: d('0.125'),
      quantityReceived: d(3),
      quantityBilled: d(1),
      accrualRounding: ZERO,
      receiptLines: [{ quantityReceived: d(3), unitCost: d('0.125'), accruedValue: null }],
      billLines: [{ total: d('0.13'), clearedValue: null }],
    };

    expect(cents(accruedBalance(line))).toBe('0.25');
    expect(cents(valueToAccrue(line, d(1)))).toBe('0.12');
    expect(cents(valueToClear(line, d(2)))).toBe('0.25');
  });

  // Quantities and costs have up to four decimals, down to units worth far less than a cent.
  const quantity = (random: SeededRandom) =>
    random.chance(0.5) ? d(random.integer(1, 4)) : d(random.integer(1, 40_000)).dividedBy(10_000);
  const unitCost = (random: SeededRandom) =>
    d(random.integer(1, random.pick([50, 5_000, 200_000]))).dividedBy(10_000);

  /** Runs random steps on one line, checking the ledger after each, then bills the rest or undoes everything. */
  function runSequence(random: SeededRandom, line: PostedLine, steps: string[]) {
    const check = () => {
      const { inventory, accrual, payables, rounding } = line.ledger;
      // Inventory holds what the receipts in effect posted, and payables what the vendor billed.
      expect({ accrual: cents(accrual.negated()), inventory: cents(inventory), payables: cents(payables.negated()) }).toEqual({
        accrual: line.unbilled.isZero() ? '0.00' : cents(accruedBalance(line)),
        inventory: cents(sumDecimals(line.receiptLines.map((receipt) => receipt.accruedValue))),
        payables: cents(sumDecimals(line.billLines.map((bill) => bill.total))),
      });
      // Only cents are rounding differences: at most two for each step.
      expect(rounding.abs().lessThanOrEqualTo(d(steps.length).times('0.02'))).toBe(true);
    };

    for (let step = 0; step < 25; step += 1) {
      const action = random.pick(['receive', 'receive', 'bill', 'bill', 'reverse', 'cancel']);
      const reversible = line.receiptLines.filter((receipt) => receipt.quantityReceived.lessThanOrEqualTo(line.unbilled));
      if (action === 'receive') {
        const received = quantity(random);
        steps.push(`receive ${received}`);
        expect(line.receive(received).accruedValue.isNegative()).toBe(false);
        // Receiving makes up for receipts undone out of order: nothing received goes unvalued.
        const worth = roundMoney(line.quantityReceived.times(line.unitCost));
        expect(line.ledger.inventory.greaterThanOrEqualTo(worth)).toBe(true);
      } else if (action === 'bill' && line.unbilled.greaterThan(0)) {
        const part = quantity(random);
        const billed = part.greaterThan(line.unbilled) || random.chance(0.3) ? line.unbilled : part;
        steps.push(`bill ${billed}`);
        line.bill(billed);
      } else if (action === 'reverse' && reversible.length > 0) {
        const receipt = random.pick(reversible);
        steps.push(`reverse receipt of ${receipt.quantityReceived}`);
        line.reverse(receipt);
      } else if (action === 'cancel' && line.billLines.length > 0) {
        const bill = random.pick(line.billLines);
        steps.push(`cancel bill for ${bill.quantity}`);
        line.cancel(bill);
      } else {
        continue;
      }
      check();
    }

    if (random.chance(0.5)) {
      steps.push('bill the rest');
      if (line.unbilled.greaterThan(0)) line.bill(line.unbilled);
      check();
    } else {
      steps.push('undo everything');
      while (line.billLines.length > 0) line.cancel(random.pick(line.billLines));
      while (line.receiptLines.length > 0) line.reverse(random.pick(line.receiptLines));
      expect(Object.values(line.ledger).map(cents)).toEqual(['0.00', '0.00', '0.00', '0.00']);
    }
  }

  it('never strands a cent in any order of receiving, reversing, billing and cancelling', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = seededRandom(seed);
      const line = new PostedLine(unitCost(random));
      const steps: string[] = [];
      try {
        runSequence(random, line, steps);
      } catch (error) {
        throw new Error(`Seed ${seed}, unit cost ${line.unitCost}: ${steps.join(', ')}: ${(error as Error).message}`, { cause: error });
      }
    }
  });
});
