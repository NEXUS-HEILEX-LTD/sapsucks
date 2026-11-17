export type PurchaseOrderLinePurpose = 'receive' | 'bill';

export interface PurchaseOrderLineRow {
  id: string;
  lineNumber?: number;
  quantity?: unknown;
  quantityReceived?: unknown;
  quantityBilled?: unknown;
  unitCost?: unknown;
  product?: { name?: unknown; sku?: unknown } | null;
}

// Quantities have at most 4 decimal places (Decimal(19,4) columns), so they are exact
// in ten-thousandths; doing the subtraction there avoids binary float noise.
const SCALE = 10_000;

function units(value: unknown): number {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) ? Math.round(numeric * SCALE) : 0;
}

/** Quantity still to receive (ordered - received) or to bill (received - billed). */
export function openQuantity(line: PurchaseOrderLineRow, purpose: PurchaseOrderLinePurpose): number {
  const open = purpose === 'receive'
    ? units(line.quantity) - units(line.quantityReceived)
    : units(line.quantityReceived) - units(line.quantityBilled);
  return Math.max(0, open) / SCALE;
}

export function sortedOrderLines(lines: PurchaseOrderLineRow[] | undefined): PurchaseOrderLineRow[] {
  return [...(lines ?? [])].sort((a, b) => (a.lineNumber ?? 0) - (b.lineNumber ?? 0));
}

export function purchaseOrderLineLabel(line: PurchaseOrderLineRow, purpose: PurchaseOrderLinePurpose): string {
  const product = line.product?.name ? String(line.product.name) : 'Product';
  const sku = line.product?.sku ? ` (${String(line.product.sku)})` : '';
  const open = openQuantity(line, purpose);
  const action = purpose === 'receive' ? 'to receive' : 'received, unbilled';
  return `#${line.lineNumber ?? '?'} · ${product}${sku} · ${open} ${action}`;
}

/** Form values for one receipt or bill line taken from a purchase order line. */
export function lineValuesFor(
  line: PurchaseOrderLineRow,
  purpose: PurchaseOrderLinePurpose
): Record<string, string | number> {
  return {
    orderLineId: line.id,
    quantity: openQuantity(line, purpose),
    ...(purpose === 'bill' ? { unitCost: Number(line.unitCost ?? 0) } : {}),
  };
}

/** One form line per purchase order line that still has an open quantity. */
export function openLineValues(
  lines: PurchaseOrderLineRow[] | undefined,
  purpose: PurchaseOrderLinePurpose
): Array<Record<string, string | number>> {
  return sortedOrderLines(lines)
    .filter((line) => openQuantity(line, purpose) > 0)
    .map((line) => lineValuesFor(line, purpose));
}
