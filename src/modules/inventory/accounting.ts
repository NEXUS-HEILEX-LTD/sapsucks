import type { Prisma } from '@prisma/client';
import { getAccountsByCode, postJournal } from '@/modules/finance/posting';
import type { TransactionClient } from '@/shared/db/erp';
import { money } from '@/shared/domain';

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
  let gains = 0;
  let losses = 0;

  for (const value of input.values) {
    const amount = money(value.delta.abs().times(value.unitCost).toNumber());
    if (amount === 0) continue;
    if (value.delta.isPositive()) gains = money(gains + amount);
    if (value.delta.isNegative()) losses = money(losses + amount);
  }

  if (gains === 0 && losses === 0) return null;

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
      ...(gains > 0
        ? [{ accountId: inventoryAccountId, debit: gains, description: 'Inventory gain' }]
        : []),
      ...(losses > 0
        ? [{ accountId: inventoryAccountId, credit: losses, description: 'Inventory loss' }]
        : []),
      ...(losses > 0
        ? [{ accountId: adjustmentExpenseAccountId, debit: losses, description: 'Inventory adjustment expense' }]
        : []),
      ...(gains > 0
        ? [{ accountId: adjustmentExpenseAccountId, credit: gains, description: 'Inventory adjustment gain' }]
        : []),
    ],
  });
}
