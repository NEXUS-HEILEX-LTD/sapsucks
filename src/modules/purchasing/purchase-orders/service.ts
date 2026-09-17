import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { assertInventoryOwnership, decimal } from '@/modules/inventory/stock/operations';
import { ReceiptService } from '../receipts/service';
import { DomainError } from '@/shared/domain';
import { assertBaseCurrency, nextDocumentNumber } from '@/shared/db/erp';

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
  warehouseId: string;
  expectedDate?: Date;
  currency?: string;
  taxRate?: number;
  notes?: string;
  lines: POLineInput[];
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
  vendorId?: string;
  warehouseId?: string;
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

const orderInclude = {
  vendor: true,
  warehouse: true,
  lines: { include: { product: true } },
} as const;

const allowedTransitions: Record<POStatus, POStatus[]> = {
  DRAFT: ['PENDING', 'CANCELLED'],
  PENDING: ['APPROVED', 'CANCELLED'],
  APPROVED: ['SENT', 'CANCELLED'],
  SENT: ['CANCELLED'],
  PARTIAL: ['CANCELLED'],
  RECEIVED: [],
  CANCELLED: [],
};

function calculateTotals(lines: POLineInput[], taxRate = 0) {
  const subtotal = lines.reduce(
    (sum, line) => sum.plus(decimal(line.quantity).times(line.unitCost)),
    decimal(0)
  );
  const taxAmount = subtotal.times(taxRate).dividedBy(100).toDecimalPlaces(4);
  return { subtotal, taxAmount, total: subtotal.plus(taxAmount) };
}

export class PurchaseOrderService {
  async create(orgId: string, input: CreatePOInput) {
    if (input.lines.length === 0) {
      throw new DomainError('At least one purchase order line is required');
    }
    if (
      input.lines.some(
        (line) =>
          !Number.isFinite(line.quantity) ||
          line.quantity <= 0 ||
          !Number.isFinite(line.unitCost) ||
          line.unitCost < 0
      )
    ) {
      throw new DomainError('Line quantity and unit cost are invalid');
    }
    if (
      input.taxRate !== undefined &&
      (!Number.isFinite(input.taxRate) || input.taxRate < 0 || input.taxRate > 100)
    ) {
      throw new DomainError('Tax rate must be between 0 and 100');
    }

    const { subtotal, taxAmount, total } = calculateTotals(
      input.lines,
      input.taxRate
    );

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

      await assertInventoryOwnership(
        tx,
        orgId,
        [input.warehouseId],
        input.lines.map((line) => line.productId)
      );
      const orderNumber = await nextDocumentNumber(
        tx,
        orgId,
        'PURCHASE_ORDER',
        'PO'
      );

      return tx.purOrder.create({
        data: {
          orgId,
          vendorId: input.vendorId,
          warehouseId: input.warehouseId,
          orderNumber,
          expectedDate: input.expectedDate,
          currency,
          subtotal,
          taxRate: input.taxRate ?? 0,
          taxAmount,
          total,
          notes: input.notes,
          lines: {
            create: input.lines.map((line, index) => ({
              lineNumber: index + 1,
              productId: line.productId,
              quantity: line.quantity,
              unitCost: line.unitCost,
              total: decimal(line.quantity).times(line.unitCost),
            })),
          },
        },
        include: orderInclude,
      });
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
    const { page, pageSize, status, vendorId, warehouseId } = options;
    const where = {
      orgId,
      ...(status ? { status } : {}),
      ...(vendorId ? { vendorId } : {}),
      ...(warehouseId ? { warehouseId } : {}),
    };

    const [data, total] = await Promise.all([
      db.purOrder.findMany({
        where,
        include: {
          vendor: true,
          warehouse: true,
          _count: { select: { lines: true, receipts: true, bills: true } },
        },
        orderBy: { createdAt: 'desc' },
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

  async updateStatus(orgId: string, id: string, status: POStatus) {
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

      return tx.purOrder.update({
        where: { id, orgId },
        data: { status },
        include: orderInclude,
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

  async cancel(orgId: string, id: string) {
    return this.updateStatus(orgId, id, 'CANCELLED');
  }
}
