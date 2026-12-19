import { Prisma, type QuoteStatus } from '@prisma/client';
import { db } from '@/shared/db/client';
import { assertDocumentLines, calculateDocumentTotals, DomainError, retaxDocument } from '@/shared/domain';
import type { DecimalValue } from '@/shared/money';
import { withListPrices } from '@/modules/sales/pricing/resolution';
import { refreshAutomaticStatuses } from '@/shared/db/automatic-statuses';
import { LINE_ORDER } from '@/shared/listing';
import { defaultTaxRate, organizationSettings } from '@/shared/db/organization-defaults';
import {
  assertCustomer,
  assertBaseCurrency,
  assertProducts,
  nextDocumentNumber,
  writeAudit,
} from '@/shared/db/erp';

export interface QuoteLineInput {
  productId: string;
  quantity: DecimalValue;
  /** Omitted: taken from the customer's price list, else the organisation default list. */
  unitPrice?: DecimalValue;
  discount?: DecimalValue;
}

export interface CreateQuoteInput {
  customerId: string;
  currency?: string;
  validUntil?: Date;
  taxRate?: number;
  notes?: string;
  lines: QuoteLineInput[];
}

interface UpdateQuoteInput {
  customerId?: string;
  validUntil?: Date | null;
  taxRate?: number;
  /** null clears the notes. */
  notes?: string | null;
  /** Replaces every line of the draft when provided. */
  lines?: QuoteLineInput[];
}

interface ListOptions {
  page: number;
  pageSize: number;
  status?: QuoteStatus;
  customerId?: string;
  search?: string;
}

const quoteInclude = {
  lines: { include: { product: true }, orderBy: LINE_ORDER },
  customer: true,
};

const transitions: Record<QuoteStatus, QuoteStatus[]> = {
  DRAFT: ['SENT', 'EXPIRED'],
  SENT: ['ACCEPTED', 'REJECTED', 'EXPIRED'],
  // Only converting the quote into an order (OrderService.create) makes it CONVERTED.
  ACCEPTED: [],
  REJECTED: [],
  EXPIRED: [],
  CONVERTED: [],
};

/**
 * Quote writes compute what they store from the row they read (totals, the status transition),
 * so a concurrent write to the same quote must fail (retryably) rather than mix with theirs.
 * Creating is serializable too, so a quote cannot slip in while its customer is deactivated.
 */
const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

/**
 * Writes an edited draft's header only while the quote is still a draft: it may have been sent,
 * accepted or converted since it was read. The write also locks the row while its lines change.
 */
async function claimDraftQuote(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  data: Prisma.SalesQuoteUncheckedUpdateManyInput
): Promise<void> {
  const claimed = await tx.salesQuote.updateMany({ where: { id, orgId, status: 'DRAFT' }, data });
  if (claimed.count !== 1) throw new DomainError('Only draft quotes can be edited', 'CONFLICT');
}

export class QuoteService {
  async create(orgId: string, input: CreateQuoteInput, actorId?: string) {
    assertDocumentLines(input.lines, input.taxRate ?? 0);
    return db.$transaction(async (tx) => {
      const currency = await assertBaseCurrency(tx, orgId, input.currency);
      await assertCustomer(tx, orgId, input.customerId);
      await assertProducts(tx, orgId, input.lines.map((line) => line.productId));
      const lines = await withListPrices(tx, orgId, input.customerId, input.lines);
      // Without an explicit rate, the organization's default sales tax rate applies.
      const taxRate = input.taxRate ?? defaultTaxRate(await organizationSettings(tx, orgId));
      const totals = calculateDocumentTotals(lines, taxRate);
      const quoteNumber = await nextDocumentNumber(tx, orgId, 'SALES_QUOTE', 'QT');
      const quote = await tx.salesQuote.create({
        data: {
          orgId,
          customerId: input.customerId,
          quoteNumber,
          currency,
          validUntil: input.validUntil,
          taxRate: totals.taxRate,
          notes: input.notes,
          subtotal: totals.subtotal,
          taxAmount: totals.taxAmount,
          total: totals.total,
          lines: {
            create: lines.map((line, index) => ({
              lineNumber: index + 1,
              productId: line.productId,
              quantity: totals.lines[index].quantity,
              unitPrice: totals.lines[index].unitPrice,
              discount: totals.lines[index].discount,
              total: totals.lineTotals[index],
            })),
          },
        },
        include: quoteInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesQuote',
        entityId: quote.id,
        action: 'CREATE',
        newValues: { quoteNumber, total: totals.total.toNumber() },
      });
      return quote;
    }, transactionOptions);
  }

  async getById(orgId: string, id: string) {
    await refreshAutomaticStatuses(orgId);
    const quote = await db.salesQuote.findFirst({ where: { id, orgId }, include: quoteInclude });
    if (!quote) throw new DomainError('Quote not found', 'NOT_FOUND');
    return quote;
  }

  async getByNumber(orgId: string, quoteNumber: string) {
    await refreshAutomaticStatuses(orgId);
    const quote = await db.salesQuote.findUnique({
      where: { orgId_quoteNumber: { orgId, quoteNumber } },
      include: quoteInclude,
    });
    if (!quote) throw new DomainError('Quote not found', 'NOT_FOUND');
    return quote;
  }

