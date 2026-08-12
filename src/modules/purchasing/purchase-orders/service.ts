import { db } from '@/shared/db/client';

type POStatus = 'DRAFT' | 'PENDING' | 'SENT' | 'PARTIAL' | 'RECEIVED' | 'CANCELLED';

interface POLineInput {
  productId: string;
  quantity: number;
  unitPrice: number;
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
  lines: Array<{ lineId: string; quantity: number }>;
  notes?: string;
}

interface ListOptions {
  page: number;
  pageSize: number;
  status?: POStatus;
  vendorId?: string;
}

function generatePONumber(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  return `PO-${timestamp}`;
}

function calculateTotals(lines: POLineInput[], taxRate: number = 0) {
  const subtotal = lines.reduce((sum, line) => {
    return sum + line.quantity * line.unitPrice;
  }, 0);

  const taxAmount = Math.round(subtotal * (taxRate / 100) * 100) / 100;
  const total = subtotal + taxAmount;

  return { subtotal, taxAmount, total };
}

export class PurchaseOrderService {
  async create(orgId: string, input: CreatePOInput) {
    const { vendorId, warehouseId, expectedDate, currency, taxRate, notes, lines } = input;
    const { subtotal, taxAmount, total } = calculateTotals(lines, taxRate);

    return db.$transaction(async (tx) => {
      const po = await tx.purchOrder.create({
        data: {
          orgId,
          poNumber: generatePONumber(),
          vendorId,
          warehouseId,
          status: 'DRAFT',
          expectedDate,
          currency: currency ?? 'USD',
          subtotal,
          taxRate: taxRate ?? 0,
          taxAmount,
          total,
          notes,
        },
      });

      await tx.purchOrderLine.createMany({
        data: lines.map((line, index) => ({
          orderId: po.id,
          lineNumber: index + 1,
          productId: line.productId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          lineTotal: line.quantity * line.unitPrice,
          quantityReceived: 0,
        })),
      });

      return { ...po, lines };
    });
  }

  async getById(orgId: string, id: string) {
    return db.purchOrder.findUnique({
      where: { id, orgId },
      include: {
        vendor: true,
        warehouse: true,
        lines: { include: { product: true } },
      },
    });
  }

  async getByNumber(orgId: string, poNumber: string) {
    return db.purchOrder.findUnique({
      where: { orgId_poNumber: { orgId, poNumber } },
      include: {
        vendor: true,
        warehouse: true,
        lines: { include: { product: true } },
      },
    });
  }

  async list(orgId: string, options: ListOptions) {
    const { page, pageSize, status, vendorId } = options;
    const skip = (page - 1) * pageSize;

    const where: any = { orgId };
    if (status) where.status = status;
    if (vendorId) where.vendorId = vendorId;

    const [data, total] = await Promise.all([
      db.purchOrder.findMany({
        where,
        include: { vendor: true, warehouse: true },
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
      db.purchOrder.count({ where }),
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
    return db.purchOrder.update({
      where: { id, orgId },
      data: { status },
    });
  }

  async receive(orgId: string, id: string, input: ReceiveInput) {
    return db.$transaction(async (tx) => {
      const po = await tx.purchOrder.findUnique({
        where: { id, orgId },
        include: { lines: true },
      });

      if (!po) throw new Error('Purchase order not found');

      // Update received quantities for each line
      for (const { lineId, quantity } of input.lines) {
        const line = po.lines.find((l) => l.id === lineId);
        if (!line) continue;

        await tx.purchOrderLine.update({
          where: { id: lineId },
          data: { quantityReceived: line.quantityReceived + quantity },
        });
      }

      // Check if fully received
      const updatedPO = await tx.purchOrder.findUnique({
        where: { id },
        include: { lines: true },
      });

      const fullyReceived = updatedPO?.lines.every(
        (line) => line.quantityReceived >= line.quantity
      );

      const partiallyReceived = updatedPO?.lines.some(
        (line) => line.quantityReceived > 0
      );

      let newStatus: POStatus = po.status as POStatus;
      if (fullyReceived) {
        newStatus = 'RECEIVED';
      } else if (partiallyReceived) {
        newStatus = 'PARTIAL';
      }

      return tx.purchOrder.update({
        where: { id },
        data: { status: newStatus },
        include: { lines: true },
      });
    });
  }

  async cancel(orgId: string, id: string) {
    return db.purchOrder.update({
      where: { id, orgId },
      data: { status: 'CANCELLED' },
    });
  }
}
