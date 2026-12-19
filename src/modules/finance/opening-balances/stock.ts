import { Prisma } from '@prisma/client';
import { businessDate, isoDay, organizationTimeZone } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import { writeAudits, type TransactionClient } from '@/shared/db/erp';
import { organizationSettings } from '@/shared/db/organization-defaults';
import { bulkTransaction } from '@/shared/db/transactions';
import { DomainError } from '@/shared/domain';
import { pageArgs, pageResult, type PagedListOptions } from '@/shared/listing';
import { hasAtMostPlaces, roundMoney, roundUnit, sumDecimals, toDecimal, UNIT_AMOUNT_PLACES, type DecimalValue } from '@/shared/money';
import { getAccountsByCode, postJournals, reverseJournals } from '@/modules/finance/posting';
import { dateForOpeningEntries, MAX_AMOUNT, openingAccountId, type Actor, type OpeningProblem } from './cut-over';

/** Stock that was on hand at the end of the cut-over date, and what one unit of it had cost. */
export interface OpeningStock {
  productId: string;
  warehouseId: string;
  quantity: DecimalValue;
  unitCost: DecimalValue;
}

const REFERENCE_TYPE = 'OPENING_INVENTORY';
const pairKey = ({ productId, warehouseId }: { productId?: string; warehouseId?: string }) => `${productId}:${warehouseId}`;

interface OtherMovement {
  productId: string;
  referenceType: string | null;
  referenceId: string | null;
  movedAt: Date;
}

/**
 * What else has changed the stock of products and still counts. A receipt or shipment and its
 * reversal cancel out, as do adjustments that add up to zero. Transfers are left out: they change
 * neither the quantity nor the cost of a product.
 */
async function otherMovements(client: TransactionClient, orgId: string, productIds: string[]): Promise<OtherMovement[]> {
  return client.$queryRaw<OtherMovement[]>(Prisma.sql`
    SELECT movement."product_id" AS "productId",
      (array_agg(movement."reference_type" ORDER BY movement."created_at" DESC))[1] AS "referenceType",
      (array_agg(movement."reference_id" ORDER BY movement."created_at" DESC))[1] AS "referenceId",
      MAX(movement."created_at") AS "movedAt"
    FROM "inv_movements" AS movement
    WHERE movement."org_id" = ${orgId}
      AND movement."product_id" = ANY(${productIds}::text[])
      AND movement."type" IN ('IN', 'OUT', 'ADJUSTMENT')
      AND NOT EXISTS (SELECT 1 FROM "inv_opening_stock" AS entry WHERE entry."id" = movement."reference_id")
    GROUP BY movement."product_id",
      CASE WHEN movement."reference_type" IN ('INVENTORY_ADJUSTMENT', 'STOCK_ADJUSTMENT') THEN 'adjustments'
        ELSE COALESCE(movement."reference_id", movement."id") END
    HAVING SUM(movement."quantity") <> 0
    ORDER BY "movedAt"
  `);
}

/** Names the documents behind the movements, such as "the shipment of SO-000004". */
async function describeMovements(client: TransactionClient, orgId: string, movements: OtherMovement[]): Promise<string[]> {
  const idsOf = (type: string) => movements.flatMap(({ referenceType, referenceId }) => referenceType === type && referenceId ? [referenceId] : []);
  const receipts = await client.purReceipt.findMany({
    where: { orgId, id: { in: idsOf('PURCHASE_RECEIPT') } },
    select: { id: true, order: { select: { orderNumber: true } } },
  });
  const orders = await client.salesOrder.findMany({
    where: { orgId, id: { in: idsOf('SALES_ORDER') } },
    select: { id: true, orderNumber: true },
  });
  const creditNotes = await client.salesCreditNote.findMany({
    where: { orgId, id: { in: idsOf('SALES_CREDIT_NOTE') } },
    select: { id: true, creditNoteNumber: true },
  });
  const names = new Map([
    ...receipts.map(({ id, order }) => [id, `the goods receipt for ${order.orderNumber}`] as const),
    ...orders.map(({ id, orderNumber }) => [id, `the shipment of ${orderNumber}`] as const),
    ...creditNotes.map(({ id, creditNoteNumber }) => [id, `the return with ${creditNoteNumber}`] as const),
  ]);
  const timeZone = organizationTimeZone(await organizationSettings(client, orgId));
  return movements.map(({ referenceId, movedAt }) =>
    names.get(referenceId ?? '') ?? `a stock adjustment on ${isoDay(businessDate(movedAt, timeZone))}`);
}

