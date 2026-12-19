import { Prisma, type InvoiceStatus } from '@prisma/client';
import { db } from '@/shared/db/client';
import {
  calculateDocumentTotals,
  documentLineSnapshots,
  DomainError,
  retaxDocument,
} from '@/shared/domain';
import { assertMoneyAmount, ZERO, type DecimalValue } from '@/shared/money';
import {
  assertCustomer,
  assertBaseCurrency,
  assertProducts,
  businessDateFor,
  nextDocumentNumber,
  writeAudit,
} from '@/shared/db/erp';
import { getAccountsByCode, postJournal, reverseJournal } from '@/modules/finance/posting';
import { cancelOpeningDocument } from '@/modules/finance/opening-balances/documents';
import { refreshAutomaticStatuses } from '@/shared/db/automatic-statuses';
import { LINE_ORDER } from '@/shared/listing';
import { calendarDay } from '@/shared/business-date';
import { printedParties } from '../printed-details';
import { openBalance, settlement, type InvoiceAmounts } from './settlement';

export interface InvoiceLineInput {
  productId: string;
  quantity: DecimalValue;
  unitPrice: DecimalValue;
  discount?: DecimalValue;
}

export interface CreateInvoiceInput {
  customerId: string;
  orderId: string;
  dueDate: Date;
  currency?: string;
  taxRate?: DecimalValue;
  notes?: string;
  lines: InvoiceLineInput[];
}

interface UpdateInvoiceInput {
  dueDate?: Date;
  taxRate?: number;
  /** null clears the notes. */
  notes?: string | null;
}

interface ListOptions {
  page: number;
  pageSize: number;
  status?: InvoiceStatus;
  statuses?: InvoiceStatus[];
  customerId?: string;
  overdue?: boolean;
  search?: string;
  ids?: string[];
  /** 'dueDate' lists the oldest due first, for allocating payments. */
  sort?: 'newest' | 'dueDate';
}

