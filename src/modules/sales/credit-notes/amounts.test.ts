import { describe, expect, it } from 'vitest';
import { calculateDocumentTotals } from '@/shared/domain';
import { sumDecimals, toDecimal, ZERO } from '@/shared/money';
import { seededRandom } from '@/test/random';
import { creditAmounts, returnedCost, type CreditRequest } from './amounts';

type Totals = ReturnType<typeof creditAmounts>;

/** An issued invoice with line-1, line-2 and so on, which keeps track of what is credited. */
function issuedInvoice(inputs: Array<{ quantity: number; unitPrice: number; discount?: number }>, taxRate = 0) {
  const totals = calculateDocumentTotals(inputs, taxRate);
  const invoice = {
    ...totals,
    invoiceNumber: 'INV-000001',
    lines: totals.lines.map((line, index) => ({
      ...line,
      id: `line-${index + 1}`,
      name: `Item ${index + 1}`,
      product: { name: 'Renamed since' },
      total: totals.lineTotals[index],
      creditedQuantity: ZERO,
      creditedTotal: ZERO,
    })),
    creditNotes: [] as Array<{ subtotal: Totals['subtotal']; taxAmount: Totals['taxAmount']; lines: Array<{ invoiceLineId: string; unitPrice: Totals['total'] }> }>,
  };
  const count = (credit: Totals, sign: 1 | -1) => {
    for (const { invoiceLine, quantity, total } of credit.lines) {
      const line = invoice.lines.find((candidate) => candidate.id === invoiceLine.id)!;
      line.creditedQuantity = line.creditedQuantity.plus(quantity.times(sign));
      line.creditedTotal = line.creditedTotal.plus(total.times(sign));
    }
  };
  return {
    invoice,
    credit(requests: CreditRequest[]) {
      const credit = creditAmounts(invoice, requests);
      const note = { ...credit, lines: credit.lines.map((line) => ({ invoiceLineId: line.invoiceLine.id, unitPrice: line.unitPrice })) };
      invoice.creditNotes.push(note);
      count(credit, 1);
      return Object.assign(credit, {
        cancel() {
          invoice.creditNotes.splice(invoice.creditNotes.indexOf(note), 1);
          count(credit, -1);
        },
      });
    },
  };
}

const figures = ({ subtotal, taxAmount, total }: Totals) => [subtotal, taxAmount, total].map((amount) => amount.toFixed(2));

