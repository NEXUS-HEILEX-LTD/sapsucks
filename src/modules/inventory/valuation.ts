import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { writeAudit, type TransactionClient } from '@/shared/db/erp';
import { getAccountsByCode, postJournal } from '@/modules/finance/posting';
import { roundMoney, toDecimal, type Decimal } from '@/shared/money';

/**
 * Journals whose inventory (1200) lines are the values posted for stock movements: receipts,
 * shipments, returns (credit notes), stock adjustments and counts, opening stock and valuation
 * adjustments, plus the reversals of any of these.
 */
export const INVENTORY_POSTING_TYPES = [
  'PURCHASE_RECEIPT',
  'SALES_ORDER_SHIPMENT',
  'SALES_CREDIT_NOTE',
  'INVENTORY_ADJUSTMENT',
  'STOCK_ADJUSTMENT',
  'OPENING_INVENTORY',
  'INVENTORY_REVALUATION',
];

export interface InventoryValuation {
  /** Sum of the values posted to 1200 for stock movements (the inventory sub-ledger). */
  postedValue: Decimal;
  /** On-hand quantity at moving-average cost, in cents. */
  stockValue: Decimal;
  /** stockValue - postedValue: cent drift between posted values and the moving-average cost. */
  difference: Decimal;
}

export async function inventoryValuation(client: TransactionClient, orgId: string): Promise<InventoryValuation> {
  const inventoryAccount = await client.finAccount.findFirst({ where: { orgId, code: '1200' }, select: { id: true } });
  const [posted, stock] = await Promise.all([
    inventoryAccount
      ? client.finJournalLine.aggregate({
          where: {
            accountId: inventoryAccount.id,
            journal: {
              orgId,
              status: { in: ['POSTED', 'REVERSED'] },
              OR: [
                { referenceType: { in: INVENTORY_POSTING_TYPES } },
                { reversalOf: { referenceType: { in: INVENTORY_POSTING_TYPES } } },
              ],
            },
          },
          _sum: { debit: true, credit: true },
        })
      : Promise.resolve({ _sum: { debit: null, credit: null } }),
    client.$queryRaw<Array<{ value: Prisma.Decimal | null }>>(Prisma.sql`
      SELECT SUM(stock."quantity" * product."cost") AS "value"
      FROM "inv_stock" AS stock
      JOIN "inv_products" AS product ON product."id" = stock."product_id"
      WHERE stock."org_id" = ${orgId}
    `),
  ]);
  const postedValue = toDecimal(posted._sum.debit).minus(toDecimal(posted._sum.credit));
  const stockValue = roundMoney(stock[0]?.value ?? 0);
  return { postedValue, stockValue, difference: stockValue.minus(postedValue) };
}

/**
 * Posts an inventory valuation adjustment that brings the posted stock value to the on-hand
 * quantity at moving-average cost. Values are posted in cents per receipt, shipment and
 * adjustment line while the moving-average cost has four decimals, so cents of drift accumulate;
 * this is the supported way to clear them (manual journals cannot post to 1200). The difference
 * goes to inventory adjustments (5100).
 */
export async function revalueInventory(orgId: string, actorId: string) {
  return db.$transaction(async (tx) => {
    const { postedValue, stockValue, difference } = await inventoryValuation(tx, orgId);
    if (difference.isZero()) {
      throw new DomainError('Inventory is already carried at its moving-average value', 'CONFLICT');
    }
    const accounts = await getAccountsByCode(tx, orgId, ['1200', '5100']);
    const amount = difference.abs();
    const inventory = accounts.get('1200')!.id;
    const adjustments = accounts.get('5100')!.id;
    const journal = await postJournal(tx, {
      orgId,
      createdBy: actorId,
      description: 'Inventory valuation adjustment to moving-average cost',
      referenceType: 'INVENTORY_REVALUATION',
      referenceId: randomUUID(),
      lines: difference.greaterThan(0)
        ? [
            { accountId: inventory, debit: amount, description: 'Inventory revalued up' },
            { accountId: adjustments, credit: amount, description: 'Inventory valuation gain' },
          ]
        : [
            { accountId: adjustments, debit: amount, description: 'Inventory valuation loss' },
            { accountId: inventory, credit: amount, description: 'Inventory revalued down' },
          ],
    });
    await writeAudit(tx, {
      orgId,
      userId: actorId,
      entityType: 'FinJournal',
      entityId: journal.id,
      action: 'INVENTORY_REVALUATION',
      oldValues: { postedValue: postedValue.toFixed(2) },
      newValues: { stockValue: stockValue.toFixed(2), adjustment: difference.toFixed(2) },
    });
    return { journalId: journal.id, journalNumber: journal.journalNumber, postedValue, stockValue, adjustment: difference };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
