import { db } from '@/shared/db/client';

type InvoiceStatus = 'DRAFT' | 'SENT' | 'PARTIAL' | 'PAID' | 'OVERDUE' | 'CANCELLED';

interface InvoiceLineInput {
  productId: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
}

interface CreateInvoiceInput {
  customerId: string;
  orderId?: string;
  dueDate: Date;
  currency?: string;
  notes?: string;
  lines: InvoiceLineInput[];
}

interface UpdateInvoiceInput {
  dueDate?: Date;
  notes?: string;
}

interface ListOptions {
  page: number;
  pageSize: number;
  status?: InvoiceStatus;
  customerId?: string;
}

interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const invoiceInclude = {
  lines: { include: { product: true } },
  customer: true,
  order: true,
};

function generateInvoiceNumber(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `INV-${timestamp}${random}`;
}

function calculateLineTotal(line: InvoiceLineInput): number {
  const gross = line.quantity * line.unitPrice;
  const discount = line.discount || 0;
  return gross * (1 - discount / 100);
}

function calculateTotals(lines: InvoiceLineInput[]) {
  const subtotal = lines.reduce((sum, line) => sum + calculateLineTotal(line), 0);
  const taxAmount = 0;
  const total = subtotal + taxAmount;
  return { subtotal, taxAmount, total };
}

export class InvoiceService {
  async create(orgId: string, input: CreateInvoiceInput) {
    const { subtotal, taxAmount, total } = calculateTotals(input.lines);

    return db.salesInvoice.create({
      data: {
        orgId,
        customerId: input.customerId,
        orderId: input.orderId,
        invoiceNumber: generateInvoiceNumber(),
        dueDate: input.dueDate,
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
      include: invoiceInclude,
    });
  }

  async getById(orgId: string, id: string) {
    return db.salesInvoice.findUnique({
      where: { id, orgId },
      include: invoiceInclude,
    });
  }

  async getByNumber(orgId: string, invoiceNumber: string) {
    return db.salesInvoice.findUnique({
      where: { orgId_invoiceNumber: { orgId, invoiceNumber } },
      include: invoiceInclude,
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
      db.salesInvoice.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: { customer: true },
      }),
      db.salesInvoice.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async updateStatus(orgId: string, id: string, status: InvoiceStatus) {
    return db.salesInvoice.update({
      where: { id, orgId },
      data: { status },
      include: invoiceInclude,
    });
  }

  async recordPayment(orgId: string, id: string, amount: number) {
    const invoice = await db.salesInvoice.findUnique({
      where: { id, orgId },
    });

    if (!invoice) {
      throw new Error('Invoice not found');
    }

    const newPaidAmount = Number(invoice.paidAmount) + amount;
    const total = Number(invoice.total);
    const status: InvoiceStatus = newPaidAmount >= total ? 'PAID' : 'PARTIAL';

    return db.salesInvoice.update({
      where: { id, orgId },
      data: { paidAmount: newPaidAmount, status },
      include: invoiceInclude,
    });
  }

  async update(orgId: string, id: string, input: UpdateInvoiceInput) {
    return db.salesInvoice.update({
      where: { id, orgId },
      data: input,
      include: invoiceInclude,
    });
  }
}
