import { Prisma, type InvoiceStatus } from '@prisma/client';
import { db } from '@/shared/db/client';
import { calculateDocumentTotals, decimal, DomainError, money } from '@/shared/domain';
import {
  assertCustomer,
  assertBaseCurrency,
  assertProducts,
  nextDocumentNumber,
  writeAudit,
} from '@/shared/db/erp';
import { getAccountsByCode, postJournal, reverseJournal } from '@/modules/finance/posting';

export interface InvoiceLineInput {
  productId: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
}

export interface CreateInvoiceInput {
  customerId: string;
  orderId: string;
  dueDate: Date;
  currency?: string;
  taxRate?: number;
  notes?: string;
  lines: InvoiceLineInput[];
}

interface UpdateInvoiceInput {
  dueDate?: Date;
  taxRate?: number;
  notes?: string;
}

interface ListOptions {
  page: number;
  pageSize: number;
  status?: InvoiceStatus;
  customerId?: string;
  overdue?: boolean;
  search?: string;
}

const invoiceInclude = {
  lines: { include: { product: true }, orderBy: { id: 'asc' as const } },
  customer: true,
  order: true,
  arEntries: true,
  paymentApplications: { include: { payment: true } },
};

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

export class InvoiceService {
  async create(orgId: string, input: CreateInvoiceInput, actorId?: string) {
    const issueDate = new Date();
    issueDate.setHours(0, 0, 0, 0);
    if (input.dueDate < issueDate) {
      throw new DomainError('Due date cannot be in the past');
    }
    const totals = calculateDocumentTotals(input.lines, input.taxRate ?? 0);
    return db.$transaction(async (tx) => {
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
      const expected = order.lines
        .map((line) => ({
          productId: line.productId,
          quantity: decimal(line.quantityFulfilled) > 0
            ? decimal(line.quantityFulfilled)
            : decimal(line.quantity),
          unitPrice: decimal(line.unitPrice),
          discount: decimal(line.discount),
        }))
        .sort((a, b) => `${a.productId}:${a.unitPrice}:${a.quantity}`.localeCompare(`${b.productId}:${b.unitPrice}:${b.quantity}`));
      const supplied = input.lines
        .map((line) => ({ ...line, discount: line.discount ?? 0 }))
        .sort((a, b) => `${a.productId}:${a.unitPrice}:${a.quantity}`.localeCompare(`${b.productId}:${b.unitPrice}:${b.quantity}`));
      if (expected.length !== supplied.length || expected.some((line, index) => {
        const candidate = supplied[index];
        return !candidate || candidate.productId !== line.productId ||
          Math.abs(candidate.quantity - line.quantity) > 0.0001 ||
          Math.abs(candidate.unitPrice - line.unitPrice) > 0.0001 ||
          Math.abs((candidate.discount ?? 0) - line.discount) > 0.0001;
      })) {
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
          dueDate: input.dueDate,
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
        include: invoiceInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesInvoice',
        entityId: invoice.id,
        action: 'CREATE_FROM_ORDER',
        newValues: { invoiceNumber, total: totals.total },
      });
      return invoice;
    }, transactionOptions);
  }

  async createFromOrder(orgId: string, orderId: string, dueDate: Date, actorId?: string) {
    const order = await db.salesOrder.findFirst({
      where: { id: orderId, orgId },
      include: { lines: true },
    });
    if (!order) throw new DomainError('Order not found', 'NOT_FOUND');
    return this.create(
      orgId,
      {
        customerId: order.customerId,
        orderId,
        dueDate,
        currency: order.currency,
        taxRate: decimal(order.taxRate),
        notes: order.notes ?? undefined,
        lines: order.lines.map((line) => ({
          productId: line.productId,
          quantity: decimal(line.quantityFulfilled) > 0
            ? decimal(line.quantityFulfilled)
            : decimal(line.quantity),
          unitPrice: decimal(line.unitPrice),
          discount: decimal(line.discount),
        })),
      },
      actorId
    );
  }

  async getById(orgId: string, id: string) {
    const invoice = await db.salesInvoice.findFirst({ where: { id, orgId }, include: invoiceInclude });
    if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
    return invoice;
  }

  async getByNumber(orgId: string, invoiceNumber: string) {
    const invoice = await db.salesInvoice.findUnique({
      where: { orgId_invoiceNumber: { orgId, invoiceNumber } },
      include: invoiceInclude,
    });
    if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
    return invoice;
  }

  async list(orgId: string, options: ListOptions) {
    const where: Prisma.SalesInvoiceWhereInput = {
      orgId,
      ...(options.status ? { status: options.status } : {}),
      ...(options.customerId ? { customerId: options.customerId } : {}),
      ...(options.overdue ? { dueDate: { lt: new Date() }, status: { in: ['SENT', 'PARTIAL', 'OVERDUE'] } } : {}),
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
        orderBy: { createdAt: 'desc' },
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      db.salesInvoice.count({ where }),
    ]);
    return {
      data,
      total,
      page: options.page,
      pageSize: options.pageSize,
      totalPages: Math.ceil(total / options.pageSize),
    };
  }

  async updateStatus(orgId: string, id: string, status: InvoiceStatus, actorId: string) {
    if (status === 'SENT') return this.issue(orgId, id, actorId);
    if (status === 'CANCELLED') return this.cancel(orgId, id, actorId);
    return db.$transaction(async (tx) => {
      const invoice = await tx.salesInvoice.findFirst({ where: { id, orgId } });
      if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
      if (status === 'DRAFT') throw new DomainError('An issued invoice cannot return to draft', 'CONFLICT');
      if (invoice.status === 'DRAFT') {
        throw new DomainError('Issue the invoice before changing its payment status', 'CONFLICT');
      }
      if (status === 'OVERDUE' && invoice.dueDate >= new Date()) {
        throw new DomainError('Invoice is not overdue', 'CONFLICT');
      }
      if (status === 'PAID' && decimal(invoice.paidAmount) < decimal(invoice.total)) {
        throw new DomainError('Invoice balance has not been fully paid', 'CONFLICT');
      }
      if (status === 'PARTIAL' && (decimal(invoice.paidAmount) <= 0 || decimal(invoice.paidAmount) >= decimal(invoice.total))) {
        throw new DomainError('Invoice does not have a partial payment balance', 'CONFLICT');
      }
      if (['PAID', 'CANCELLED'].includes(invoice.status)) {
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
      const invoice = await tx.salesInvoice.findFirst({ where: { id, orgId } });
      if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
      if (invoice.status !== 'DRAFT') throw new DomainError('Only draft invoices can be issued', 'CONFLICT');
      const accounts = await getAccountsByCode(tx, orgId, ['1100', '4000', '2100']);
      await postJournal(tx, {
        orgId,
        createdBy: actorId,
        date: invoice.issueDate,
        description: `Issue invoice ${invoice.invoiceNumber}`,
        referenceType: 'SALES_INVOICE',
        referenceId: invoice.id,
        lines: [
          { accountId: accounts.get('1100')!.id, debit: decimal(invoice.total), description: 'Accounts receivable' },
          { accountId: accounts.get('4000')!.id, credit: decimal(invoice.subtotal), description: 'Sales revenue' },
          { accountId: accounts.get('2100')!.id, credit: decimal(invoice.taxAmount), description: 'Sales tax payable' },
        ],
      });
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
      const updated = await tx.salesInvoice.update({
        where: { id },
        data: { status: 'SENT', sentAt: new Date() },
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

  async recordPayment(orgId: string, id: string, amount: number, actorId: string) {
    return db.$transaction(async (tx) => {
      const invoice = await tx.salesInvoice.findFirst({ where: { id, orgId }, include: { arEntries: true } });
      if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
      if (!['SENT', 'PARTIAL', 'OVERDUE'].includes(invoice.status)) {
        throw new DomainError('Invoice is not open for payment', 'CONFLICT');
      }
      const balance = money(decimal(invoice.total) - decimal(invoice.paidAmount));
      if (amount <= 0 || amount > balance) throw new DomainError('Payment exceeds the invoice balance');
      const accounts = await getAccountsByCode(tx, orgId, ['1000', '1100']);
      const payment = await tx.finPayment.create({
        data: {
          orgId,
          type: 'CUSTOMER_PAYMENT',
          entityId: invoice.customerId,
          accountId: accounts.get('1000')!.id,
          amount,
          method: 'MANUAL',
          date: new Date(),
          createdBy: actorId,
          applications: { create: { invoiceId: invoice.id, amount } },
        },
      });
      const paidAmount = money(decimal(invoice.paidAmount) + amount);
      const paid = paidAmount >= decimal(invoice.total);
      const arUpdate = await tx.finArEntry.updateMany({
        where: { orgId, invoiceId: invoice.id },
        data: { balance: { decrement: amount } },
      });
      if (arUpdate.count !== 1) throw new DomainError('Accounts receivable entry is missing', 'CONFLICT');
      await postJournal(tx, {
        orgId,
        createdBy: actorId,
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
        data: { paidAmount, status: paid ? 'PAID' : 'PARTIAL', paidAt: paid ? new Date() : null },
        include: invoiceInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesInvoice',
        entityId: id,
        action: 'RECORD_PAYMENT',
        newValues: { paymentId: payment.id, amount, paidAmount },
      });
      return updated;
    }, transactionOptions);
  }

  async update(orgId: string, id: string, input: UpdateInvoiceInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      const invoice = await tx.salesInvoice.findFirst({ where: { id, orgId } });
      if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
      if (invoice.status !== 'DRAFT') throw new DomainError('Only draft invoices can be edited', 'CONFLICT');
      if (input.dueDate && input.dueDate < invoice.issueDate) {
        throw new DomainError('Due date cannot be before the issue date');
      }
      const data: Prisma.SalesInvoiceUpdateInput = { dueDate: input.dueDate, notes: input.notes };
      if (input.taxRate !== undefined) {
        const taxAmount = money(decimal(invoice.subtotal) * input.taxRate / 100);
        data.taxRate = input.taxRate;
        data.taxAmount = taxAmount;
        data.total = money(decimal(invoice.subtotal) + taxAmount);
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
        include: { arEntries: true },
      });
      if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
      if (decimal(invoice.paidAmount) > 0) throw new DomainError('Paid invoices cannot be cancelled', 'CONFLICT');
      if (!['DRAFT', 'SENT', 'OVERDUE'].includes(invoice.status)) {
        throw new DomainError('Invoice cannot be cancelled in its current state', 'CONFLICT');
      }
      if (invoice.status !== 'DRAFT') {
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
