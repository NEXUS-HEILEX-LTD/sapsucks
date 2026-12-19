import { DomainError } from '@/shared/domain';
import { roundMoney, roundUnit, sumDecimals, toDecimal, type Decimal } from '@/shared/money';
import { applyOnHandDelta, type InventoryTransaction, type StockMovementReference } from './operations';

/** Goods that a customer sent back, at the cost they were shipped at. */
export interface ReturnedGoods {
  productId: string;
  warehouseId: string;
  quantity: Decimal;
  unitCost: Decimal;
}

/** What undoing a return needs to know besides: names for its messages and the product's cost before. */
export interface UndoneReturn extends ReturnedGoods {
  productName: string;
  warehouseName: string;
  productCostBefore: Decimal;
}

/** The average cost of a product when goods join what is on hand. */
export function averageWith(onHand: Decimal, cost: Decimal, quantity: Decimal, value: Decimal): Decimal {
  return roundUnit(onHand.times(cost).plus(value).dividedBy(onHand.plus(quantity)));
}

/**
 * The average cost of what stays when returned goods leave again at the value they came back with,
 * or null if what stays can't carry the difference. Costs are rounded, so several of them fit; the
 * one from before the return is the right one if it is among them, as when nothing else happened.
 */
export function averageWithout(
  onHand: Decimal,
  cost: Decimal,
  quantity: Decimal,
  value: Decimal,
  costBefore: Decimal
): Decimal | null {
  const staying = onHand.minus(quantity);
  if (averageWith(staying, costBefore, quantity, value).equals(cost)) return costBefore;
  const stayingValue = onHand.times(cost).minus(value);
  if (staying.isZero()) return roundMoney(stayingValue).isZero() ? costBefore : null;
  return stayingValue.isNegative() ? null : roundUnit(stayingValue.dividedBy(staying));
}

/** The goods per product, with what is on hand of it in all warehouses and what it costs on average. */
async function productTotals(tx: InventoryTransaction, orgId: string, goods: ReturnedGoods[]) {
  const ids = [...new Set(goods.map((item) => item.productId))];
  const products = await tx.invProduct.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, cost: true } });
  const stock = await tx.invStock.findMany({
    where: { orgId, productId: { in: ids } },
    select: { productId: true, quantity: true },
  });
  return products.map(({ id, cost }) => {
    const ofProduct = goods.filter((item) => item.productId === id);
    return {
      id,
      cost,
      onHand: sumDecimals(stock.filter((row) => row.productId === id).map((row) => row.quantity)),
      quantity: sumDecimals(ofProduct.map((item) => item.quantity)),
      value: sumDecimals(ofProduct.map((item) => item.quantity.times(item.unitCost))),
    };
  });
}

/** Takes returned goods back into stock and averages their cost into that of the product. */
export async function returnToStock(
  tx: InventoryTransaction,
  orgId: string,
  goods: ReturnedGoods[],
  reference: StockMovementReference
): Promise<void> {
  const products = await productTotals(tx, orgId, goods);
  for (const { productId, warehouseId, quantity } of goods) {
    await applyOnHandDelta(tx, { orgId, warehouseId, productId, delta: quantity, type: 'IN', reference });
  }
  for (const { id, onHand, cost, quantity, value } of products) {
    await tx.invProduct.update({ where: { id, orgId }, data: { cost: averageWith(onHand, cost, quantity, value) } });
  }
}

/**
 * Takes goods that were returned by mistake out of stock again, at the cost they came back with.
 * Throws if they are no longer there, or if the stock has changed so much that this cost can't be
 * taken out of it; `remedy` says what to do then.
 */
export async function undoReturn(
  tx: InventoryTransaction,
  orgId: string,
  goods: UndoneReturn[],
  reference: StockMovementReference,
  remedy: string
): Promise<void> {
  for (const { productId, warehouseId } of goods) {
    const here = goods.filter((item) => item.productId === productId && item.warehouseId === warehouseId);
    const quantity = sumDecimals(here.map((item) => item.quantity));
    const stock = await tx.invStock.findUnique({
      where: { orgId_productId_warehouseId: { orgId, productId, warehouseId } },
      select: { available: true },
    });
    const available = toDecimal(stock?.available);
    if (available.lessThan(quantity)) {
      const [{ productName, warehouseName }] = here;
      throw new DomainError(
        `${warehouseName} has only ${available} ${productName} free now, but ${quantity} came back to it. ` +
          `The others were sold, reserved or moved since. ${remedy}`,
        'CONFLICT'
      );
    }
  }
  for (const { id, onHand, cost, quantity, value } of await productTotals(tx, orgId, goods)) {
    const item = goods.find((candidate) => candidate.productId === id)!;
    const average = averageWithout(onHand, cost, quantity, value, item.productCostBefore);
    if (!average) {
      throw new DomainError(
        `The cost of ${item.productName} in stock has changed too much since these goods came back. ${remedy}`,
        'CONFLICT'
      );
    }
    await tx.invProduct.update({ where: { id, orgId }, data: { cost: average } });
  }
  for (const { productId, warehouseId, quantity } of goods) {
    await applyOnHandDelta(tx, { orgId, warehouseId, productId, delta: quantity.negated(), type: 'OUT', reference });
  }
}
