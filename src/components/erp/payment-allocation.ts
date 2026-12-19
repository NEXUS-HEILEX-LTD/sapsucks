/*
 * Payment allocation in the browser works in integer cents: amounts are entered and shown with
 * two decimals, and the server re-checks everything with exact decimals.
 */

export function toCents(value: unknown): number {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) ? Math.round(numeric * 100) : 0;
}

export function centsToAmount(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** What is still to pay. Only invoices can be credited or written off. */
export function openBalanceCents(document: {
  total?: unknown;
  paidAmount?: unknown;
  creditedAmount?: unknown;
  writtenOffAmount?: unknown;
}): number {
  const settled = toCents(document.paidAmount) + toCents(document.creditedAmount) + toCents(document.writtenOffAmount);
  return Math.max(0, toCents(document.total) - settled);
}

export interface OpenDocument {
  id: string;
  balanceCents: number;
}

/** Fills documents in the given order (oldest due first) until the amount runs out. */
export function autoAllocate(amountCents: number, documents: OpenDocument[]): Record<string, string> {
  const allocations: Record<string, string> = {};
  let remaining = Math.max(0, amountCents);
  for (const document of documents) {
    if (remaining <= 0) break;
    const applied = Math.min(remaining, document.balanceCents);
    if (applied <= 0) continue;
    allocations[document.id] = centsToAmount(applied);
    remaining -= applied;
  }
  return allocations;
}

export function allocationTotals(availableCents: number, allocations: Record<string, string>) {
  const appliedCents = Object.values(allocations).reduce((sum, value) => sum + Math.max(0, toCents(value)), 0);
  return {
    appliedCents,
    unappliedCents: availableCents - appliedCents,
    overApplied: appliedCents > availableCents,
  };
}

/** Allocation entries with an amount, as API applications. */
export function applicationsFrom<K extends 'invoiceId' | 'billId'>(
  allocations: Record<string, string>,
  key: K
): Array<Record<K, string> & { amount: number }> {
  return Object.entries(allocations)
    .map(([id, value]) => ({ id, cents: toCents(value) }))
    .filter(({ cents }) => cents > 0)
    .map(({ id, cents }) => ({ [key]: id, amount: cents / 100 }) as Record<K, string> & { amount: number });
}
