import { Prisma, type OrderStatus } from '@prisma/client';
import { db } from '@/shared/db/client';
import { calculateDocumentTotals, decimal, DomainError, money } from '@/shared/domain';
import {
  assertCustomer,
  assertBaseCurrency,
  assertProducts,
  assertWarehouse,
  nextDocumentNumber,
  type TransactionClient,
  writeAudit,
} from '@/shared/db/erp';
import { getAccountsByCode, postJournal, reverseJournal } from '@/modules/finance/posting';
import {
  applyOnHandDelta,
  decimal as inventoryDecimal,
} from '@/modules/inventory/stock/operations';

export interface OrderLineInput {
  productId: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
}

export interface CreateOrderInput {
  customerId: string;
  quoteId?: string;
  warehouseId: string;
  currency?: string;
  taxRate?: number;
  notes?: string;
  lines: OrderLineInput[];
}

interface UpdateOrderInput {
  warehouseId?: string | null;
  notes?: string;
  taxRate?: number;
}

interface ListOptions {
  page: number;
  pageSize: number;
  status?: OrderStatus;
  customerId?: string;
  search?: string;
}

const orderInclude = {
  lines: { include: { product: true }, orderBy: { id: 'asc' as const } },
  customer: true,
  quote: true,
  warehouse: true,
  invoices: true,
};

