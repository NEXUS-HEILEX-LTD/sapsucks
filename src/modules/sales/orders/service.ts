import { db } from '@/shared/db/client';

type OrderStatus = 'DRAFT' | 'CONFIRMED' | 'PROCESSING' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED';

interface OrderLineInput {
  productId: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
}

interface CreateOrderInput {
  customerId: string;
  quoteId?: string;
  currency?: string;
  notes?: string;
  lines: OrderLineInput[];
}

interface UpdateOrderInput {
  notes?: string;
}

interface ListOptions {
  page: number;
  pageSize: number;
  status?: OrderStatus;
  customerId?: string;
}

interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const orderInclude = {
  lines: { include: { product: true } },
  customer: true,
  quote: true,
};

function generateOrderNumber(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `SO-${timestamp}${random}`;
}

function calculateLineTotal(line: OrderLineInput): number {
  const gross = line.quantity * line.unitPrice;
  const discount = line.discount || 0;
  return gross * (1 - discount / 100);
}

function calculateTotals(lines: OrderLineInput[]) {
  const subtotal = lines.reduce((sum, line) => sum + calculateLineTotal(line), 0);
  const taxAmount = 0;
  const total = subtotal + taxAmount;
  return { subtotal, taxAmount, total };
}

export class OrderService {
  async create(orgId: string, input: CreateOrderInput) {
    const { subtotal, taxAmount, total } = calculateTotals(input.lines);

    const order = await db.salesOrder.create({
      data: {
        orgId,
        customerId: input.customerId,
        quoteId: input.quoteId,
        orderNumber: generateOrderNumber(),
        currency: input.currency,
        notes: input.notes,
        subtotal,
        taxAmount,
        total,
        lines: {
          create: input.lines.map((line) => ({
            productId: line.productId,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            discount: line.discount || 0,
            total: calculateLineTotal(line),
          })),
        },
      },
      include: orderInclude,
    });

    // Mark quote as converted if order was created from quote
    if (input.quoteId) {
      await db.salesQuote.update({
        where: { id: input.quoteId },
        data: { status: 'CONVERTED' },
      });
    }

    return order;
  }

  async getById(orgId: string, id: string) {
    return db.salesOrder.findUnique({
      where: { id, orgId },
      include: orderInclude,
    });
  }

  async getByNumber(orgId: string, orderNumber: string) {
    return db.salesOrder.findUnique({
      where: { orgId_orderNumber: { orgId, orderNumber } },
      include: orderInclude,
    });
  }

  async list(
    orgId: string,
    options: ListOptions
  ): Promise<PaginatedResult<any>> {
    const { page, pageSize, status, customerId } = options;
    const skip = (page - 1) * pageSize;

    const where: any = { orgId };

    if (status) {
      where.status = status;
    }

    if (customerId) {
      where.customerId = customerId;
    }

    const [data, total] = await Promise.all([
      db.salesOrder.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: { customer: true },
      }),
      db.salesOrder.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async updateStatus(orgId: string, id: string, status: OrderStatus) {
    return db.salesOrder.update({
      where: { id, orgId },
      data: { status },
      include: orderInclude,
    });
  }

  async updateLines(orgId: string, id: string, lines: OrderLineInput[]) {
    const { subtotal, taxAmount, total } = calculateTotals(lines);

    await db.salesOrderLine.deleteMany({
      where: { orderId: id },
    });

    await db.salesOrderLine.createMany({
      data: lines.map((line) => ({
        orderId: id,
        productId: line.productId,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discount: line.discount || 0,
        total: calculateLineTotal(line),
      })),
    });

    return db.salesOrder.update({
      where: { id, orgId },
      data: { subtotal, taxAmount, total },
      include: orderInclude,
    });
  }

  async update(orgId: string, id: string, input: UpdateOrderInput) {
    return db.salesOrder.update({
      where: { id, orgId },
      data: input,
      include: orderInclude,
    });
  }
}