/**
 * Everything that keeps opening stock from being saved. The form and the import both check with
 * this. Values that are missing, because an import could not read them, are left out of the check.
 */
export async function openingStockProblems(
  client: TransactionClient,
  orgId: string,
  entries: Array<Partial<OpeningStock>>
): Promise<Array<OpeningProblem<keyof OpeningStock>>> {
  const productIds = [...new Set(entries.flatMap(({ productId }) => productId ?? []))];
  const moved = new Set((await otherMovements(client, orgId, productIds)).map(({ productId }) => productId));
  const entered = await client.invOpeningStock.findMany({
    where: { orgId, undoneAt: null, productId: { in: productIds } },
    select: { productId: true, warehouseId: true },
  });
  const taken = new Set(entered.map(pairKey));
  const products = await client.invProduct.findMany({ where: { orgId, id: { in: productIds } }, select: { id: true, sku: true } });
  const skus = new Map(products.map(({ id, sku }) => [id, sku]));

  return entries.flatMap((entry, index) => {
    const problems: Array<OpeningProblem<keyof OpeningStock>> = [];
    const add = (field: keyof OpeningStock, message: string) => problems.push({ index, field, message });
    const { productId, warehouseId } = entry;
    if (productId && moved.has(productId)) {
      add('productId', `${skus.get(productId)} already has stock movements here, and its quantity and cost come from them. ` +
        'Opening stock has to be the first thing entered for a product; use a stock adjustment to correct its quantity instead');
    } else if (productId && warehouseId && taken.has(pairKey(entry))) {
      add('productId', `Opening stock of ${skus.get(productId)} has already been entered for this warehouse`);
    }
    const quantity = entry.quantity === undefined ? undefined : toDecimal(entry.quantity);
    const unitCost = entry.unitCost === undefined ? undefined : toDecimal(entry.unitCost);
    const places = `cannot have more than ${UNIT_AMOUNT_PLACES} decimals`;
    if (quantity) {
      if (quantity.lessThanOrEqualTo(0)) add('quantity', 'The quantity must be greater than zero');
      else if (quantity.greaterThan(MAX_AMOUNT)) add('quantity', 'The quantity is too large');
      else if (!hasAtMostPlaces(quantity, UNIT_AMOUNT_PLACES)) add('quantity', `The quantity ${places}`);
    }
    if (unitCost) {
      if (unitCost.isNegative()) add('unitCost', 'The unit cost cannot be negative');
      else if (unitCost.greaterThan(MAX_AMOUNT) || quantity?.times(unitCost).greaterThan(MAX_AMOUNT)) add('unitCost', 'The unit cost is too large');
      else if (!hasAtMostPlaces(unitCost, UNIT_AMOUNT_PLACES)) add('unitCost', `The unit cost ${places}`);
    }
    return problems;
  });
}

/**
 * Gives products that have just got or lost opening stock their moving-average cost: the average of
 * the opening stock that is in effect, or else the cost they had before there was any.
 */
async function updateCosts(tx: TransactionClient, orgId: string, entryIds: string[]) {
  await tx.$executeRaw(Prisma.sql`
    UPDATE "inv_products" AS product
    SET "updated_at" = NOW(), "cost" = COALESCE((
      SELECT ROUND(SUM(entry."quantity" * entry."unit_cost") / SUM(entry."quantity"), 4)
      FROM "inv_opening_stock" AS entry
      WHERE entry."product_id" = product."id" AND entry."undone_at" IS NULL
    ), changed."cost_before")
    FROM (SELECT DISTINCT "product_id", "cost_before" FROM "inv_opening_stock" WHERE "id" = ANY(${entryIds}::text[])) AS changed
    WHERE product."id" = changed."product_id" AND product."org_id" = ${orgId}
  `);
}

/** Adds the quantity of each entry to the stock of its warehouse, or takes it out again. */
async function moveStock(tx: TransactionClient, orgId: string, entryIds: string[], direction: 1 | -1) {
  return tx.$executeRaw(Prisma.sql`
    UPDATE "inv_stock" AS stock
    SET "updated_at" = NOW(),
      "quantity" = stock."quantity" + ${direction}::int * entry."quantity",
      "available" = stock."available" + ${direction}::int * entry."quantity"
    FROM "inv_opening_stock" AS entry
    WHERE entry."id" = ANY(${entryIds}::text[]) AND stock."org_id" = ${orgId}
      AND stock."product_id" = entry."product_id" AND stock."warehouse_id" = entry."warehouse_id"
  `);
}