describe('creditAmounts', () => {
  it('credits part of an invoice at its prices, discounts and tax rate', () => {
    const { credit } = issuedInvoice([{ quantity: 10, unitPrice: 20, discount: 10 }, { quantity: 1, unitPrice: 5 }], 8.875);

    const part = credit([{ invoiceLineId: 'line-1', quantity: 3 }]);

    expect(part.lines).toMatchObject([{ quantity: 3, unitPrice: 20, discount: 10, total: 54 }]);
    expect(figures(part)).toEqual(['54.00', '4.79', '58.79']);
  });

  it('credits less than the price for a price reduction', () => {
    const { credit } = issuedInvoice([{ quantity: 10, unitPrice: 20, discount: 10 }], 10);

    expect(figures(credit([{ invoiceLineId: 'line-1', quantity: 10, unitPrice: 2 }]))).toEqual(['18.00', '1.80', '19.80']);
  });

  it('gives the last credit note of an invoice the cents that the others left', () => {
    // Three at 33.333 are 100.00, but one is 33.33; a third of the tax of 8.88 is 2.96.
    const { credit } = issuedInvoice([{ quantity: 3, unitPrice: 33.333 }], 8.875);
    const one = () => figures(credit([{ invoiceLineId: 'line-1', quantity: 1 }]));

    expect([one(), one(), one()]).toEqual([['33.33', '2.96', '36.29'], ['33.33', '2.96', '36.29'], ['33.34', '2.96', '36.30']]);
  });

  it('works the cents out again when an earlier credit note was cancelled', () => {
    const { credit } = issuedInvoice([{ quantity: 3, unitPrice: 33.333 }], 8.875);
    const first = credit([{ invoiceLineId: 'line-1', quantity: 1 }]);
    credit([{ invoiceLineId: 'line-1', quantity: 1 }]);
    first.cancel();

    expect(figures(credit([{ invoiceLineId: 'line-1', quantity: 2 }]))).toEqual(['66.67', '5.92', '72.59']);
  });

  it('does not credit what a price reduction left uncredited with the last unit', () => {
    const { credit } = issuedInvoice([{ quantity: 2, unitPrice: 50 }], 10);
    credit([{ invoiceLineId: 'line-1', quantity: 1, unitPrice: 5 }]);

    expect(figures(credit([{ invoiceLineId: 'line-1', quantity: 1 }]))).toEqual(['50.00', '5.00', '55.00']);
  });

  it('never credits more units than were invoiced, or at a higher price', () => {
    const { credit } = issuedInvoice([{ quantity: 2.5, unitPrice: 20 }]);
    expect(() => credit([{ invoiceLineId: 'line-1', quantity: 2.5001 }])).toThrow('Only 2.5 of the 2.5 Item 1 on INV-000001 can still be credited');
    expect(() => credit([{ invoiceLineId: 'line-1', quantity: 1, unitPrice: 20.0001 }])).toThrow('Item 1 was invoiced at 20, so it cannot be credited at 20.0001');
    expect(() => credit([{ invoiceLineId: 'line-1', quantity: 1 }, { invoiceLineId: 'line-1', quantity: 1 }])).toThrow('only once');
    expect(() => credit([{ invoiceLineId: 'line-9', quantity: 1 }])).toThrow('Invoice line not found');

    // Units credited at a lower price count as well.
    credit([{ invoiceLineId: 'line-1', quantity: 2, unitPrice: 1 }]);
    expect(() => credit([{ invoiceLineId: 'line-1', quantity: 1 }])).toThrow('Only 0.5 of the 2.5 Item 1');
    credit([{ invoiceLineId: 'line-1', quantity: 0.5 }]);
    expect(() => credit([{ invoiceLineId: 'line-1', quantity: 0.0001 }])).toThrow('Item 1 on INV-000001 has already been credited');
  });

  it('credits an invoice exactly, however it is split up and whatever is cancelled in between', () => {
    const random = seededRandom(141000);
    for (let round = 0; round < 400; round += 1) {
      const { invoice, credit } = issuedInvoice(
        Array.from({ length: random.integer(1, 4) }, () => ({
          quantity: random.chance(0.5) ? random.integer(1, 12) : random.integer(1, 120_000) / 10_000,
          unitPrice: random.chance(0.1) ? 0 : random.integer(1, 900_000) / random.pick([100, 10_000]),
          discount: random.chance(0.5) ? 0 : random.integer(1, 10_000) / 100,
        })),
        random.pick([0, 7, 8.875, 19, 20, 100])
      );
      const context = `round ${round}`;
      const left = () => invoice.lines.filter((line) => line.creditedQuantity.lessThan(line.quantity));
      const notes: Array<ReturnType<typeof credit>> = [];
      const check = () => {
        for (const line of invoice.lines) {
          expect(line.creditedQuantity.greaterThan(line.quantity), context).toBe(false);
          expect(line.creditedTotal.greaterThan(line.total), context).toBe(false);
        }
        for (const amount of ['subtotal', 'taxAmount', 'total'] as const) {
          const credited = sumDecimals(notes.map((note) => note[amount]));
          expect(credited.greaterThan(invoice[amount]), `${context}: ${amount}`).toBe(false);
          if (left().length === 0) expect(credited.toFixed(2), `${context}: ${amount}`).toBe(invoice[amount].toFixed(2));
        }
      };

      for (let step = 0; step < 6; step += 1) {
        if (notes.length > 0 && random.chance(0.3)) {
          notes.splice(random.integer(0, notes.length - 1), 1)[0].cancel();
        } else if (left().length > 0) {
          const chosen = left().filter(() => random.chance(0.6));
          if (chosen.length === 0) continue;
          notes.push(credit(chosen.map((line) => {
            const rest = line.quantity.minus(line.creditedQuantity);
            const part = rest.times(random.integer(1, 4)).dividedBy(4).toDecimalPlaces(4);
            return { invoiceLineId: line.id, quantity: part.isZero() ? rest : part };
          })));
        }
        check();
      }
      if (left().length > 0) {
        notes.push(credit(left().map((line) => ({ invoiceLineId: line.id, quantity: line.quantity.minus(line.creditedQuantity) }))));
      }
      check();
    }
  });
});

describe('returnedCost', () => {
  const back = (quantity: number, unitCost: number | null) => ({ quantity: toDecimal(quantity), unitCost: unitCost === null ? null : toDecimal(unitCost) });

  it('is the cost the goods were shipped at, for those that came back', () => {
    expect(returnedCost([back(2, 4.3333), back(5, null)], [])).toEqual(8.67);
  });

  it('adds up to the cost posted for the shipment once everything is back', () => {
    // 3 at 4.3333 were shipped for 13.00; a third of it is 4.33.
    const first = { returnedCost: returnedCost([back(1, 4.3333)], []), lines: [back(1, 4.3333)] };
    const second = { returnedCost: returnedCost([back(1, 4.3333)], [first]), lines: [back(1, 4.3333)] };

    expect([first.returnedCost, second.returnedCost, returnedCost([back(1, 4.3333)], [first, second])]).toEqual([4.33, 4.34, 4.33]);
  });

  it('is never negative when a cancelled return left a cent too much', () => {
    expect(returnedCost([back(1, 0.001)], [{ returnedCost: toDecimal(0.34), lines: [back(1, 0.333)] }])).toEqual(0);
  });
});
