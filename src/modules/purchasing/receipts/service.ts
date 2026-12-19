import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import {
  applyOnHandDelta,
  assertInventoryOwnership,
  assertPositiveQuantity,
  decimal,
} from '@/modules/inventory/stock/operations';
import { DomainError } from '@/shared/domain';
import { roundUnit, sumDecimals } from '@/shared/money';
import {
  getAccountsByCode,
  postJournal,
  reverseJournal,
} from '@/modules/finance/posting';
import { businessDateFor, writeAudit } from '@/shared/db/erp';
import { accrualDocuments, leftoverAfterReversal, valueToAccrue } from '../accrual';

interface CreateReceiptInput {
  orderId: string;
  warehouseId?: string;
  receivedAt?: Date;
  notes?: string;
  lines: Array<{ orderLineId: string; quantity: number }>;
}

interface ListReceiptOptions {
  page: number;
  pageSize: number;
  orderId?: string;
  warehouseId?: string;
  fromDate?: Date;
  toDate?: Date;
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

const receiptInclude = {
  order: { include: { vendor: true } },
  warehouse: true,
  receiver: { select: { id: true, name: true, email: true } },
  reverser: { select: { id: true, name: true, email: true } },
  lines: {
    include: {
      product: true,
      orderLine: true,
    },
    orderBy: { orderLine: { lineNumber: 'asc' } },
  },
} as const;

/**
 * The status a purchase order had before its goods began to arrive, as recorded by the last receipt
 * that found nothing received. The receipts after it found the order PARTIAL.
 */
async function statusBeforeReceiving(tx: Prisma.TransactionClient, orgId: string, orderId: string) {
  const receipt = await tx.purReceipt.findFirst({
    where: { orgId, orderId, orderStatusBefore: { in: ['APPROVED', 'SENT'] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { orderStatusBefore: true },
  });
  return receipt?.orderStatusBefore ?? 'SENT';
}

export class ReceiptService {
  async create(orgId: string, userId: string, input: CreateReceiptInput) {
    if (input.lines.length === 0) {
      throw new DomainError('At least one receipt line is required');
    }

    const lineIds = input.lines.map((line) => line.orderLineId);
    if (new Set(lineIds).size !== lineIds.length) {
      throw new DomainError('Each order line may appear only once per receipt');
    }
    // Quantities are stored with four decimals; value and count exactly what is stored.
    const amounts = new Map(
      input.lines.map((line) => {
        const amount = roundUnit(assertPositiveQuantity(line.quantity));
        if (amount.isZero()) throw new DomainError('Quantity must be at least 0.0001');
        return [line.orderLineId, amount];
      })
    );

    return db.$transaction(async (tx) => {
      // The received date is a calendar day; by default today in the organization's time zone.
      const receivedAt = input.receivedAt ?? await businessDateFor(tx, orgId);
      const [order, receiver] = await Promise.all([
        tx.purOrder.findUnique({
          where: { id: input.orderId, orgId },
          include: { lines: { include: { receiptLines: accrualDocuments.receiptLines } } },
        }),
        tx.user.findFirst({
          where: { id: userId, orgId, isActive: true, deletedAt: null },
          select: { id: true },
        }),
      ]);

      if (!order) throw new DomainError('Purchase order not found', 'NOT_FOUND');
      if (!receiver) {
        throw new DomainError('Receiving user not found or inactive', 'NOT_FOUND');
      }
      if (!['APPROVED', 'SENT', 'PARTIAL'].includes(order.status)) {
        throw new DomainError(
          `Purchase order in ${order.status} status cannot be received`,
          'CONFLICT'
        );
      }

      const warehouseId = input.warehouseId ?? order.warehouseId;
      if (warehouseId !== order.warehouseId) {
        throw new DomainError(
          'Receipt warehouse must match the purchase order warehouse'
        );
      }

      const orderLineById = new Map(order.lines.map((line) => [line.id, line]));
      const selectedLines = input.lines.map((requested) => {
        const line = orderLineById.get(requested.orderLineId);
        if (!line) {
          throw new DomainError(
            `Order line ${requested.orderLineId} not found`,
            'NOT_FOUND'
          );
        }

        const amount = amounts.get(requested.orderLineId)!;
        if (line.quantityReceived.plus(amount).greaterThan(line.quantity)) {
          throw new DomainError(
            `Receipt exceeds remaining quantity for line ${line.id}`,
            'CONFLICT'
          );
        }

        return { line, amount, accruedValue: valueToAccrue(line, amount) };
      });

      await assertInventoryOwnership(
        tx,
        orgId,
        [warehouseId],
        selectedLines.map(({ line }) => line.productId)
      );

      const productIds = [...new Set(selectedLines.map(({ line }) => line.productId))];
      const [products, stockRows] = await Promise.all([
        tx.invProduct.findMany({
          where: {
            id: { in: productIds },
            orgId,
            isActive: true,
            deletedAt: null,
          },
          select: { id: true, cost: true },
        }),
        tx.invStock.findMany({
          where: { orgId, productId: { in: productIds } },
          select: { productId: true, quantity: true },
        }),
      ]);
      if (products.length !== productIds.length) {
        throw new DomainError('One or more products were not found or are inactive', 'NOT_FOUND');
      }

      const productCostById = new Map(
        products.map((product) => [product.id, product.cost])
      );
      const onHandByProduct = new Map<string, Prisma.Decimal>();
      for (const stock of stockRows) {
        onHandByProduct.set(
          stock.productId,
          (onHandByProduct.get(stock.productId) ?? decimal(0)).plus(stock.quantity)
        );
      }
      const receiptQuantityByProduct = new Map<string, Prisma.Decimal>();
      const receiptValueByProduct = new Map<string, Prisma.Decimal>();
      for (const { line, amount } of selectedLines) {
        receiptQuantityByProduct.set(
          line.productId,
          (receiptQuantityByProduct.get(line.productId) ?? decimal(0)).plus(amount)
        );
        receiptValueByProduct.set(
          line.productId,
          (receiptValueByProduct.get(line.productId) ?? decimal(0)).plus(
            amount.times(line.unitCost)
          )
        );
      }
      const movingAverageCostByProduct = new Map<string, Prisma.Decimal>();
      for (const productId of productIds) {
        const oldQuantity = onHandByProduct.get(productId) ?? decimal(0);
        const receivedQuantity = receiptQuantityByProduct.get(productId) ?? decimal(0);
        const receivedValue = receiptValueByProduct.get(productId) ?? decimal(0);
        const newQuantity = oldQuantity.plus(receivedQuantity);
        const currentCost = productCostById.get(productId) ?? decimal(0);
        movingAverageCostByProduct.set(
          productId,
          oldQuantity
            .times(currentCost)
            .plus(receivedValue)
            .dividedBy(newQuantity)
            .toDecimalPlaces(4)
        );
      }

      const receipt = await tx.purReceipt.create({
        data: {
          orgId,
          orderId: order.id,
          warehouseId,
          receivedBy: userId,
          receivedAt,
          orderStatusBefore: order.status,
          notes: input.notes,
          lines: {
            create: selectedLines.map(({ line, amount, accruedValue }) => ({
              orderLineId: line.id,
              productId: line.productId,
              quantityReceived: amount,
              unitCost: line.unitCost,
              productCostBefore: productCostById.get(line.productId)!,
              productCostAfter: movingAverageCostByProduct.get(line.productId)!,
              accruedValue,
            })),
          },
        },
      });

      const newReceivedByLine = new Map<string, Prisma.Decimal>();
      for (const { line, amount } of selectedLines) {
        const quantityReceived = line.quantityReceived.plus(amount);
        newReceivedByLine.set(line.id, quantityReceived);
        await tx.purOrderLine.update({
          where: { id: line.id },
          data: { quantityReceived },
        });

        await applyOnHandDelta(tx, {
          orgId,
          warehouseId,
          productId: line.productId,
          delta: amount,
          type: 'IN',
          reference: {
            referenceType: 'PURCHASE_RECEIPT',
            referenceId: receipt.id,
            reason: `Receipt for ${order.orderNumber}`,
            notes: input.notes,
          },
        });
      }

      for (const productId of productIds) {
        await tx.invProduct.update({
          where: { id: productId, orgId },
          data: { cost: movingAverageCostByProduct.get(productId)! },
        });
      }

      const journalValue = sumDecimals(selectedLines.map(({ accruedValue }) => accruedValue));
      if (journalValue.greaterThan(0)) {
        const accounts = await getAccountsByCode(tx, orgId, ['1200', '2200']);
        await postJournal(tx, {
          orgId,
          createdBy: userId,
          date: receivedAt,
          description: `Receive purchase order ${order.orderNumber}`,
          referenceType: 'PURCHASE_RECEIPT',
          referenceId: receipt.id,
          lines: [
            {
              accountId: accounts.get('1200')!.id,
              debit: journalValue,
              description: 'Inventory received',
            },
            {
              accountId: accounts.get('2200')!.id,
              credit: journalValue,
              description: 'Goods received not invoiced',
            },
          ],
        });
      }
      await writeAudit(tx, {
        orgId,
        userId,
        entityType: 'PurReceipt',
        entityId: receipt.id,
        action: 'CREATE',
        newValues: {
          orderId: order.id,
          warehouseId,
          receiptValue: journalValue.toNumber(),
        },
      });

      const fullyReceived = order.lines.every((line) => {
        const received = newReceivedByLine.get(line.id) ?? line.quantityReceived;
        return received.greaterThanOrEqualTo(line.quantity);
      });
      const orderStatus = fullyReceived ? 'RECEIVED' : 'PARTIAL';
      const updatedOrder = await tx.purOrder.update({
        where: { id: order.id, orgId },
        data: { status: orderStatus },
        include: {
          vendor: true,
          warehouse: true,
          lines: { include: { product: true } },
        },
      });

      const completeReceipt = await tx.purReceipt.findUniqueOrThrow({
        where: { id: receipt.id },
        include: receiptInclude,
      });

      return { receipt: completeReceipt, order: updatedOrder };
    }, transactionOptions);
  }

  async reverse(orgId: string, userId: string, id: string, reason: string) {
    const reversalReason = reason.trim();
    if (!reversalReason) {
      throw new DomainError('A receipt reversal reason is required');
    }

    return db.$transaction(async (tx) => {
      const [receipt, actor] = await Promise.all([
        tx.purReceipt.findFirst({
          where: { id, orgId },
          include: {
            order: { include: { lines: true } },
            lines: { include: { orderLine: { include: accrualDocuments } } },
          },
        }),
        tx.user.findFirst({
          where: { id: userId, orgId, isActive: true, deletedAt: null },
          select: { id: true },
        }),
      ]);

      if (!receipt) throw new DomainError('Purchase receipt not found', 'NOT_FOUND');
      if (!actor) throw new DomainError('Reversing user not found or inactive', 'NOT_FOUND');
      if (receipt.reversedAt) {
        throw new DomainError('Purchase receipt has already been reversed', 'CONFLICT');
      }

      const productIds = [...new Set(receipt.lines.map((line) => line.productId))];
      const receiptQuantityByProduct = new Map<string, Prisma.Decimal>();
      const costSnapshots = new Map<
        string,
        { before: Prisma.Decimal; after: Prisma.Decimal }
      >();
      const newReceivedByLine = new Map<string, Prisma.Decimal>();

      for (const line of receipt.lines) {
        const existingSnapshot = costSnapshots.get(line.productId);
        if (
          existingSnapshot &&
          (!existingSnapshot.before.equals(line.productCostBefore) ||
            !existingSnapshot.after.equals(line.productCostAfter))
        ) {
          throw new DomainError(
            'Receipt cost snapshots are inconsistent and cannot be reversed safely',
            'CONFLICT'
          );
        }
        costSnapshots.set(line.productId, {
          before: line.productCostBefore,
          after: line.productCostAfter,
        });
        receiptQuantityByProduct.set(
          line.productId,
          (receiptQuantityByProduct.get(line.productId) ?? decimal(0)).plus(
            line.quantityReceived
          )
        );

        const newQuantityReceived = line.orderLine.quantityReceived.minus(
          line.quantityReceived
        );
        if (
          newQuantityReceived.isNegative() ||
          newQuantityReceived.lessThan(line.orderLine.quantityBilled)
        ) {
          throw new DomainError(
            `Receipt line ${line.id} has already been billed and cannot be reversed`,
            'CONFLICT'
          );
        }
        newReceivedByLine.set(line.orderLineId, newQuantityReceived);
      }

      const [products, stockRows, journal] = await Promise.all([
        tx.invProduct.findMany({
          where: { id: { in: productIds }, orgId },
          select: { id: true, cost: true },
        }),
        tx.invStock.findMany({
          where: {
            orgId,
            warehouseId: receipt.warehouseId,
            productId: { in: productIds },
          },
          select: { productId: true, quantity: true, reserved: true },
        }),
        tx.finJournal.findUnique({
          where: {
            orgId_referenceType_referenceId: {
              orgId,
              referenceType: 'PURCHASE_RECEIPT',
              referenceId: receipt.id,
            },
          },
          select: { id: true },
        }),
      ]);
      if (products.length !== productIds.length) {
        throw new DomainError('One or more receipt products no longer exist', 'CONFLICT');
      }

      const stockByProduct = new Map(stockRows.map((stock) => [stock.productId, stock]));
      for (const productId of productIds) {
        const [latestReceipt, laterMovements] = await Promise.all([
          tx.purReceipt.findFirst({
            where: {
              orgId,
              reversedAt: null,
              lines: { some: { productId } },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { id: true },
          }),
          // Later movements that changed the product's stock, in every warehouse (transfers only
          // move it between warehouses). Movements that were reversed themselves, such as a later
          // receipt or shipment and its reversal, net to zero; then the stock is what this receipt
          // left, and restoring its cost snapshot is exact.
          tx.invMovement.aggregate({
            where: {
              orgId,
              productId,
              createdAt: { gt: receipt.createdAt },
              type: { in: ['IN', 'OUT', 'ADJUSTMENT'] },
              NOT: {
                referenceType: 'PURCHASE_RECEIPT',
                referenceId: receipt.id,
              },
            },
            _sum: { quantity: true },
          }),
        ]);
        if (latestReceipt?.id !== receipt.id) {
          throw new DomainError(
            'A later receipt cost layer exists for this product; reverse it first',
            'CONFLICT'
          );
        }
        if (!(laterMovements._sum.quantity ?? decimal(0)).isZero()) {
          throw new DomainError(
            'Later stock movements of this product must be reversed first',
            'CONFLICT'
          );
        }

        const snapshot = costSnapshots.get(productId)!;
        const product = products.find((candidate) => candidate.id === productId)!;
        if (!product.cost.equals(snapshot.after)) {
          throw new DomainError(
            'Product cost changed after this receipt and cannot be restored safely',
            'CONFLICT'
          );
        }

        const stock = stockByProduct.get(productId);
        const reversibleQuantity = receiptQuantityByProduct.get(productId)!;
        const available = stock ? stock.quantity.minus(stock.reserved) : decimal(0);
        if (available.lessThan(reversibleQuantity)) {
          throw new DomainError(
            'Insufficient unreserved stock to reverse this receipt',
            'CONFLICT'
          );
        }
      }

      // A receipt whose lines are worth nothing in cents posted no journal.
      if (!journal && !sumDecimals(receipt.lines.map((line) => line.accruedValue)).isZero()) {
        throw new DomainError('Receipt journal was not found', 'CONFLICT');
      }

      const leftovers = receipt.lines.map((line) => leftoverAfterReversal(line.orderLine, line));
      for (const [index, line] of receipt.lines.entries()) {
        await tx.purOrderLine.update({
          where: { id: line.orderLineId },
          data: {
            quantityReceived: newReceivedByLine.get(line.orderLineId)!,
            accrualRounding: line.orderLine.accrualRounding.plus(leftovers[index]),
          },
        });
      }
      for (const productId of productIds) {
        await applyOnHandDelta(tx, {
          orgId,
          warehouseId: receipt.warehouseId,
          productId,
          delta: receiptQuantityByProduct.get(productId)!.negated(),
          type: 'OUT',
          reference: {
            referenceType: 'PURCHASE_RECEIPT_REVERSAL',
            referenceId: receipt.id,
            reason: reversalReason,
          },
        });
        await tx.invProduct.update({
          where: { id: productId, orgId },
          data: { cost: costSnapshots.get(productId)!.before },
        });
      }

      const reversal = journal && await reverseJournal(
        tx,
        orgId,
        journal.id,
        userId,
        `Purchase receipt reversed: ${reversalReason}`
      );
      // A leftover is what 2200 would still hold although the goods that remain are all billed:
      // the cents between what they were received and billed for. It goes to 5100.
      const leftover = sumDecimals(leftovers);
      if (!leftover.isZero()) {
        const accounts = await getAccountsByCode(tx, orgId, ['2200', '5100']);
        const [from, to] = leftover.isNegative() ? ['5100', '2200'] : ['2200', '5100'];
        await postJournal(tx, {
          orgId,
          createdBy: userId,
          date: reversal?.date,
          description: `Purchase rounding difference for ${receipt.order.orderNumber}`,
          referenceType: 'PURCHASE_RECEIPT_REVERSAL',
          referenceId: receipt.id,
          lines: [
            { accountId: accounts.get(from)!.id, debit: leftover.abs(), description: 'Purchase rounding difference' },
            { accountId: accounts.get(to)!.id, credit: leftover.abs(), description: 'Purchase rounding difference' },
          ],
        });
      }

      const updatedLineQuantities = receipt.order.lines.map(
        (line) => newReceivedByLine.get(line.id) ?? line.quantityReceived
      );
      // Not isPositive(), which is true for zero as well.
      const hasAnyReceipt = updatedLineQuantities.some((quantity) => quantity.greaterThan(0));
      const isFullyReceived = receipt.order.lines.every((line, index) =>
        updatedLineQuantities[index].greaterThanOrEqualTo(line.quantity)
      );
      const orderStatus =
        receipt.order.status === 'CANCELLED'
          ? 'CANCELLED'
          : isFullyReceived
            ? 'RECEIVED'
            : hasAnyReceipt
              ? 'PARTIAL'
              : await statusBeforeReceiving(tx, orgId, receipt.order.id);

      await tx.purReceipt.update({
        where: { id: receipt.id, orgId },
        data: {
          reversedAt: new Date(),
          reversedBy: userId,
          reversalReason,
        },
      });
      const updatedOrder = await tx.purOrder.update({
        where: { id: receipt.order.id, orgId },
        data: { status: orderStatus },
        include: {
          vendor: true,
          warehouse: true,
          lines: { include: { product: true } },
        },
      });
      await writeAudit(tx, {
        orgId,
        userId,
        entityType: 'PurReceipt',
        entityId: receipt.id,
        action: 'REVERSE',
        oldValues: { reversedAt: null },
        newValues: { reversalReason, orderStatus },
      });

      const reversedReceipt = await tx.purReceipt.findUniqueOrThrow({
        where: { id: receipt.id, orgId },
        include: receiptInclude,
      });
      return { receipt: reversedReceipt, order: updatedOrder };
    }, transactionOptions);
  }

  async getById(orgId: string, id: string) {
    return db.purReceipt.findUnique({
      where: { id, orgId },
      include: receiptInclude,
    });
  }

  async list(orgId: string, options: ListReceiptOptions) {
    const { page, pageSize, orderId, warehouseId, fromDate, toDate } = options;
    const where = {
      orgId,
      ...(orderId ? { orderId } : {}),
      ...(warehouseId ? { warehouseId } : {}),
      ...(fromDate || toDate
        ? {
            receivedAt: {
              ...(fromDate ? { gte: fromDate } : {}),
              ...(toDate ? { lte: toDate } : {}),
            },
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      db.purReceipt.findMany({
        where,
        include: {
          order: { include: { vendor: true } },
          warehouse: true,
          receiver: { select: { id: true, name: true, email: true } },
          reverser: { select: { id: true, name: true, email: true } },
          _count: { select: { lines: true } },
        },
        // Receipts of one day share their received date: break ties so pages never overlap.
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.purReceipt.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }
}