/**
 * Saves opening stock, which gives each product its moving-average cost, and posts each entry's
 * value on the cut-over date: debit inventory (1200), credit the account for opening balances.
 */
export async function enterOpeningStock(
  tx: TransactionClient,
  { id: actorId, orgId }: Actor,
  stock: OpeningStock[]
): Promise<string[]> {
  const openingDate = await dateForOpeningEntries(tx, orgId);
  const productIds = [...new Set(stock.map(({ productId }) => productId))];
  const warehouseIds = [...new Set(stock.map(({ warehouseId }) => warehouseId))];
  const active = { orgId, isActive: true, deletedAt: null };
  const products = await tx.invProduct.findMany({
    where: { ...active, id: { in: productIds } },
    select: { id: true, sku: true, cost: true },
  });
  if (products.length !== productIds.length) throw new DomainError('Product not found', 'NOT_FOUND');
  const warehouses = await tx.invWarehouse.findMany({ where: { ...active, id: { in: warehouseIds } }, select: { id: true, code: true } });
  if (warehouses.length !== warehouseIds.length) throw new DomainError('Warehouse not found', 'NOT_FOUND');
  const [problem] = await openingStockProblems(tx, orgId, stock);
  if (problem) throw new DomainError(problem.message, problem.field === 'productId' ? 'CONFLICT' : 'BAD_REQUEST');

  // A product that has opening stock elsewhere already costs what that gave it.
  const earlier = await tx.invOpeningStock.findMany({
    where: { orgId, undoneAt: null, productId: { in: productIds } },
    select: { productId: true, costBefore: true },
  });
  const costBefore = new Map([
    ...products.map(({ id, cost }) => [id, cost] as const),
    ...earlier.map((entry) => [entry.productId, entry.costBefore] as const),
  ]);
  const rows = stock.map(({ productId, warehouseId, ...entry }) => {
    const quantity = roundUnit(entry.quantity);
    const unitCost = roundUnit(entry.unitCost);
    const value = roundMoney(quantity.times(unitCost));
    return { orgId, productId, warehouseId, openingDate, quantity, unitCost, value, costBefore: costBefore.get(productId)! };
  });
  const created = await tx.invOpeningStock.createManyAndReturn({
    data: rows,
    select: { id: true, productId: true, warehouseId: true },
  });
  const idByPair = new Map(created.map((entry) => [pairKey(entry), entry.id]));
  const ids = rows.map((row) => idByPair.get(pairKey(row))!);

  const onHand = await tx.invStock.findMany({
    where: { orgId, productId: { in: productIds } },
    select: { productId: true, warehouseId: true, quantity: true },
  });
  const quantities = new Map(onHand.map((row) => [pairKey(row), row.quantity]));
  await tx.invStock.createMany({
    data: rows.map(({ productId, warehouseId }) => ({ orgId, productId, warehouseId })),
    skipDuplicates: true,
  });
  await moveStock(tx, orgId, ids, 1);
  await tx.invMovement.createMany({
    data: rows.map(({ productId, warehouseId, quantity }, index) => {
      const quantityBefore = quantities.get(pairKey({ productId, warehouseId })) ?? toDecimal(0);
      return {
        orgId,
        productId,
        warehouseId,
        type: 'IN' as const,
        quantity,
        referenceType: REFERENCE_TYPE,
        referenceId: ids[index],
        reason: 'Opening stock',
        quantityBefore,
        quantityAfter: quantityBefore.plus(quantity),
      };
    }),
  });
  await updateCosts(tx, orgId, ids);

  const skus = new Map(products.map(({ id, sku }) => [id, sku]));
  const codes = new Map(warehouses.map(({ id, code }) => [id, code]));
  const inventory = (await getAccountsByCode(tx, orgId, ['1200'])).get('1200')!;
  const opening = await openingAccountId(tx, orgId);
  await postJournals(tx, {
    orgId,
    createdBy: actorId,
    date: openingDate,
    // Stock that cost nothing is worth nothing, and a journal needs an amount.
    journals: rows.flatMap(({ productId, warehouseId, quantity, value }, index) => value.isZero() ? [] : [{
      description: `Opening balance: ${quantity} ${skus.get(productId)} in ${codes.get(warehouseId)}`,
      referenceType: REFERENCE_TYPE,
      referenceId: ids[index],
      lines: [
        { accountId: inventory.id, debit: value, description: 'Inventory' },
        { accountId: opening, credit: value, description: 'Opening balance' },
      ],
    }]),
  });
  await writeAudits(tx, rows.map((row, index) => ({
    orgId,
    userId: actorId,
    entityType: 'InvOpeningStock',
    entityId: ids[index],
    action: 'ENTER_OPENING_BALANCE',
    newValues: {
      sku: skus.get(row.productId)!,
      warehouse: codes.get(row.warehouseId)!,
      quantity: row.quantity.toNumber(),
      unitCost: row.unitCost.toNumber(),
      value: row.value.toNumber(),
      cutOverDate: isoDay(openingDate),
    },
  })));
  return ids;
}