const transitions: Record<OrderStatus, OrderStatus[]> = {
  DRAFT: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PROCESSING', 'SHIPPED', 'CANCELLED'],
  PROCESSING: ['SHIPPED', 'CANCELLED'],
  SHIPPED: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

export class OrderService {
  async create(orgId: string, input: CreateOrderInput, actorId?: string) {
    const totals = calculateDocumentTotals(input.lines, input.taxRate ?? 0);
    return db.$transaction(async (tx) => {
      const currency = await assertBaseCurrency(tx, orgId, input.currency);
      await assertCustomer(tx, orgId, input.customerId);
      await assertProducts(tx, orgId, input.lines.map((line) => line.productId));
      await assertWarehouse(tx, orgId, input.warehouseId);

      if (input.quoteId) {
        const quote = await tx.salesQuote.findFirst({
          where: { id: input.quoteId, orgId },
          include: { lines: true },
        });
        if (!quote) throw new DomainError('Quote not found', 'NOT_FOUND');
        if (quote.customerId !== input.customerId) {
          throw new DomainError('Order customer must match the quote customer');
        }
        if (quote.status !== 'ACCEPTED') {
          throw new DomainError('Only accepted quotes can be converted', 'CONFLICT');
        }
        const expectedLines = quote.lines
          .map((line) => ({
            productId: line.productId,
            quantity: decimal(line.quantity),
            unitPrice: decimal(line.unitPrice),
            discount: decimal(line.discount),
          }))
          .sort((a, b) => `${a.productId}:${a.quantity}:${a.unitPrice}:${a.discount}`.localeCompare(`${b.productId}:${b.quantity}:${b.unitPrice}:${b.discount}`));
        const suppliedLines = input.lines
          .map((line) => ({ ...line, discount: line.discount ?? 0 }))
          .sort((a, b) => `${a.productId}:${a.quantity}:${a.unitPrice}:${a.discount}`.localeCompare(`${b.productId}:${b.quantity}:${b.unitPrice}:${b.discount}`));
        const linesMatch = expectedLines.length === suppliedLines.length && expectedLines.every((line, index) => {
          const supplied = suppliedLines[index];
          return supplied && supplied.productId === line.productId &&
            Math.abs(supplied.quantity - line.quantity) <= 0.0001 &&
            Math.abs(supplied.unitPrice - line.unitPrice) <= 0.0001 &&
            Math.abs((supplied.discount ?? 0) - line.discount) <= 0.0001;
        });
        if (
          !linesMatch ||
          currency !== quote.currency.toUpperCase() ||
          Math.abs((input.taxRate ?? 0) - decimal(quote.taxRate)) > 0.0001
        ) {
          throw new DomainError(
            'Converted order must exactly match the accepted quote snapshot',
            'CONFLICT',
          );
        }
        const converted = await tx.salesQuote.updateMany({
          where: { id: input.quoteId, orgId, status: 'ACCEPTED' },
          data: { status: 'CONVERTED' },
        });
        if (converted.count !== 1) {
          throw new DomainError('Quote has already been converted', 'CONFLICT');
        }
      }

      const orderNumber = await nextDocumentNumber(tx, orgId, 'SALES_ORDER', 'SO');
      const order = await tx.salesOrder.create({
        data: {
          orgId,
          customerId: input.customerId,
          quoteId: input.quoteId,
          warehouseId: input.warehouseId,
          orderNumber,
          currency,
          taxRate: input.taxRate ?? 0,
          notes: input.notes,
          subtotal: totals.subtotal,
          taxAmount: totals.taxAmount,
          total: totals.total,
          lines: {
            create: input.lines.map((line, index) => ({
              productId: line.productId,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              discount: line.discount ?? 0,
              total: totals.lineTotals[index],
            })),
          },
        },
        include: orderInclude,
      });

      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesOrder',
        entityId: order.id,
        action: input.quoteId ? 'CONVERT_FROM_QUOTE' : 'CREATE',
        newValues: { orderNumber, total: totals.total },
      });
      return order;
    }, transactionOptions);
  }

  async createFromQuote(orgId: string, quoteId: string, warehouseId?: string, actorId?: string) {
    const [quote, defaultWarehouse] = await Promise.all([
      db.salesQuote.findFirst({
        where: { id: quoteId, orgId },
        include: { lines: true },
      }),
      warehouseId
        ? Promise.resolve(null)
        : db.invWarehouse.findFirst({
            where: { orgId, isActive: true, deletedAt: null },
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
            select: { id: true },
          }),
    ]);
    if (!quote) throw new DomainError('Quote not found', 'NOT_FOUND');
    const fulfillmentWarehouseId = warehouseId ?? defaultWarehouse?.id;
    if (!fulfillmentWarehouseId) {
      throw new DomainError(
        'Create an active warehouse before converting this quote',
        'CONFLICT',
      );
    }
    return this.create(
      orgId,
      {
        customerId: quote.customerId,
        quoteId,
        warehouseId: fulfillmentWarehouseId,
        currency: quote.currency,
        taxRate: decimal(quote.taxRate),
        notes: quote.notes ?? undefined,
        lines: quote.lines.map((line) => ({
          productId: line.productId,
          quantity: decimal(line.quantity),
          unitPrice: decimal(line.unitPrice),
          discount: decimal(line.discount),
        })),
      },
      actorId
    );
  }

  async getById(orgId: string, id: string) {
    const order = await db.salesOrder.findFirst({ where: { id, orgId }, include: orderInclude });
    if (!order) throw new DomainError('Order not found', 'NOT_FOUND');
    return order;
  }

  async getByNumber(orgId: string, orderNumber: string) {
    const order = await db.salesOrder.findUnique({
      where: { orgId_orderNumber: { orgId, orderNumber } },
      include: orderInclude,
    });
    if (!order) throw new DomainError('Order not found', 'NOT_FOUND');
    return order;
  }

  async list(orgId: string, options: ListOptions) {
    const where: Prisma.SalesOrderWhereInput = {
      orgId,
      ...(options.status ? { status: options.status } : {}),
      ...(options.customerId ? { customerId: options.customerId } : {}),
      ...(options.search
        ? {
            OR: [
              { orderNumber: { contains: options.search, mode: 'insensitive' } },
              { customer: { name: { contains: options.search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [data, total] = await Promise.all([
      db.salesOrder.findMany({
        where,
        include: { customer: true, warehouse: true, _count: { select: { lines: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      db.salesOrder.count({ where }),
    ]);
    return {
      data,
      total,
      page: options.page,
      pageSize: options.pageSize,
      totalPages: Math.ceil(total / options.pageSize),
    };
  }

  async updateStatus(orgId: string, id: string, status: OrderStatus, actorId: string) {
    return db.$transaction(async (tx) => {
      const order = await tx.salesOrder.findFirst({
        where: { id, orgId },
        include: { lines: true },
      });
      if (!order) throw new DomainError('Order not found', 'NOT_FOUND');
      if (order.status === status) return tx.salesOrder.findUniqueOrThrow({ where: { id }, include: orderInclude });
      if (!transitions[order.status].includes(status)) {
        throw new DomainError(`Cannot change order from ${order.status} to ${status}`, 'CONFLICT');
      }

      if (status === 'CONFIRMED') await this.reserveOrder(tx, orgId, order);
      if (status === 'CANCELLED') await this.releaseOrder(tx, orgId, order);
      if (status === 'SHIPPED') await this.shipOrder(tx, orgId, order, actorId);

      const updated = await tx.salesOrder.update({
        where: { id },
        data: { status, ...(status === 'SHIPPED' ? { fulfilledAt: new Date() } : {}) },
        include: orderInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesOrder',
        entityId: id,
        action: 'STATUS_CHANGE',
        oldValues: { status: order.status },
        newValues: { status },
      });
      return updated;
    }, transactionOptions);
  }

  async reverseShipment(
    orgId: string,
    id: string,
    reason: string,
    actorId: string
  ) {
    const reversalReason = reason.trim();
    if (!reversalReason) {
      throw new DomainError('A shipment reversal reason is required');
    }

    return db.$transaction(async (tx) => {
      const order = await tx.salesOrder.findFirst({
        where: { id, orgId },
        include: {
          lines: true,
          invoices: {
            select: {
              id: true,
              status: true,
              paymentApplications: {
                select: {
                  payment: { select: { id: true, reversedAt: true } },
                },
              },
            },
          },
        },
      });
      if (!order) throw new DomainError('Order not found', 'NOT_FOUND');
      if (order.status !== 'SHIPPED') {
        throw new DomainError('Only shipped, undelivered orders can have their shipment reversed', 'CONFLICT');
      }
      if (!order.warehouseId) {
        throw new DomainError('Order warehouse is missing', 'CONFLICT');
      }
      if (order.invoices.some((invoice) => invoice.status !== 'CANCELLED')) {
        throw new DomainError('Cancel the active invoice before reversing this shipment', 'CONFLICT');
      }
      if (
        order.invoices.some((invoice) =>
          invoice.paymentApplications.some((application) => !application.payment.reversedAt)
        )
      ) {
        throw new DomainError('Reverse active customer payments before reversing this shipment', 'CONFLICT');
      }
      if (order.lines.length === 0) {
        throw new DomainError('A shipment without order lines cannot be reversed safely', 'CONFLICT');
      }
      for (const line of order.lines) {
        const ordered = decimal(line.quantity);
        const fulfilled = decimal(line.quantityFulfilled);
        if (
          ordered <= 0 ||
          Math.abs(fulfilled - ordered) > 0.0001 ||
          decimal(line.quantityReserved) !== 0
        ) {
          throw new DomainError('Shipment quantities are inconsistent and cannot be reversed safely', 'CONFLICT');
        }
        if (line.fulfillmentUnitCost === null) {
          throw new DomainError('Shipment cost snapshot is missing and cannot be reversed safely', 'CONFLICT');
        }
      }

      const shipmentJournals = await tx.finJournal.findMany({
        where: {
          orgId,
          referenceType: 'SALES_ORDER_SHIPMENT',
          OR: [
            { referenceId: order.id },
            { referenceId: { startsWith: `${order.id}:shipment:` } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true, referenceId: true },
      });
      const postedShipmentJournals = shipmentJournals.filter(
        (journal) => journal.status === 'POSTED'
      );
      if (postedShipmentJournals.length > 1) {
        throw new DomainError('Multiple active shipment journals were found', 'CONFLICT');
      }
      const shipmentJournal = postedShipmentJournals[0];
      if (!shipmentJournal) {
        if (shipmentJournals.some((journal) => journal.status === 'REVERSED')) {
          throw new DomainError('This shipment has already been reversed', 'CONFLICT');
        }
        // Zero-cost shipments intentionally have no COGS journal. A shipped
        // order and no historical shipment journal is therefore a valid
        // zero-value reversal, not evidence of a partial transaction: shipment
        // and journal creation share the same serializable transaction.
      }

      const productIds = [...new Set(order.lines.map((line) => line.productId))];
      const returnedQuantityByProduct = new Map<string, Prisma.Decimal>();
      const returnedValueByProduct = new Map<string, Prisma.Decimal>();
      for (const line of order.lines) {
        const quantity = inventoryDecimal(line.quantityFulfilled);
        const unitCost = inventoryDecimal(line.fulfillmentUnitCost!);
        returnedQuantityByProduct.set(
          line.productId,
          (returnedQuantityByProduct.get(line.productId) ?? inventoryDecimal(0)).plus(quantity)
        );
        returnedValueByProduct.set(
          line.productId,
          (returnedValueByProduct.get(line.productId) ?? inventoryDecimal(0)).plus(
            quantity.times(unitCost)
          )
        );
      }
      const [products, stockRows] = await Promise.all([
        tx.invProduct.findMany({
          where: { orgId, id: { in: productIds } },
          select: { id: true, cost: true },
        }),
        tx.invStock.findMany({
          where: { orgId, productId: { in: productIds } },
          select: { productId: true, quantity: true },
        }),
      ]);
      if (products.length !== productIds.length) {
        throw new DomainError('One or more shipment products no longer exist', 'CONFLICT');
      }
      const onHandByProduct = new Map<string, Prisma.Decimal>();
      for (const stock of stockRows) {
        onHandByProduct.set(
          stock.productId,
          (onHandByProduct.get(stock.productId) ?? inventoryDecimal(0)).plus(stock.quantity)
        );
      }
      const costAfterReturnByProduct = new Map<string, Prisma.Decimal>();
      for (const product of products) {
        const currentQuantity = onHandByProduct.get(product.id) ?? inventoryDecimal(0);
        const returnedQuantity = returnedQuantityByProduct.get(product.id)!;
        const returnedValue = returnedValueByProduct.get(product.id)!;
        const quantityAfterReturn = currentQuantity.plus(returnedQuantity);
        costAfterReturnByProduct.set(
          product.id,
          currentQuantity
            .times(product.cost)
            .plus(returnedValue)
            .dividedBy(quantityAfterReturn)
            .toDecimalPlaces(4)
        );
      }

      const claimed = await tx.salesOrder.updateMany({
        where: { id: order.id, orgId, status: 'SHIPPED' },
        data: { status: 'CONFIRMED', fulfilledAt: null },
      });
      if (claimed.count !== 1) {
        throw new DomainError('Shipment has already been reversed or the order changed; retry', 'CONFLICT');
      }

      for (const line of order.lines) {
        const quantity = decimal(line.quantityFulfilled);
        const returnedStock = await applyOnHandDelta(tx, {
          orgId,
          warehouseId: order.warehouseId,
          productId: line.productId,
          delta: inventoryDecimal(quantity),
          type: 'IN',
          reference: {
            referenceType: 'SALES_ORDER_SHIPMENT_REVERSAL',
            referenceId: order.id,
            reason: reversalReason,
          },
        });
        const reserved = await tx.invStock.updateMany({
          where: {
            id: returnedStock.id,
            orgId,
            available: { gte: quantity },
          },
          data: {
            reserved: { increment: quantity },
            available: { decrement: quantity },
          },
        });
        if (reserved.count !== 1) {
          throw new DomainError('Returned stock could not be re-reserved for the order', 'CONFLICT');
        }
        await tx.invMovement.create({
          data: {
            orgId,
            productId: line.productId,
            warehouseId: order.warehouseId,
            type: 'RESERVE',
            quantity,
            referenceType: 'SALES_ORDER',
            referenceId: order.id,
            reason: `Re-reserved after shipment reversal: ${reversalReason}`,
            quantityBefore: returnedStock.quantity,
            quantityAfter: returnedStock.quantity,
          },
        });
        await tx.salesOrderLine.update({
          where: { id: line.id },
          data: {
            quantityReserved: quantity,
            quantityFulfilled: 0,
            fulfillmentUnitCost: null,
          },
        });
      }

      for (const productId of productIds) {
        await tx.invProduct.update({
          where: { id: productId, orgId },
          data: { cost: costAfterReturnByProduct.get(productId)! },
        });
      }

      if (shipmentJournal) {
        await reverseJournal(
          tx,
          orgId,
          shipmentJournal.id,
          actorId,
          `Sales order shipment reversed: ${reversalReason}`
        );
      }
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesOrder',
        entityId: order.id,
        action: 'REVERSE_SHIPMENT',
        oldValues: { status: 'SHIPPED' },
        newValues: {
          status: 'CONFIRMED',
          reason: reversalReason,
          journalId: shipmentJournal?.id ?? null,
          returnedInventoryValue: money(
            [...returnedValueByProduct.values()]
              .reduce((total, value) => total.plus(value), inventoryDecimal(0))
              .toNumber()
          ),
        },
      });

      return tx.salesOrder.findUniqueOrThrow({
        where: { id: order.id },
        include: orderInclude,
      });
    }, transactionOptions);
  }

  async updateLines(orgId: string, id: string, lines: OrderLineInput[], actorId?: string) {
    return db.$transaction(async (tx) => {
      const order = await tx.salesOrder.findFirst({ where: { id, orgId } });
      if (!order) throw new DomainError('Order not found', 'NOT_FOUND');
      if (order.status !== 'DRAFT') throw new DomainError('Only draft orders can be edited', 'CONFLICT');
      await assertProducts(tx, orgId, lines.map((line) => line.productId));
      const totals = calculateDocumentTotals(lines, decimal(order.taxRate));
      await tx.salesOrderLine.deleteMany({ where: { orderId: id } });
      await tx.salesOrderLine.createMany({
        data: lines.map((line, index) => ({
          orderId: id,
          productId: line.productId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discount: line.discount ?? 0,
          total: totals.lineTotals[index],
        })),
      });
      const updated = await tx.salesOrder.update({
        where: { id },
        data: { subtotal: totals.subtotal, taxAmount: totals.taxAmount, total: totals.total },
        include: orderInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesOrder',
        entityId: id,
        action: 'UPDATE_LINES',
      });
      return updated;
    });
  }

  async update(orgId: string, id: string, input: UpdateOrderInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      const order = await tx.salesOrder.findFirst({ where: { id, orgId } });
      if (!order) throw new DomainError('Order not found', 'NOT_FOUND');
      if (order.status !== 'DRAFT') throw new DomainError('Only draft orders can be edited', 'CONFLICT');
      if (input.warehouseId) await assertWarehouse(tx, orgId, input.warehouseId);
      const data: Prisma.SalesOrderUpdateInput = {
        notes: input.notes,
        warehouse: input.warehouseId === null
          ? { disconnect: true }
          : input.warehouseId
            ? { connect: { id: input.warehouseId } }
            : undefined,
      };
      if (input.taxRate !== undefined) {
        const taxAmount = Math.round(decimal(order.subtotal) * input.taxRate) / 100;
        data.taxRate = input.taxRate;
        data.taxAmount = taxAmount;
        data.total = decimal(order.subtotal) + taxAmount;
      }
      const updated = await tx.salesOrder.update({ where: { id }, data, include: orderInclude });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesOrder',
        entityId: id,
        action: 'UPDATE',
      });
      return updated;
    });
  }

  private async reserveOrder(
    tx: TransactionClient,
    orgId: string,
    order: Prisma.SalesOrderGetPayload<{ include: { lines: true } }>
  ) {
    if (!order.warehouseId) throw new DomainError('Select a warehouse before confirming the order');
    await assertWarehouse(tx, orgId, order.warehouseId);
    for (const line of order.lines) {
      const quantity = decimal(line.quantity);
      const stock = await tx.invStock.findUnique({
        where: {
          orgId_productId_warehouseId: { orgId, productId: line.productId, warehouseId: order.warehouseId },
        },
      });
      if (!stock || decimal(stock.available) < quantity) {
        throw new DomainError(`Insufficient available stock for product ${line.productId}`, 'CONFLICT');
      }
      const reserved = await tx.invStock.updateMany({
        where: { id: stock.id, orgId, available: { gte: quantity } },
        data: { reserved: { increment: quantity }, available: { decrement: quantity } },
      });
      if (reserved.count !== 1) {
        throw new DomainError(`Insufficient available stock for product ${line.productId}`, 'CONFLICT');
      }
      await tx.invMovement.create({
        data: {
          orgId,
          productId: line.productId,
          warehouseId: order.warehouseId,
          type: 'RESERVE',
          quantity,
          referenceType: 'SALES_ORDER',
          referenceId: order.id,
          reason: `Reserved for ${order.orderNumber}`,
          quantityBefore: stock.quantity,
          quantityAfter: stock.quantity,
        },
      });
      await tx.salesOrderLine.update({ where: { id: line.id }, data: { quantityReserved: quantity } });
    }
  }

  private async releaseOrder(
    tx: TransactionClient,
    orgId: string,
    order: Prisma.SalesOrderGetPayload<{ include: { lines: true } }>
  ) {
    if (!order.warehouseId) return;
    for (const line of order.lines) {
      const quantity = decimal(line.quantityReserved);
      if (quantity <= 0) continue;
      const stock = await tx.invStock.findUnique({
        where: {
          orgId_productId_warehouseId: { orgId, productId: line.productId, warehouseId: order.warehouseId },
        },
      });
      if (!stock || decimal(stock.reserved) < quantity) {
        throw new DomainError('Reserved stock is inconsistent', 'CONFLICT');
      }
      const released = await tx.invStock.updateMany({
        where: { id: stock.id, orgId, reserved: { gte: quantity } },
        data: { reserved: { decrement: quantity }, available: { increment: quantity } },
      });
      if (released.count !== 1) throw new DomainError('Reserved stock is inconsistent', 'CONFLICT');
      await tx.invMovement.create({
        data: {
          orgId,
          productId: line.productId,
          warehouseId: order.warehouseId,
          type: 'UNRESERVE',
          quantity,
          referenceType: 'SALES_ORDER',
          referenceId: order.id,
          reason: `Released for ${order.orderNumber}`,
          quantityBefore: stock.quantity,
          quantityAfter: stock.quantity,
        },
      });
      await tx.salesOrderLine.update({ where: { id: line.id }, data: { quantityReserved: 0 } });
    }
  }

  private async shipOrder(
    tx: TransactionClient,
    orgId: string,
    order: Prisma.SalesOrderGetPayload<{ include: { lines: true } }>,
    actorId: string
  ) {
    if (!order.warehouseId) throw new DomainError('Order warehouse is missing', 'CONFLICT');
    const [products, priorShipmentJournals] = await Promise.all([
      tx.invProduct.findMany({
        where: { orgId, id: { in: order.lines.map((line) => line.productId) } },
        select: { id: true, cost: true },
      }),
      tx.finJournal.findMany({
        where: {
          orgId,
          referenceType: 'SALES_ORDER_SHIPMENT',
          OR: [
            { referenceId: order.id },
            { referenceId: { startsWith: `${order.id}:shipment:` } },
          ],
        },
        select: { referenceId: true, status: true },
      }),
    ]);
    if (products.length !== new Set(order.lines.map((line) => line.productId)).size) {
      throw new DomainError('One or more order products were not found', 'NOT_FOUND');
    }
    if (priorShipmentJournals.some((journal) => journal.status === 'POSTED')) {
      throw new DomainError('This order already has an active shipment journal', 'CONFLICT');
    }
    const shipmentReferenceId = priorShipmentJournals.length === 0
      ? order.id
      : `${order.id}:shipment:${priorShipmentJournals.length + 1}`;
    const productCosts = new Map(products.map((product) => [product.id, decimal(product.cost)]));
    let costOfGoodsSold = inventoryDecimal(0);
    for (const line of order.lines) {
      const quantity = decimal(line.quantity);
      const reserved = decimal(line.quantityReserved);
      if (reserved < quantity) throw new DomainError('Order is not fully reserved', 'CONFLICT');
      const stock = await tx.invStock.findUnique({
        where: {
          orgId_productId_warehouseId: { orgId, productId: line.productId, warehouseId: order.warehouseId },
        },
      });
      if (!stock || decimal(stock.quantity) < quantity || decimal(stock.reserved) < quantity) {
        throw new DomainError('Stock is inconsistent for shipment', 'CONFLICT');
      }
      const shipped = await tx.invStock.updateMany({
        where: {
          id: stock.id,
          orgId,
          quantity: { gte: quantity },
          reserved: { gte: quantity },
        },
        data: { quantity: { decrement: quantity }, reserved: { decrement: quantity } },
      });
      if (shipped.count !== 1) throw new DomainError('Stock is inconsistent for shipment', 'CONFLICT');
      await tx.invMovement.create({
        data: {
          orgId,
          productId: line.productId,
          warehouseId: order.warehouseId,
          type: 'OUT',
          quantity: -quantity,
          referenceType: 'SALES_ORDER',
          referenceId: order.id,
          reason: `Shipped ${order.orderNumber}`,
          quantityBefore: stock.quantity,
          quantityAfter: decimal(stock.quantity) - quantity,
        },
      });
      await tx.salesOrderLine.update({
        where: { id: line.id },
        data: {
          quantityReserved: 0,
          quantityFulfilled: quantity,
          fulfillmentUnitCost: productCosts.get(line.productId) ?? 0,
        },
      });
      costOfGoodsSold = costOfGoodsSold.plus(
        inventoryDecimal(quantity).times(productCosts.get(line.productId) ?? 0)
      );
    }
    const journalCost = money(costOfGoodsSold.toNumber());
    if (journalCost > 0) {
      const accounts = await getAccountsByCode(tx, orgId, ['1200', '5000']);
      await postJournal(tx, {
        orgId,
        createdBy: actorId,
        description: `Cost of goods sold for ${order.orderNumber}`,
        referenceType: 'SALES_ORDER_SHIPMENT',
        referenceId: shipmentReferenceId,
        lines: [
          { accountId: accounts.get('5000')!.id, debit: journalCost, description: 'Cost of goods sold' },
          { accountId: accounts.get('1200')!.id, credit: journalCost, description: 'Inventory relieved' },
        ],
      });
    }
  }
}
