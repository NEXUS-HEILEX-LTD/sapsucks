import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { assertInventoryOwnership } from '@/modules/inventory/stock/operations';
import { ReceiptService } from '../receipts/service';
import { calculatePurchaseTotals, DomainError } from '@/shared/domain';
import { assertBaseCurrency, nextDocumentNumber, writeAudit } from '@/shared/db/erp';
import { defaultWarehouseIdFor, organizationSettings } from '@/shared/db/organization-defaults';

type POStatus =
  | 'DRAFT'
  | 'PENDING'
  | 'APPROVED'
  | 'SENT'
  | 'PARTIAL'
  | 'RECEIVED'
  | 'CANCELLED';

interface POLineInput {
  productId: string;
  quantity: number;
  unitCost: number;
}

interface CreatePOInput {
  vendorId: string;
  /** Omitted: the organization's default warehouse. */
  warehouseId?: string;
  expectedDate?: Date;
  currency?: string;
  taxRate?: number;
  notes?: string;
  lines: POLineInput[];
}

interface UpdatePOInput {
  vendorId?: string;
  warehouseId?: string;
  expectedDate?: Date | null;
  taxRate?: number;
  notes?: string | null;
  /** Replaces every line of the draft when provided. */
  lines?: POLineInput[];
}

interface ReceiveInput {
  warehouseId?: string;
  receivedAt?: Date;
  lines: Array<{ lineId: string; quantity: number }>;
  notes?: string;
}