/** Enters the opening stock of one product in one warehouse. */
export async function enterOneOpeningStock(actor: Actor, stock: OpeningStock) {
  return db.$transaction(async (tx) => {
    const [id] = await enterOpeningStock(tx, actor, [stock]);
    return { id };
  }, bulkTransaction);
}

/** The opening stock that is in effect, by SKU, for the list on the checklist page. */
export async function listOpeningStock(orgId: string, options: PagedListOptions) {
  const contains = { contains: options.search, mode: 'insensitive' as const };
  const where: Prisma.InvOpeningStockWhereInput = {
    orgId,
    undoneAt: null,
    ...(options.search ? { product: { OR: [{ sku: contains }, { name: contains }] } } : {}),
  };
  const [rows, total] = await Promise.all([
    db.invOpeningStock.findMany({
      where,
      include: { product: { select: { sku: true, name: true } }, warehouse: { select: { name: true } } },
      orderBy: [{ product: { sku: 'asc' } }, { id: 'asc' }],
      ...pageArgs(options),
    }),
    db.invOpeningStock.count({ where }),
  ]);
  const data = rows.map(({ id, product, warehouse, quantity, unitCost, value }) => ({
    id, sku: product.sku, product: product.name, warehouse: warehouse.name, quantity, unitCost, value,
  }));
  return pageResult(data, total, options);
}

async function entriesToUndo(tx: TransactionClient, orgId: string, id?: string) {
  return tx.invOpeningStock.findMany({
    where: { orgId, ...(id ? { id } : { undoneAt: null }) },
    include: { product: { select: { sku: true, cost: true } }, warehouse: { select: { code: true } } },
    orderBy: { product: { sku: 'asc' } },
  });
}

type EntryToUndo = Awaited<ReturnType<typeof entriesToUndo>>[number];

/**
 * Why entries can no longer be undone, by their id. They can while the stock and the cost of the
 * product are what its opening stock made them: then taking an entry out leaves nothing behind.
 */
async function whatDependsOn(tx: TransactionClient, orgId: string, entries: EntryToUndo[]): Promise<Map<string, string>> {
  const productIds = [...new Set(entries.map(({ productId }) => productId))];
  const movements = await otherMovements(tx, orgId, productIds);
  const descriptions = await describeMovements(tx, orgId, movements);
  const inEffect = await tx.invOpeningStock.findMany({
    where: { orgId, undoneAt: null, productId: { in: productIds } },
    select: { productId: true, quantity: true, unitCost: true },
  });
  const stock = new Map((await tx.invStock.findMany({ where: { orgId, productId: { in: productIds } } })).map((row) => [pairKey(row), row]));
  const reservations = await tx.salesOrderLine.findMany({
    where: { productId: { in: productIds }, quantityReserved: { gt: 0 }, order: { orgId } },
    select: { productId: true, order: { select: { orderNumber: true, warehouseId: true } } },
  });

  const reasons = new Map<string, string>();
  for (const entry of entries) {
    const { id, productId, warehouseId, product, warehouse } = entry;
    const uses = descriptions.filter((_, index) => movements[index].productId === productId);
    const ofProduct = inEffect.filter((other) => other.productId === productId);
    const average = sumDecimals(ofProduct.map((other) => other.quantity.times(other.unitCost)))
      .dividedBy(sumDecimals(ofProduct.map((other) => other.quantity)));
    const row = stock.get(pairKey(entry));
    if (uses.length > 0) {
      const named = [...uses.slice(0, 3), ...(uses.length > 3 ? [`${uses.length - 3} more`] : [])].join(', ');
      reasons.set(id, `The opening stock of ${product.sku} has been used since: ${named}. Take that back first`);
    } else if (!row || row.quantity.lessThan(entry.quantity)) {
      reasons.set(id, `The opening stock of ${product.sku} has been transferred out of ${warehouse.code} since. Transfer it back first`);
    } else if (row.available.lessThan(entry.quantity)) {
      const orders = reservations.flatMap((line) =>
        line.productId === productId && line.order.warehouseId === warehouseId ? [line.order.orderNumber] : []);
      reasons.set(id, `${product.sku} in ${warehouse.code} is reserved for ${[...new Set(orders)].join(', ')}. Cancel that first`);
    } else if (!product.cost.equals(roundUnit(average))) {
      reasons.set(id, `The cost of ${product.sku} has been changed since. Correct its quantity with a stock adjustment instead`);
    }
  }
  return reasons;
}

