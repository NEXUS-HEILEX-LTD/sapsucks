import { db } from '@/shared/db/client';

type QuoteStatus = 'DRAFT' | 'SENT' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'CONVERTED';

interface QuoteLineInput {
  productId: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
}

interface CreateQuoteInput {
  customerId: string;
  currency?: string;
  validUntil?: Date;
  notes?: string;
  lines: QuoteLineInput[];
}

interface UpdateQuoteInput {
  validUntil?: Date | null;
  notes?: string;
}

interface ListOptions {
  page: number;
  pageSize: number;
  status?: QuoteStatus;
  customerId?: string;
}

interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const quoteInclude = {
  lines: { include: { product: true } },
  customer: true,
};

function generateQuoteNumber(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `QT-${timestamp}${random}`;
}

function calculateLineTotal(line: QuoteLineInput): number {
  const gross = line.quantity * line.unitPrice;
  const discount = line.discount || 0;
  return gross * (1 - discount / 100);
}

function calculateTotals(lines: QuoteLineInput[]) {
  const subtotal = lines.reduce((sum, line) => sum + calculateLineTotal(line), 0);
  const taxAmount = 0; // Tax calculation would go here
  const total = subtotal + taxAmount;
  return { subtotal, taxAmount, total };
}

export class QuoteService {
  async create(orgId: string, input: CreateQuoteInput) {
    const { subtotal, taxAmount, total } = calculateTotals(input.lines);

    return db.salesQuote.create({
      data: {
        orgId,
        customerId: input.customerId,
        quoteNumber: generateQuoteNumber(),
        currency: input.currency,
        validUntil: input.validUntil,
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
      include: quoteInclude,
    });
  }

  async getById(orgId: string, id: string) {
    return db.salesQuote.findUnique({
      where: { id, orgId },
      include: quoteInclude,
    });
  }

  async getByNumber(orgId: string, quoteNumber: string) {
    return db.salesQuote.findUnique({
      where: { orgId_quoteNumber: { orgId, quoteNumber } },
      include: quoteInclude,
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
      db.salesQuote.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: { customer: true },
      }),
      db.salesQuote.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async updateStatus(orgId: string, id: string, status: QuoteStatus) {
    return db.salesQuote.update({
      where: { id, orgId },
      data: { status },
      include: quoteInclude,
    });
  }

  async updateLines(orgId: string, id: string, lines: QuoteLineInput[]) {
    const { subtotal, taxAmount, total } = calculateTotals(lines);

    // Delete existing lines
    await db.salesQuoteLine.deleteMany({
      where: { quoteId: id },
    });

    // Create new lines
    await db.salesQuoteLine.createMany({
      data: lines.map((line) => ({
        quoteId: id,
        productId: line.productId,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discount: line.discount || 0,
        total: calculateLineTotal(line),
      })),
    });

    // Update quote totals
    return db.salesQuote.update({
      where: { id, orgId },
      data: { subtotal, taxAmount, total },
      include: quoteInclude,
    });
  }

  async update(orgId: string, id: string, input: UpdateQuoteInput) {
    return db.salesQuote.update({
      where: { id, orgId },
      data: input,
      include: quoteInclude,
    });
  }
}
