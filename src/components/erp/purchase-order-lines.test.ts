import { describe, expect, it } from 'vitest';
import {
  lineValuesFor,
  openLineValues,
  openQuantity,
  purchaseOrderLineLabel,
} from './purchase-order-lines';

const lines = [
  { id: 'line-2', lineNumber: 2, quantity: '3', quantityReceived: '3', quantityBilled: '1', unitCost: '4.5', product: { name: 'Bracket', sku: 'BR-2' } },
  { id: 'line-1', lineNumber: 1, quantity: '5.3', quantityReceived: '2.1', quantityBilled: '2.1', unitCost: '8', product: { name: 'Widget', sku: 'W-1' } },
];

describe('purchase order line picking', () => {
  it('computes open quantities exactly for receiving and billing', () => {
    // 5.3 - 2.1 is 3.1999999999999997 in binary floating point.
    expect(openQuantity(lines[1], 'receive')).toBe(3.2);
    expect(openQuantity(lines[1], 'bill')).toBe(0);
    expect(openQuantity(lines[0], 'receive')).toBe(0);
    expect(openQuantity(lines[0], 'bill')).toBe(2);
  });

  it('labels a line with its number, product and open quantity', () => {
    expect(purchaseOrderLineLabel(lines[1], 'receive')).toBe('#1 · Widget (W-1) · 3.2 to receive');
    expect(purchaseOrderLineLabel(lines[0], 'bill')).toBe('#2 · Bracket (BR-2) · 2 received, unbilled');
  });

  it('pre-fills the open quantity, and the unit cost for bills', () => {
    expect(lineValuesFor(lines[1], 'receive')).toEqual({ orderLineId: 'line-1', quantity: 3.2 });
    expect(lineValuesFor(lines[0], 'bill')).toEqual({ orderLineId: 'line-2', quantity: 2, unitCost: 4.5 });
  });

  it('offers only lines with an open quantity, in line-number order', () => {
    expect(openLineValues(lines, 'receive')).toEqual([{ orderLineId: 'line-1', quantity: 3.2 }]);
    expect(openLineValues(lines, 'bill')).toEqual([{ orderLineId: 'line-2', quantity: 2, unitCost: 4.5 }]);
    expect(openLineValues(undefined, 'bill')).toEqual([]);
  });
});
