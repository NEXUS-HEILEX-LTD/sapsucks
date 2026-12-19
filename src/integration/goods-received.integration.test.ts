import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { accrualDocuments, accruedBalance } from '@/modules/purchasing/accrual';
import { db } from '@/shared/db/client';
import { sumDecimals, toDecimal } from '@/shared/money';
import { seededRandom } from '@/test/random';
import { databaseAvailable, registerOrganization, removeCreatedOrganizations } from './support';

afterAll(removeCreatedOrganizations);

const farAway = new Date('2099-01-01T00:00:00.000Z');

/** An organization that buys goods, with shortcuts for its purchase orders, receipts and bills. */
async function purchasing(label: string) {
  const { runId, orgId, caller } = await registerOrganization(label);
  const warehouse = await caller.inventory.warehouses.create({ code: `W-${runId.slice(0, 8)}`, name: 'Main' });
  const vendor = await caller.purchasing.vendors.create({ code: `V-${runId.slice(0, 8)}`, name: 'Example Vendor' });
  let count = 0;
  const unique = () => `${(count += 1)}-${runId}`;

  /** An approved order with one line for each unit cost, each for its own product. */
  const order = async (quantity: number, ...unitCosts: number[]) => {
    const lines = [];
    for (const unitCost of unitCosts) {
      const product = await caller.inventory.products.create({ sku: unique(), name: 'Widget' });
      lines.push({ productId: product.id, quantity, unitCost });
    }
    const created = await caller.purchasing.purchaseOrders.create({ vendorId: vendor.id, warehouseId: warehouse.id, lines });
    await caller.purchasing.purchaseOrders.updateStatus({ id: created.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: created.id, status: 'APPROVED' });
    return { id: created.id, lines: created.lines.sort((a, b) => a.lineNumber - b.lineNumber) };
  };
  type Order = Awaited<ReturnType<typeof order>>;

  // Quantities are given per order line; 0 leaves the line out.
  const receive = async ({ id, lines }: Order, ...quantities: number[]) => (await caller.purchasing.receipts.create({
    orderId: id,
    lines: lines.flatMap((line, index) => (quantities[index] ? [{ orderLineId: line.id, quantity: quantities[index] }] : [])),
  })).receipt;
  const bill = ({ id, lines }: Order, ...quantities: number[]) => caller.purchasing.bills.create({
    vendorId: vendor.id,
    orderId: id,
    billNumber: unique(),
    dueDate: farAway,
    lines: lines.flatMap((line, index) => (quantities[index]
      ? [{ orderLineId: line.id, quantity: quantities[index], unitCost: line.unitCost.toNumber() }]
      : [])),
  });
  const cancel = (id: string) => caller.purchasing.bills.updateStatus({ id, status: 'CANCELLED' });
  const reverse = (id: string) => caller.purchasing.receipts.reverse({ id, reason: 'Undone' });

  /** The ledger balance of an account: credits less debits for liabilities, else debits less credits. */
  const balance = async (code: string) => {
    const { _sum } = await db.finJournalLine.aggregate({
      where: { account: { orgId, code }, journal: { orgId, status: { in: ['POSTED', 'REVERSED'] } } },
      _sum: { debit: true, credit: true },
    });
    const debit = toDecimal(_sum.debit).minus(toDecimal(_sum.credit));
    return (code.startsWith('2') && !debit.isZero() ? debit.negated() : debit).toFixed(2);
  };
  const orderLines = () => db.purOrderLine.findMany({ where: { order: { orgId } }, include: accrualDocuments });

  /** 2200 holds what the documents of each line posted, and nothing for lines without goods left to bill. */
  const expectAccrualsToAgree = async (context = '') => {
    const lines = await orderLines();
    expect(await balance('2200'), context).toBe(sumDecimals(lines.map(accruedBalance)).toFixed(2));
    for (const line of lines) {
      if (line.quantityReceived.equals(line.quantityBilled)) expect(accruedBalance(line).toFixed(2), context).toBe('0.00');
    }
  };
  const expectLedgerToReconcile = async (context = '') => {
    const { rows, mismatches } = await caller.finance.reports.reconciliation();
    expect(mismatches, `${context} ${JSON.stringify(rows)}`).toBe(0);
  };

  return {
    orgId, caller, order, receive, bill, cancel, reverse, balance, orderLines, expectAccrualsToAgree, expectLedgerToReconcile,
  };
}

