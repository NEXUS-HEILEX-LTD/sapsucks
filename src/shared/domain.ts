export class DomainError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'BAD_REQUEST'
      | 'CONFLICT'
      | 'FORBIDDEN'
      | 'NOT_FOUND' = 'BAD_REQUEST'
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function decimal(value: unknown): number {
  return Number(value ?? 0);
}

export function calculateDocumentTotals(
  lines: Array<{ quantity: number; unitPrice: number; discount?: number }>,
  taxRate = 0
) {
  if (lines.length === 0) {
    throw new DomainError('At least one line is required');
  }

  for (const line of lines) {
    if (line.quantity <= 0 || line.unitPrice < 0) {
      throw new DomainError('Quantities must be positive and prices cannot be negative');
    }
    if ((line.discount ?? 0) < 0 || (line.discount ?? 0) > 100) {
      throw new DomainError('Discount must be between 0 and 100');
    }
  }

  if (taxRate < 0 || taxRate > 100) {
    throw new DomainError('Tax rate must be between 0 and 100');
  }

  const lineTotals = lines.map((line) =>
    money(line.quantity * line.unitPrice * (1 - (line.discount ?? 0) / 100))
  );
  const subtotal = money(lineTotals.reduce((sum, value) => sum + value, 0));
  const taxAmount = money(subtotal * (taxRate / 100));
  return { lineTotals, subtotal, taxAmount, total: money(subtotal + taxAmount) };
}

