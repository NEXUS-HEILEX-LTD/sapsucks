import type { Prisma } from '@prisma/client';
import { getAccountsByCode, postJournal } from '@/modules/finance/posting';
import type { TransactionClient } from '@/shared/db/erp';
import { roundMoney, toDecimal } from '@/shared/money';

export interface InventoryAdjustmentValue {
  delta: Prisma.Decimal;
  unitCost: Prisma.Decimal;
}

/**
 * Post the value effect of physical inventory gains and losses. Transfers never
 * call this helper because they do not change organization-wide inventory value.
 */
export async function postInventoryAdjustmentJournal(
  tx: TransactionClient,
  input: {
    orgId: string;
    actorId: string;
    referenceId: string;
    referenceType: string;
    description: string;
    date?: Date;
    values: InventoryAdjustmentValue[];
  }
) {
  let gains = toDecimal(0);
  let losses = toDecimal(0);

  for (const value of input.values) {
    const amount = roundMoney(value.delta.abs().times(value.unitCost));
    if (amount.isZero()) continue;
    if (value.delta.greaterThan(0)) gains = gains.plus(amount);
    if (value.delta.lessThan(0)) losses = losses.plus(amount);
  }

  if (gains.isZero() && losses.isZero()) return null;

  const accounts = await getAccountsByCode(tx, input.orgId, ['1200', '5100']);
  const inventoryAccountId = accounts.get('1200')!.id;
  const adjustmentExpenseAccountId = accounts.get('5100')!.id;

  return postJournal(tx, {
    orgId: input.orgId,
    createdBy: input.actorId,
    date: input.date,
    description: input.description,
    referenceType: input.referenceType,
    referenceId: input.referenceId,
    lines: [
      ...(gains.greaterThan(0)
        ? [{ accountId: inventoryAccountId, debit: gains, description: 'Inventory gain' }]
        : []),
      ...(losses.greaterThan(0)
        ? [{ accountId: inventoryAccountId, credit: losses, description: 'Inventory loss' }]
        : []),
      ...(losses.greaterThan(0)
        ? [{ accountId: adjustmentExpenseAccountId, debit: losses, description: 'Inventory adjustment expense' }]
        : []),
      ...(gains.greaterThan(0)
        ? [{ accountId: adjustmentExpenseAccountId, credit: gains, description: 'Inventory adjustment gain' }]
        : []),
    ],
  });
}