  async list(orgId: string, options: ListOptions) {
    await refreshAutomaticStatuses(orgId);
    const where: Prisma.SalesQuoteWhereInput = {
      orgId,
      ...(options.status ? { status: options.status } : {}),
      ...(options.customerId ? { customerId: options.customerId } : {}),
      ...(options.search
        ? {
            OR: [
              { quoteNumber: { contains: options.search, mode: 'insensitive' } },
              { customer: { name: { contains: options.search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [data, total] = await Promise.all([
      db.salesQuote.findMany({
        where,
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
        // Break createdAt ties so offset pages never repeat or skip rows.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: { customer: true, _count: { select: { lines: true } } },
      }),
      db.salesQuote.count({ where }),
    ]);
    return {
      data,
      total,
      page: options.page,
      pageSize: options.pageSize,
      totalPages: Math.ceil(total / options.pageSize),
    };
  }

  async updateStatus(orgId: string, id: string, status: QuoteStatus, actorId?: string) {
    // An expired quote can no longer be sent or accepted.
    await refreshAutomaticStatuses(orgId);
    return db.$transaction(async (tx) => {
      const quote = await tx.salesQuote.findFirst({ where: { id, orgId } });
      if (!quote) throw new DomainError('Quote not found', 'NOT_FOUND');
      if (quote.status !== status && !transitions[quote.status].includes(status)) {
        throw new DomainError(`Cannot change quote from ${quote.status} to ${status}`, 'CONFLICT');
      }
      const updated = await tx.salesQuote.update({
        where: { id },
        data: { status },
        include: quoteInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesQuote',
        entityId: id,
        action: 'STATUS_CHANGE',
        oldValues: { status: quote.status },
        newValues: { status },
      });
      return updated;
    }, transactionOptions);
  }

  async updateLines(orgId: string, id: string, lines: QuoteLineInput[], actorId?: string) {
    return db.$transaction(async (tx) => {
      const quote = await tx.salesQuote.findFirst({ where: { id, orgId } });
      if (!quote) throw new DomainError('Quote not found', 'NOT_FOUND');
      if (quote.status !== 'DRAFT') throw new DomainError('Only draft quotes can be edited', 'CONFLICT');
      await assertProducts(tx, orgId, lines.map((line) => line.productId));
      const pricedLines = await withListPrices(tx, orgId, quote.customerId, lines);
      const totals = calculateDocumentTotals(pricedLines, quote.taxRate);
      await claimDraftQuote(tx, orgId, id, { subtotal: totals.subtotal, taxAmount: totals.taxAmount, total: totals.total });
      await tx.salesQuoteLine.deleteMany({ where: { quoteId: id } });
      await tx.salesQuoteLine.createMany({
        data: pricedLines.map((line, index) => ({
          lineNumber: index + 1,
          quoteId: id,
          productId: line.productId,
          quantity: totals.lines[index].quantity,
          unitPrice: totals.lines[index].unitPrice,
          discount: totals.lines[index].discount,
          total: totals.lineTotals[index],
        })),
      });
      const updated = await tx.salesQuote.findUniqueOrThrow({ where: { id }, include: quoteInclude });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesQuote',
        entityId: id,
        action: 'UPDATE_LINES',
        newValues: { lineCount: lines.length, total: totals.total.toNumber() },
      });
      return updated;
    }, transactionOptions);
  }

  async update(orgId: string, id: string, input: UpdateQuoteInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      const quote = await tx.salesQuote.findFirst({ where: { id, orgId } });
      if (!quote) throw new DomainError('Quote not found', 'NOT_FOUND');
      if (quote.status !== 'DRAFT') throw new DomainError('Only draft quotes can be edited', 'CONFLICT');
      const data: Prisma.SalesQuoteUncheckedUpdateManyInput = { validUntil: input.validUntil, notes: input.notes };
      if (input.customerId && input.customerId !== quote.customerId) {
        await assertCustomer(tx, orgId, input.customerId);
        data.customerId = input.customerId;
      }
      if (input.lines) await assertProducts(tx, orgId, input.lines.map((line) => line.productId));
      const lines = input.lines
        ? await withListPrices(tx, orgId, input.customerId ?? quote.customerId, input.lines)
        : undefined;
      const totals = lines ? calculateDocumentTotals(lines, input.taxRate ?? quote.taxRate) : undefined;
      if (totals) {
        data.taxRate = totals.taxRate;
        data.subtotal = totals.subtotal;
        data.taxAmount = totals.taxAmount;
        data.total = totals.total;
      } else if (input.taxRate !== undefined) {
        const retaxed = retaxDocument(quote.subtotal, input.taxRate);
        data.taxRate = retaxed.taxRate;
        data.taxAmount = retaxed.taxAmount;
        data.total = retaxed.total;
      }
      await claimDraftQuote(tx, orgId, id, data);
      if (lines && totals) {
        await tx.salesQuoteLine.deleteMany({ where: { quoteId: id } });
        await tx.salesQuoteLine.createMany({
          data: lines.map((line, index) => ({
            lineNumber: index + 1,
            quoteId: id,
            productId: line.productId,
            quantity: totals.lines[index].quantity,
            unitPrice: totals.lines[index].unitPrice,
            discount: totals.lines[index].discount,
            total: totals.lineTotals[index],
          })),
        });
      }
      const updated = await tx.salesQuote.findUniqueOrThrow({ where: { id }, include: quoteInclude });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesQuote',
        entityId: id,
        action: 'UPDATE',
        oldValues: { customerId: quote.customerId, total: quote.total.toNumber() },
        newValues: { customerId: updated.customerId, total: updated.total.toNumber() },
      });
      return updated;
    }, transactionOptions);
  }
}