interface ListOptions {
  page: number;
  pageSize: number;
  status?: POStatus;
  statuses?: POStatus[];
  vendorId?: string;
  warehouseId?: string;
  search?: string;
  ids?: string[];
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

const orderInclude = {
  vendor: true,
  warehouse: true,
  lines: { include: { product: true } },
} as const;

/** Audit action names for manual purchase order transitions; approval is its own event. */
const statusChangeActions: Partial<Record<POStatus, string>> = {
  PENDING: 'SUBMIT',
  APPROVED: 'APPROVE',
  SENT: 'SEND',
  CANCELLED: 'CANCEL',
};

const allowedTransitions: Record<POStatus, POStatus[]> = {
  DRAFT: ['PENDING', 'CANCELLED'],
  PENDING: ['APPROVED', 'CANCELLED'],
  APPROVED: ['SENT', 'CANCELLED'],
  SENT: ['CANCELLED'],
  PARTIAL: ['CANCELLED'],
  RECEIVED: [],
  CANCELLED: [],
};

function assertValidLines(lines: POLineInput[]) {
  if (lines.length === 0) {
    throw new DomainError('At least one purchase order line is required');
  }
  if (
    lines.some(
      (line) =>
        !Number.isFinite(line.quantity) ||
        line.quantity <= 0 ||
        !Number.isFinite(line.unitCost) ||
        line.unitCost < 0
    )
  ) {
    throw new DomainError('Line quantity and unit cost are invalid');
  }
}

function assertValidTaxRate(taxRate?: number) {
  if (
    taxRate !== undefined &&
    (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100)
  ) {
    throw new DomainError('Tax rate must be between 0 and 100');
  }
}

export class PurchaseOrderService {
  async create(orgId: string, input: CreatePOInput, actorId?: string) {
    assertValidLines(input.lines);
    assertValidTaxRate(input.taxRate);

    const totals = calculatePurchaseTotals(input.lines, input.taxRate);
    const { subtotal, taxAmount, total } = totals;

    return db.$transaction(async (tx) => {
      const currency = await assertBaseCurrency(tx, orgId, input.currency);
      const vendor = await tx.purVendor.findFirst({
        where: {
          id: input.vendorId,
          orgId,
          isActive: true,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!vendor) {
        throw new DomainError('Vendor not found or inactive', 'NOT_FOUND');
      }

      const warehouseId = input.warehouseId ??
        await defaultWarehouseIdFor(tx, orgId, await organizationSettings(tx, orgId));
      if (!warehouseId) {
        throw new DomainError('Choose a delivery warehouse; no default warehouse is configured');
      }
      await assertInventoryOwnership(
        tx,
        orgId,
        [warehouseId],
        input.lines.map((line) => line.productId)
      );
      const orderNumber = await nextDocumentNumber(
        tx,
        orgId,
        'PURCHASE_ORDER',
        'PO'
      );

      const order = await tx.purOrder.create({
        data: {
          orgId,
          vendorId: input.vendorId,
          warehouseId,
          orderNumber,
          expectedDate: input.expectedDate,
          currency,
          subtotal,
          taxRate: totals.taxRate,
          taxAmount,
          total,
          notes: input.notes,
          lines: {
            create: input.lines.map((line, index) => ({
              lineNumber: index + 1,
              productId: line.productId,
              quantity: totals.lines[index].quantity,
              unitCost: totals.lines[index].unitPrice,
              total: totals.lineTotals[index],
            })),
          },
        },
        include: orderInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'PurOrder',
        entityId: order.id,
        action: 'CREATE',
        newValues: {
          orderNumber,
          vendorId: input.vendorId,
          warehouseId,
          total: total.toNumber(),
        },
      });
      return order;
    }, transactionOptions);
  }

  async getById(orgId: string, id: string) {
    return db.purOrder.findUnique({
      where: { id, orgId },
      include: {
        ...orderInclude,
        receipts: {
          orderBy: { receivedAt: 'desc' },
          include: { lines: true },
        },
        bills: { orderBy: { issueDate: 'desc' } },
      },
    });
  }

  async getByNumber(orgId: string, orderNumber: string) {
    return db.purOrder.findUnique({
      where: { orgId_orderNumber: { orgId, orderNumber } },
      include: orderInclude,
    });
  }

  async list(orgId: string, options: ListOptions) {
    const { page, pageSize, status, statuses, vendorId, warehouseId, search, ids } = options;
    const where: Prisma.PurOrderWhereInput = {
      orgId,
      ...(ids && ids.length > 0 ? { id: { in: ids } } : {}),
      ...(status
        ? { status }
        : statuses && statuses.length > 0
          ? { status: { in: statuses } }
          : {}),
      ...(vendorId ? { vendorId } : {}),
      ...(warehouseId ? { warehouseId } : {}),
      ...(search
        ? {
            OR: [
              { orderNumber: { contains: search, mode: 'insensitive' } },
              { vendor: { name: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      db.purOrder.findMany({
        where,
        include: {
          vendor: true,
          warehouse: true,
          _count: { select: { lines: true, receipts: true, bills: true } },
        },
        // Break creation-time ties so pages never repeat or skip an order.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.purOrder.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async updateStatus(orgId: string, id: string, status: POStatus, actorId?: string) {
    return db.$transaction(async (tx) => {
      const order = await tx.purOrder.findUnique({ where: { id, orgId } });
      if (!order) throw new DomainError('Purchase order not found', 'NOT_FOUND');
      if (status === 'PARTIAL' || status === 'RECEIVED') {
        throw new DomainError(
          'PARTIAL and RECEIVED statuses are managed by purchase receipts',
          'CONFLICT'
        );
      }
      if (order.status === status) return order;
      if (!allowedTransitions[order.status].includes(status)) {
        throw new DomainError(
          `Cannot change purchase order from ${order.status} to ${status}`,
          'CONFLICT'
        );
      }

      const updated = await tx.purOrder.update({
        where: { id, orgId },
        data: { status },
        include: orderInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'PurOrder',
        entityId: id,
        action: statusChangeActions[status] ?? 'STATUS_CHANGE',
        oldValues: { status: order.status },
        newValues: { status, orderNumber: order.orderNumber, total: order.total.toNumber() },
      });
      return updated;
    }, transactionOptions);
  }

  /** Edits a draft purchase order; header totals are recomputed from its (new) lines. */
  async update(orgId: string, id: string, input: UpdatePOInput, actorId?: string) {
    if (input.lines) assertValidLines(input.lines);
    assertValidTaxRate(input.taxRate);
    return db.$transaction(async (tx) => {
      const order = await tx.purOrder.findFirst({ where: { id, orgId }, include: { lines: true } });
      if (!order) throw new DomainError('Purchase order not found', 'NOT_FOUND');
      if (order.status !== 'DRAFT') {
        throw new DomainError('Only draft purchase orders can be edited', 'CONFLICT');
      }
      const vendorId = input.vendorId ?? order.vendorId;
      if (vendorId !== order.vendorId) {
        const vendor = await tx.purVendor.findFirst({
          where: { id: vendorId, orgId, isActive: true, deletedAt: null },
          select: { id: true },
        });
        if (!vendor) throw new DomainError('Vendor not found or inactive', 'NOT_FOUND');
      }
      const warehouseId = input.warehouseId ?? order.warehouseId;
      const lines = input.lines ?? order.lines
        .sort((a, b) => a.lineNumber - b.lineNumber)
        .map((line) => ({ productId: line.productId, quantity: line.quantity, unitCost: line.unitCost }));
      await assertInventoryOwnership(tx, orgId, [warehouseId], lines.map((line) => line.productId));
      const totals = calculatePurchaseTotals(lines, input.taxRate ?? order.taxRate);

      if (input.lines) {
        await tx.purOrderLine.deleteMany({ where: { orderId: id } });
        await tx.purOrderLine.createMany({
          data: input.lines.map((line, index) => ({
            orderId: id,
            lineNumber: index + 1,
            productId: line.productId,
            quantity: totals.lines[index].quantity,
            unitCost: totals.lines[index].unitPrice,
            total: totals.lineTotals[index],
          })),
        });
      }
      const updated = await tx.purOrder.update({
        where: { id, orgId },
        data: {
          vendorId,
          warehouseId,
          expectedDate: input.expectedDate,
          notes: input.notes,
          taxRate: totals.taxRate,
          subtotal: totals.subtotal,
          taxAmount: totals.taxAmount,
          total: totals.total,
        },
        include: orderInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'PurOrder',
        entityId: id,
        action: 'UPDATE',
        oldValues: { vendorId: order.vendorId, warehouseId: order.warehouseId, total: order.total.toNumber() },
        newValues: { vendorId, warehouseId, total: totals.total.toNumber() },
      });
      return updated;
    }, transactionOptions);
  }

  /** Deletes a draft purchase order. Submitted orders are cancelled instead, keeping their history. */
  async delete(orgId: string, id: string, actorId?: string) {
    return db.$transaction(async (tx) => {
      const order = await tx.purOrder.findFirst({ where: { id, orgId } });
      if (!order) throw new DomainError('Purchase order not found', 'NOT_FOUND');
      if (order.status !== 'DRAFT') {
        throw new DomainError('Only draft purchase orders can be deleted; cancel it instead', 'CONFLICT');
      }
      await tx.purOrder.delete({ where: { id } });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'PurOrder',
        entityId: id,
        action: 'DELETE',
        oldValues: {
          orderNumber: order.orderNumber,
          vendorId: order.vendorId,
          total: order.total.toNumber(),
        },
      });
    }, transactionOptions);
  }

  async receive(
    orgId: string,
    userId: string,
    id: string,
    input: ReceiveInput
  ) {
    return new ReceiptService().create(orgId, userId, {
      orderId: id,
      warehouseId: input.warehouseId,
      receivedAt: input.receivedAt,
      notes: input.notes,
      lines: input.lines.map((line) => ({
        orderLineId: line.lineId,
        quantity: line.quantity,
      })),
    });
  }

  async cancel(orgId: string, id: string, actorId?: string) {
    return this.updateStatus(orgId, id, 'CANCELLED', actorId);
  }
}