describe.skipIf(!databaseAvailable)('Goods received not invoiced on PostgreSQL', () => {
  it('clears 2200 after an earlier bill is cancelled and the goods are billed again', async () => {
    const org = await purchasing('Rebilled Goods');
    const order = await org.order(2, 0.125);
    await org.receive(order, 2);
    const earlier = await org.bill(order, 1);
    await org.bill(order, 1);
    await org.cancel(earlier.id);
    await org.bill(order, 1);

    expect(await org.balance('2200')).toBe('0.00');
    // Received for 0.25 and billed for 0.13 twice: the cent goes to purchasing expense.
    expect([await org.balance('1200'), await org.balance('2000'), await org.balance('5100')]).toEqual(['0.25', '0.26', '0.01']);
    await org.expectLedgerToReconcile();
  });

  it('clears 2200 after an earlier receipt is reversed and goods are received again', async () => {
    const org = await purchasing('Received Again');
    const order = await org.order(3, 0.125);
    const earlier = await org.receive(order, 1);
    const later = await org.receive(order, 1);
    await expect(org.reverse(earlier.id)).rejects.toThrow('A later receipt cost layer exists for this product');
    // Only the latest receipt of a product can be reversed, so make the first one the latest.
    const before = new Date(earlier.createdAt.getTime() - 60_000);
    await db.purReceipt.update({ where: { id: later.id }, data: { createdAt: before } });
    await db.invMovement.updateMany({ where: { orgId: org.orgId, referenceId: later.id }, data: { createdAt: before } });
    await org.reverse(earlier.id);

    await org.receive(order, 1);
    // Two units at 0.125, whatever was undone before.
    expect([await org.balance('1200'), await org.balance('2200')]).toEqual(['0.25', '0.25']);
    await org.bill(order, 2);
    expect([await org.balance('2200'), await org.balance('5100')]).toEqual(['0.00', '0.00']);
    await org.expectLedgerToReconcile();
  });

  it('clears 2200 when a receipt is reversed down to what is billed, and when all is undone', async () => {
    const org = await purchasing('Reversed To Billed');
    for (const cancelFirst of [true, false]) {
      const order = await org.order(2, 0.125);
      const receipts = [await org.receive(order, 1), await org.receive(order, 1)];
      const bills = [await org.bill(order, 1), await org.bill(order, 1)];
      const [cancelled, kept] = cancelFirst ? bills : [...bills].reverse();
      await org.cancel(cancelled.id);

      // One unit remains, and it is billed.
      await org.reverse(receipts[1].id);
      expect(await org.balance('2200'), `first bill cancelled: ${cancelFirst}`).toBe('0.00');
      await org.expectAccrualsToAgree();

      await org.cancel(kept.id);
      await org.reverse(receipts[0].id);
      for (const account of ['1200', '2000', '2200', '5100']) expect(await org.balance(account), account).toBe('0.00');
    }
    await org.expectLedgerToReconcile();
  }, 30_000);

  it('never strands a cent in 2200 in random sequences of receipts, bills, reversals and cancellations', async () => {
    const org = await purchasing('Random Purchasing');
    for (let seed = 1; seed <= 8; seed += 1) {
      const random = seededRandom(seed);
      const unitCost = () => random.integer(1, random.pick([100, 20_000])) / 10_000;
      const order = await org.order(1_000, unitCost(), unitCost());
      const steps: string[] = [];
      const receipts: Array<{ id: string; quantities: number[] }> = [];
      const bills: Array<{ id: string }> = [];
      const context = () => `seed ${seed}, unit costs ${order.lines.map((line) => line.unitCost)}: ${steps.join(', ')}`;
      const unbilled = async () => {
        const lines = await db.purOrderLine.findMany({ where: { orderId: order.id }, orderBy: { lineNumber: 'asc' } });
        return lines.map((line) => line.quantityReceived.minus(line.quantityBilled).toNumber());
      };
      const billUnits = async (quantities: number[]) => {
        if (quantities.every((quantity) => quantity === 0)) return;
        steps.push(`bill ${quantities.join('/')}`);
        bills.push(await org.bill(order, ...quantities));
      };
      const cancelBill = async () => {
        const [bill] = bills.splice(random.integer(0, bills.length - 1), 1);
        steps.push('cancel a bill');
        await org.cancel(bill.id);
      };
      const reverseLatest = async () => {
        const receipt = receipts.pop()!;
        steps.push(`reverse ${receipt.quantities.join('/')}`);
        await org.reverse(receipt.id);
      };

      for (let step = 0; step < 12; step += 1) {
        const open = await unbilled();
        const action = random.pick(['receive', 'receive', 'bill', 'bill', 'cancel', 'reverse']);
        if (action === 'receive') {
          const quantities = order.lines.map(() => (random.chance(0.5) ? random.integer(1, 3) : random.integer(0, 30_000) / 10_000));
          if (quantities.every((quantity) => quantity === 0)) continue;
          steps.push(`receive ${quantities.join('/')}`);
          receipts.push({ id: (await org.receive(order, ...quantities)).id, quantities });
        } else if (action === 'bill') {
          // All that is open on a line, part of it, or nothing.
          await billUnits(open.map((quantity) =>
            random.pick([quantity, random.integer(0, Math.round(quantity * 10_000)) / 10_000, 0])));
        } else if (action === 'cancel' && bills.length > 0) {
          await cancelBill();
        } else if (action === 'reverse' && receipts.length > 0) {
          if (receipts.at(-1)!.quantities.every((quantity, index) => quantity <= open[index])) await reverseLatest();
        }
        await org.expectAccrualsToAgree(context());
      }

      if (seed % 2 === 0) {
        await billUnits(await unbilled());
      } else {
        while (bills.length > 0) await cancelBill();
        while (receipts.length > 0) await reverseLatest();
      }
      // Every order ends with nothing left to bill, so nothing is left in 2200.
      expect(await org.balance('2200'), context()).toBe('0.00');
      await org.expectLedgerToReconcile(context());
    }
  }, 120_000);

  it('fills in what existing receipt and bill lines posted', async () => {
    const org = await purchasing('Existing Purchases');
    // Receipts and bills with a reversal and a cancellation in between.
    const single = await org.order(10, 0.125);
    await org.receive(single, 1);
    await org.reverse((await org.receive(single, 1)).id);
    await org.receive(single, 1);
    await org.receive(single, 1);
    const cancelled = await org.bill(single, 1);
    await org.bill(single, 1);
    await org.cancel(cancelled.id);
    // Documents with several lines, and one too small to have posted a journal.
    const several = await org.order(10, 0.125, 1.3333, 0.001);
    await org.receive(several, 1, 1, 1);
    await org.receive(several, 1, 2, 0);
    await org.receive(several, 0, 0, 0.5);
    await org.bill(several, 1, 2, 1);

    const recorded = async () => ({
      receipts: await db.purReceiptLine.findMany({ where: { receipt: { orgId: org.orgId } }, orderBy: { id: 'asc' } }),
      bills: await db.purBillLine.findMany({ where: { bill: { orgId: org.orgId } }, orderBy: { id: 'asc' } }),
    });
    const before = await recorded();
    const untouched = before.receipts[0];
    await db.purReceiptLine.updateMany({ where: { receipt: { orgId: org.orgId }, id: { not: untouched.id } }, data: { accruedValue: null } });
    await db.purBillLine.updateMany({ where: { bill: { orgId: org.orgId } }, data: { clearedValue: null } });

    const migration = readFileSync(
      join(process.cwd(), 'prisma/migrations/20261219101000_purchase_accrual_values/migration.sql'),
      'utf8'
    );
    const fills = migration
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
      .split(';')
      .map((statement) => statement.trim())
      .filter((statement) => statement.startsWith('WITH'));
    expect(fills).toHaveLength(2);
    for (const fill of fills) await db.$executeRawUnsafe(fill);

    const after = await recorded();
    const values = (rows: Array<{ id: string; accruedValue?: Prisma.Decimal | null }>) =>
      rows.map((row) => [row.id, row.accruedValue?.toFixed(4)]);
    // Receipts of a line are undone last in, first out, so their steps are exact.
    expect(values(after.receipts)).toEqual(values(before.receipts));
    // The lines of each bill add up to what its journal took out of 2200.
    const journals = await db.finJournal.findMany({
      where: { orgId: org.orgId, referenceType: 'PURCHASE_BILL' },
      include: { lines: { where: { account: { code: '2200' } } } },
    });
    expect(journals).toHaveLength(3);
    for (const journal of journals) {
      const lines = after.bills.filter((line) => line.billId === journal.referenceId);
      expect(sumDecimals(lines.map((line) => line.clearedValue)).toFixed(2))
        .toBe(sumDecimals(journal.lines.map((line) => line.debit.minus(line.credit))).toFixed(2));
    }
    // So the stored amounts agree with the ledger, and what is still open clears exactly.
    expect(await org.balance('2200')).toBe(sumDecimals((await org.orderLines()).map(accruedBalance)).toFixed(2));
    await org.bill(single, 2);
    await org.bill(several, 1, 1, 0.5);
    expect(await org.balance('2200')).toBe('0.00');
  }, 30_000);
});