const invoiceInclude = {
  lines: { include: { product: true }, orderBy: LINE_ORDER },
  customer: true,
  order: true,
  arEntries: true,
  paymentApplications: { include: { payment: true } },
  creditNotes: {
    select: { id: true, creditNoteNumber: true, date: true, status: true, total: true, reason: true },
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
  writeOffs: {
    include: { account: { select: { code: true, name: true } } },
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
};

/** The statuses people can ask for. Credit notes and write-offs give the others. */
export type RequestedInvoiceStatus = Exclude<InvoiceStatus, 'CREDITED' | 'WRITTEN_OFF'>;

/** Adds what is still to pay. Nothing is, on a cancelled invoice. */
function withBalance<T extends InvoiceAmounts & { status: InvoiceStatus }>(invoice: T) {
  return { ...invoice, balance: invoice.status === 'CANCELLED' ? ZERO : openBalance(invoice) };
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

export class InvoiceService {
  async create(orgId: string, input: CreateInvoiceInput, actorId?: string) {
    const dueDate = calendarDay(input.dueDate);
    return db.$transaction(async (tx) => {
      // The issue date is today's calendar date in the organization's time zone.
      const issueDate = await businessDateFor(tx, orgId);
      if (dueDate < issueDate) {
        throw new DomainError('Due date cannot be in the past');
      }
      const currency = await assertBaseCurrency(tx, orgId, input.currency);
      await assertCustomer(tx, orgId, input.customerId);
      await assertProducts(tx, orgId, input.lines.map((line) => line.productId));
      const order = await tx.salesOrder.findFirst({
        where: { id: input.orderId, orgId },
        include: {
          lines: true,
          invoices: { where: { status: { not: 'CANCELLED' } }, select: { id: true } },
        },
      });
      if (!order) throw new DomainError('Order not found', 'NOT_FOUND');
      if (order.customerId !== input.customerId) throw new DomainError('Invoice customer must match order customer');
      if (!['SHIPPED', 'DELIVERED'].includes(order.status)) {
        throw new DomainError('Only shipped or delivered orders can be invoiced', 'CONFLICT');
      }
      if (order.invoices.length > 0) {
        throw new DomainError('This order already has an active invoice', 'CONFLICT');
      }
      // Invoices tax at the order's rate unless a rate is given explicitly.
      const totals = calculateDocumentTotals(input.lines, input.taxRate ?? order.taxRate);
      const expected = documentLineSnapshots(order.lines.map((line) => ({
        productId: line.productId,
        quantity: line.quantityFulfilled.greaterThan(0) ? line.quantityFulfilled : line.quantity,
        unitPrice: line.unitPrice,
        discount: line.discount,
      })));
      const supplied = documentLineSnapshots(
        input.lines.map((line, index) => ({ productId: line.productId, ...totals.lines[index] }))
      );
      if (expected.length !== supplied.length || expected.some((line, index) => line !== supplied[index])) {
        throw new DomainError('Invoice lines must match the fulfilled order lines');
      }
      const invoiceNumber = await nextDocumentNumber(tx, orgId, 'SALES_INVOICE', 'INV');
      const invoice = await tx.salesInvoice.create({
        data: {
          orgId,
          customerId: input.customerId,
          orderId: input.orderId,
          invoiceNumber,
          issueDate,
          dueDate,
          currency,
          taxRate: totals.taxRate,
          notes: input.notes,
          subtotal: totals.subtotal,
          taxAmount: totals.taxAmount,
          total: totals.total,
          lines: {
            create: input.lines.map((line, index) => ({
              lineNumber: index + 1,
              productId: line.productId,
              quantity: totals.lines[index].quantity,
              unitPrice: totals.lines[index].unitPrice,
              discount: totals.lines[index].discount,
              total: totals.lineTotals[index],
            })),
          },
        },
        include: invoiceInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesInvoice',
        entityId: invoice.id,
        action: 'CREATE_FROM_ORDER',
        newValues: { invoiceNumber, total: totals.total.toNumber() },
      });
      return invoice;
    }, transactionOptions);
  }

  async createFromOrder(orgId: string, orderId: string, dueDate: Date, actorId?: string) {
    const order = await db.salesOrder.findFirst({
      where: { id: orderId, orgId },
      include: { lines: { orderBy: LINE_ORDER } },
    });
    if (!order) throw new DomainError('Order not found', 'NOT_FOUND');
    return this.create(
      orgId,
      {
        customerId: order.customerId,
        orderId,
        dueDate,
        currency: order.currency,
        taxRate: order.taxRate,
        notes: order.notes ?? undefined,
        lines: order.lines.map((line) => ({
          productId: line.productId,
          quantity: line.quantityFulfilled.greaterThan(0) ? line.quantityFulfilled : line.quantity,
          unitPrice: line.unitPrice,
          discount: line.discount,
        })),
      },
      actorId
    );
  }

  async getById(orgId: string, id: string) {
    await refreshAutomaticStatuses(orgId);
    const invoice = await db.salesInvoice.findFirst({ where: { id, orgId }, include: invoiceInclude });
    if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
    return withBalance(invoice);
  }

  async getByNumber(orgId: string, invoiceNumber: string) {
    await refreshAutomaticStatuses(orgId);
    // An opening invoice may have the number of an invoice made here, which then comes first.
    const latest = (openingDate: null | { not: null }) => db.salesInvoice.findFirst({
      where: { orgId, invoiceNumber, openingDate },
      include: invoiceInclude,
      orderBy: { createdAt: 'desc' },
    });
    const invoice = (await latest(null)) ?? (await latest({ not: null }));
    if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
    return withBalance(invoice);
  }

  async list(orgId: string, options: ListOptions) {
    await refreshAutomaticStatuses(orgId);
    const where: Prisma.SalesInvoiceWhereInput = {
      orgId,
      ...(options.ids && options.ids.length > 0 ? { id: { in: options.ids } } : {}),
      ...(options.status
        ? { status: options.status }
        : options.statuses && options.statuses.length > 0
          ? { status: { in: options.statuses } }
          : {}),
      ...(options.customerId ? { customerId: options.customerId } : {}),
      // Due dates are calendar dates: an invoice is overdue from the day after its due date.
      ...(options.overdue
        ? { dueDate: { lt: await businessDateFor(db, orgId) }, status: { in: ['SENT', 'PARTIAL', 'OVERDUE'] } }
        : {}),
      ...(options.search
        ? {
            OR: [
              { invoiceNumber: { contains: options.search, mode: 'insensitive' } },
              { customer: { name: { contains: options.search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [data, total] = await Promise.all([
      db.salesInvoice.findMany({
        where,
        include: { customer: true, _count: { select: { lines: true, paymentApplications: true } } },
        omit: { companyDetails: true, customerDetails: true },
        // Break createdAt ties so offset pages never repeat or skip rows.
        orderBy: options.sort === 'dueDate'
          ? [{ dueDate: 'asc' }, { invoiceNumber: 'asc' }]
          : [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      db.salesInvoice.count({ where }),
    ]);
    return {
      data: data.map(withBalance),
      total,
      page: options.page,
      pageSize: options.pageSize,
      totalPages: Math.ceil(total / options.pageSize),
    };
  }

  async updateStatus(orgId: string, id: string, status: RequestedInvoiceStatus, actorId: string) {
    if (status === 'SENT') return this.issue(orgId, id, actorId);
    if (status === 'CANCELLED') return this.cancel(orgId, id, actorId);
    return db.$transaction(async (tx) => {
      const invoice = await tx.salesInvoice.findFirst({ where: { id, orgId } });
      if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
      if (status === 'DRAFT') throw new DomainError('An issued invoice cannot return to draft', 'CONFLICT');
      if (invoice.status === 'DRAFT') {
        throw new DomainError('Issue the invoice before changing its payment status', 'CONFLICT');
      }
      if (status === 'OVERDUE' && calendarDay(invoice.dueDate) >= (await businessDateFor(tx, orgId))) {
        throw new DomainError('Invoice is not overdue', 'CONFLICT');
      }
      const balance = openBalance(invoice);
      if (status === 'PAID' && balance.greaterThan(0)) {
        throw new DomainError('Invoice balance has not been fully paid', 'CONFLICT');
      }
      if (status === 'PARTIAL' && (invoice.paidAmount.lessThanOrEqualTo(0) || balance.lessThanOrEqualTo(0))) {
        throw new DomainError('Invoice does not have a partial payment balance', 'CONFLICT');
      }
      if (['PAID', 'CREDITED', 'WRITTEN_OFF', 'CANCELLED'].includes(invoice.status)) {
        throw new DomainError(`Invoice in ${invoice.status} status cannot be changed`, 'CONFLICT');
      }
      const updated = await tx.salesInvoice.update({ where: { id }, data: { status }, include: invoiceInclude });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesInvoice',
        entityId: id,
        action: 'STATUS_CHANGE',
        oldValues: { status: invoice.status },
        newValues: { status },
      });
      return updated;
    }, transactionOptions);
  }

  async issue(orgId: string, id: string, actorId: string) {
    return db.$transaction(async (tx) => {
      const invoice = await tx.salesInvoice.findFirst({
        where: { id, orgId },
        include: { lines: { select: { id: true, product: { select: { sku: true, name: true, unit: true } } } } },
      });
      if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
      if (invoice.status !== 'DRAFT') throw new DomainError('Only draft invoices can be issued', 'CONFLICT');
      // A zero-total invoice (a free-of-charge order) has nothing to post, as a journal needs
      // non-zero lines, and nothing to collect: it is paid as issued (SENT would turn OVERDUE).
      const nothingToCollect = invoice.total.isZero();
      if (!nothingToCollect) {
        const accounts = await getAccountsByCode(tx, orgId, ['1100', '4000', '2100']);
        await postJournal(tx, {
          orgId,
          createdBy: actorId,
          date: invoice.issueDate,
          // An invoice keeps the date it was created on.
          lockedRemedy: 'Cancel this draft and invoice the order again to give it a new date',
          description: `Issue invoice ${invoice.invoiceNumber}`,
          referenceType: 'SALES_INVOICE',
          referenceId: invoice.id,
          lines: [
            { accountId: accounts.get('1100')!.id, debit: invoice.total, description: 'Accounts receivable' },
            { accountId: accounts.get('4000')!.id, credit: invoice.subtotal, description: 'Sales revenue' },
            { accountId: accounts.get('2100')!.id, credit: invoice.taxAmount, description: 'Sales tax payable' },
          ],
        });
      }
      await tx.finArEntry.create({
        data: {
          orgId,
          customerId: invoice.customerId,
          invoiceId: invoice.id,
          amount: invoice.total,
          balance: invoice.total,
          dueDate: invoice.dueDate,
        },
      });
      const now = new Date();
      const updated = await tx.salesInvoice.update({
        where: { id },
        data: {
          ...(nothingToCollect ? { status: 'PAID', sentAt: now, paidAt: now } : { status: 'SENT', sentAt: now }),
          // From now on the invoice prints what it says today.
          ...(await printedParties(tx, orgId, invoice.customerId)),
          lines: { update: invoice.lines.map((line) => ({ where: { id: line.id }, data: line.product })) },
        },
        include: invoiceInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesInvoice',
        entityId: id,
        action: 'ISSUE',
      });
      return updated;
    }, transactionOptions);
  }

  async recordPayment(orgId: string, id: string, requestedAmount: number, actorId: string) {
    const amount = assertMoneyAmount(requestedAmount, 'Payment amount');
    return db.$transaction(async (tx) => {
      const invoice = await tx.salesInvoice.findFirst({ where: { id, orgId }, include: { arEntries: true } });
      if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
      if (!['SENT', 'PARTIAL', 'OVERDUE'].includes(invoice.status)) {
        throw new DomainError('Invoice is not open for payment', 'CONFLICT');
      }
      if (amount.greaterThan(openBalance(invoice))) throw new DomainError('Payment exceeds the invoice balance');
      const accounts = await getAccountsByCode(tx, orgId, ['1000', '1100']);
      // The payment and its journal carry the organization's business date.
      const date = await businessDateFor(tx, orgId);
      const payment = await tx.finPayment.create({
        data: {
          orgId,
          type: 'CUSTOMER_PAYMENT',
          entityId: invoice.customerId,
          accountId: accounts.get('1000')!.id,
          amount,
          method: 'MANUAL',
          date,
          createdBy: actorId,
          applications: { create: { invoiceId: invoice.id, amount, appliedOn: date } },
        },
      });
      const paidAmount = invoice.paidAmount.plus(amount);
      const arUpdate = await tx.finArEntry.updateMany({
        where: { orgId, invoiceId: invoice.id, balance: { gte: amount } },
        data: { balance: { decrement: amount } },
      });
      if (arUpdate.count !== 1) throw new DomainError('Accounts receivable entry is missing', 'CONFLICT');
      await postJournal(tx, {
        orgId,
        createdBy: actorId,
        date,
        description: `Customer payment for ${invoice.invoiceNumber}`,
        referenceType: 'FIN_PAYMENT',
        referenceId: payment.id,
        lines: [
          { accountId: accounts.get('1000')!.id, debit: amount, description: 'Cash received' },
          { accountId: accounts.get('1100')!.id, credit: amount, description: 'Accounts receivable' },
        ],
      });
      const updated = await tx.salesInvoice.update({
        where: { id },
        data: settlement(invoice, { paidAmount }),
        include: invoiceInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesInvoice',
        entityId: id,
        action: 'RECORD_PAYMENT',
        newValues: { paymentId: payment.id, amount: amount.toNumber(), paidAmount: paidAmount.toNumber() },
      });
      // Payments made here appear in the payment audit trail like those from the payments page.
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinPayment',
        entityId: payment.id,
        action: 'CREATE_CUSTOMER_PAYMENT',
        newValues: { amount: amount.toNumber(), applied: amount.toNumber(), unapplied: 0, applicationCount: 1 },
      });
      return updated;
    }, transactionOptions);
  }

  async update(orgId: string, id: string, input: UpdateInvoiceInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      const invoice = await tx.salesInvoice.findFirst({ where: { id, orgId } });
      if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
      if (invoice.status !== 'DRAFT') throw new DomainError('Only draft invoices can be edited', 'CONFLICT');
      const dueDate = input.dueDate ? calendarDay(input.dueDate) : undefined;
      if (dueDate && dueDate < calendarDay(invoice.issueDate)) {
        throw new DomainError('Due date cannot be before the issue date');
      }
      const data: Prisma.SalesInvoiceUpdateInput = { dueDate, notes: input.notes };
      if (input.taxRate !== undefined) {
        const retaxed = retaxDocument(invoice.subtotal, input.taxRate);
        data.taxRate = retaxed.taxRate;
        data.taxAmount = retaxed.taxAmount;
        data.total = retaxed.total;
      }
      const updated = await tx.salesInvoice.update({ where: { id }, data, include: invoiceInclude });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesInvoice',
        entityId: id,
        action: 'UPDATE',
      });
      return updated;
    }, transactionOptions);
  }

  private async cancel(orgId: string, id: string, actorId: string) {
    return db.$transaction(async (tx) => {
      const invoice = await tx.salesInvoice.findFirst({
        where: { id, orgId },
        include: {
          arEntries: true,
          creditNotes: { where: { status: 'ISSUED' }, select: { creditNoteNumber: true }, orderBy: { creditNoteNumber: 'asc' } },
        },
      });
      if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
      if (invoice.paidAmount.greaterThan(0)) throw new DomainError('Paid invoices cannot be cancelled', 'CONFLICT');
      // Their goods may be back in stock, and reversing the shipment would return them once more.
      if (invoice.creditNotes.length > 0) {
        const numbers = invoice.creditNotes.map((note) => note.creditNoteNumber).join(', ');
        throw new DomainError(`This invoice was credited. Cancel its credit notes first: ${numbers}`, 'CONFLICT');
      }
      if (invoice.writtenOffAmount.greaterThan(0)) {
        throw new DomainError('Part of this invoice was written off. Undo the write-off first', 'CONFLICT');
      }
      // A zero-total invoice is PAID from its issue without any money collected (see issue).
      const issuedWithNothingToCollect = invoice.status === 'PAID' && invoice.total.isZero();
      if (!['DRAFT', 'SENT', 'OVERDUE'].includes(invoice.status) && !issuedWithNothingToCollect) {
        throw new DomainError('Invoice cannot be cancelled in its current state', 'CONFLICT');
      }
      const { openingDate } = invoice;
      if (openingDate) {
        await cancelOpeningDocument(tx, { ...invoice, openingDate }, { actorId, kind: 'invoices', reason: 'Invoice cancelled' });
      } else if (invoice.status !== 'DRAFT') {
        const journal = await tx.finJournal.findFirst({
          where: { orgId, referenceType: 'SALES_INVOICE', referenceId: invoice.id, status: 'POSTED' },
        });
        if (journal) await reverseJournal(tx, orgId, journal.id, actorId, 'Invoice cancelled');
        // Preserve the entry so point-in-time aging can reconstruct periods before cancellation.
        await tx.finArEntry.updateMany({
          where: { orgId, invoiceId: invoice.id },
          data: { balance: 0 },
        });
      }
      const updated = await tx.salesInvoice.update({
        where: { id },
        data: { status: 'CANCELLED' },
        include: invoiceInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesInvoice',
        entityId: id,
        action: 'CANCEL',
      });
      return updated;
    }, transactionOptions);
  }
}