/**
 * Undoes opening stock that was entered by mistake, all of it or one entry: the stock is taken out,
 * the product gets its earlier cost back, and the value is taken back on the cut-over date. Refused
 * once anything else depends on it. Returns how many entries were undone.
 */
export async function undoOpeningStock({ id: actorId, orgId }: Actor, id?: string): Promise<{ undone: number }> {
  return db.$transaction(async (tx) => {
    const entries = await entriesToUndo(tx, orgId, id);
    if (entries.length === 0) {
      throw id ? new DomainError('Opening stock not found', 'NOT_FOUND') : new DomainError('There is no opening stock to undo', 'CONFLICT');
    }
    if (entries[0].undoneAt) {
      throw new DomainError(`The opening stock of ${entries[0].product.sku} has already been undone`, 'CONFLICT');
    }
    const reasons = [...(await whatDependsOn(tx, orgId, entries)).values()];
    if (reasons.length > 0) {
      const others = reasons.length > 1 ? `, and ${reasons.length - 1} more cannot be undone` : '';
      throw new DomainError(id ? `${reasons[0]}.` : `Nothing was undone. ${reasons[0]}${others}.`, 'CONFLICT');
    }

    const ids = entries.map((entry) => entry.id);
    const stock = await tx.invStock.findMany({
      where: { orgId, productId: { in: entries.map(({ productId }) => productId) } },
      select: { productId: true, warehouseId: true, quantity: true },
    });
    const quantities = new Map(stock.map((row) => [pairKey(row), row.quantity]));
    await moveStock(tx, orgId, ids, -1);
    await tx.invMovement.createMany({
      data: entries.map((entry) => {
        const quantityBefore = quantities.get(pairKey(entry))!;
        return {
          orgId,
          productId: entry.productId,
          warehouseId: entry.warehouseId,
          type: 'OUT' as const,
          quantity: entry.quantity.negated(),
          referenceType: `${REFERENCE_TYPE}_REVERSAL`,
          referenceId: entry.id,
          reason: 'Opening stock undone',
          quantityBefore,
          quantityAfter: quantityBefore.minus(entry.quantity),
        };
      }),
    });
    await tx.invOpeningStock.updateMany({ where: { orgId, id: { in: ids } }, data: { undoneAt: new Date() } });
    await updateCosts(tx, orgId, ids);

    const journals = await tx.finJournal.findMany({
      where: { orgId, referenceType: REFERENCE_TYPE, referenceId: { in: ids }, status: 'POSTED' },
      select: { id: true },
    });
    if (journals.length !== entries.filter(({ value }) => !value.isZero()).length) {
      throw new DomainError('An opening balance has no posted journal', 'CONFLICT');
    }
    await reverseJournals(tx, {
      orgId,
      createdBy: actorId,
      journalIds: journals.map((journal) => journal.id),
      // The cut-over date can only change while nothing is entered, so it is the same for all.
      date: entries[0].openingDate,
      reason: 'Entered by mistake',
      lockedRemedy: 'Correct the quantity with a stock adjustment instead',
    });
    await writeAudits(tx, entries.map(({ id: entityId, product, warehouse, quantity, unitCost }) => ({
      orgId,
      userId: actorId,
      entityType: 'InvOpeningStock',
      entityId,
      action: 'UNDO_OPENING_BALANCE',
      oldValues: { sku: product.sku, warehouse: warehouse.code, quantity: quantity.toNumber(), unitCost: unitCost.toNumber() },
    })));
    return { undone: entries.length };
  }, bulkTransaction);
}
