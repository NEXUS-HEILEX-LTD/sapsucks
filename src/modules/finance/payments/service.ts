import { Prisma, type PaymentType } from '@prisma/client';
import { db } from '@/shared/db/client';
import { decimal, DomainError, money } from '@/shared/domain';
import { assertCustomer, assertVendor, type TransactionClient, writeAudit } from '@/shared/db/erp';
import { getAccountsByCode, postJournal, reverseJournal } from '@/modules/finance/posting';

interface BasePaymentInput {
  accountId?: string;
  amount: number;
  method: string;
  reference?: string;
  date: Date;
  notes?: string;
}

interface CustomerPaymentInput extends BasePaymentInput {
  customerId: string;
  applications: Array<{ invoiceId: string; amount: number }>;
}

interface VendorPaymentInput extends BasePaymentInput {
  vendorId: string;
  applications: Array<{ billId: string; amount: number }>;
}

interface ListOptions {
  page: number;
  pageSize: number;
  type?: PaymentType;
  fromDate?: Date;
  toDate?: Date;
}

const paymentInclude = {
  account: true,
  creator: { select: { id: true, name: true, email: true } },
  applications: { include: { invoice: { include: { customer: true } }, bill: { include: { vendor: true } } } },
};

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

function validateApplications(amount: number, applications: Array<{ amount: number }>) {
  if (!Number.isFinite(amount) || amount <= 0) throw new DomainError('Payment amount must be positive');
  if (applications.length === 0) throw new DomainError('At least one payment application is required');
  if (applications.some((application) => application.amount <= 0)) {
    throw new DomainError('Application amounts must be positive');
  }
  const applied = money(applications.reduce((sum, application) => sum + application.amount, 0));
  if (Math.abs(applied - money(amount)) > 0.005) {
    throw new DomainError('Payment applications must equal the payment amount');
  }
}

export class PaymentService {
  async list(orgId: string, options: ListOptions) {
    const where: Prisma.FinPaymentWhereInput = {
      orgId,
      ...(options.type ? { type: options.type } : {}),
      ...(options.fromDate || options.toDate
        ? { date: { ...(options.fromDate ? { gte: options.fromDate } : {}), ...(options.toDate ? { lte: options.toDate } : {}) } }
        : {}),
    };
    const [data, total] = await Promise.all([
      db.finPayment.findMany({
        where,
        include: paymentInclude,
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      db.finPayment.count({ where }),
    ]);
    return { data, total, page: options.page, pageSize: options.pageSize, totalPages: Math.ceil(total / options.pageSize) };
  }

  async getById(orgId: string, id: string) {
    const payment = await db.finPayment.findFirst({ where: { id, orgId }, include: paymentInclude });
    if (!payment) throw new DomainError('Payment not found', 'NOT_FOUND');
    return payment;
  }

  async createCustomer(orgId: string, input: CustomerPaymentInput, actorId: string) {
    validateApplications(input.amount, input.applications);
    return db.$transaction(async (tx) => {
      await assertCustomer(tx, orgId, input.customerId);
      const accountId = await this.resolveCashAccount(tx, orgId, input.accountId);
      const applicationMap = this.aggregate(input.applications, 'invoiceId');
      const invoices = await tx.salesInvoice.findMany({
        where: { id: { in: [...applicationMap.keys()] }, orgId, customerId: input.customerId },
        include: { arEntries: true },
      });
      if (invoices.length !== applicationMap.size) throw new DomainError('One or more invoices were not found', 'NOT_FOUND');
      for (const invoice of invoices) {
        const applied = applicationMap.get(invoice.id)!;
        const balance = money(decimal(invoice.total) - decimal(invoice.paidAmount));
        if (applied > balance) throw new DomainError(`Application exceeds balance for ${invoice.invoiceNumber}`);
        if (!['SENT', 'PARTIAL', 'OVERDUE'].includes(invoice.status)) {
          throw new DomainError(`Invoice ${invoice.invoiceNumber} is not open`, 'CONFLICT');
        }
      }
      const payment = await tx.finPayment.create({
        data: {
          orgId,
          type: 'CUSTOMER_PAYMENT',
          entityId: input.customerId,
          accountId,
          amount: input.amount,
          method: input.method,
          reference: input.reference,
          date: input.date,
          notes: input.notes,
          createdBy: actorId,
          applications: {
            create: [...applicationMap.entries()].map(([invoiceId, amount]) => ({ invoiceId, amount })),
          },
        },
      });
      for (const invoice of invoices) {
        const applied = applicationMap.get(invoice.id)!;
        const paidAmount = money(decimal(invoice.paidAmount) + applied);
        const paid = paidAmount >= decimal(invoice.total);
        await tx.salesInvoice.update({
          where: { id: invoice.id },
          data: { paidAmount, status: paid ? 'PAID' : 'PARTIAL', paidAt: paid ? new Date() : null },
        });
        const updatedAr = await tx.finArEntry.updateMany({
          where: { orgId, invoiceId: invoice.id, balance: { gte: applied } },
          data: { balance: { decrement: applied } },
        });
        if (updatedAr.count !== 1) {
          throw new DomainError(`Receivable balance changed for ${invoice.invoiceNumber}; retry the payment`, 'CONFLICT');
        }
      }
      const accounts = await getAccountsByCode(tx, orgId, ['1100']);
      await postJournal(tx, {
        orgId,
        createdBy: actorId,
        date: input.date,
        description: `Customer payment ${input.reference ?? payment.id}`,
        referenceType: 'FIN_PAYMENT',
        referenceId: payment.id,
        lines: [
          { accountId, debit: input.amount, description: 'Cash received' },
          { accountId: accounts.get('1100')!.id, credit: input.amount, description: 'Accounts receivable' },
        ],
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinPayment',
        entityId: payment.id,
        action: 'CREATE_CUSTOMER_PAYMENT',
        newValues: { amount: input.amount, applicationCount: applicationMap.size },
      });
      return tx.finPayment.findUniqueOrThrow({ where: { id: payment.id }, include: paymentInclude });
    }, transactionOptions);
  }

  async createVendor(orgId: string, input: VendorPaymentInput, actorId: string) {
    validateApplications(input.amount, input.applications);
    return db.$transaction(async (tx) => {
      await assertVendor(tx, orgId, input.vendorId);
      const accountId = await this.resolveCashAccount(tx, orgId, input.accountId);
      const applicationMap = this.aggregate(input.applications, 'billId');
      const bills = await tx.purBill.findMany({
        where: { id: { in: [...applicationMap.keys()] }, orgId, vendorId: input.vendorId },
        include: { apEntries: true },
      });
      if (bills.length !== applicationMap.size) throw new DomainError('One or more bills were not found', 'NOT_FOUND');
      for (const bill of bills) {
        const applied = applicationMap.get(bill.id)!;
        const balance = money(decimal(bill.total) - decimal(bill.paidAmount));
        if (applied > balance) throw new DomainError(`Application exceeds balance for ${bill.billNumber}`);
        if (!['RECEIVED', 'PARTIAL', 'OVERDUE'].includes(bill.status)) {
          throw new DomainError(`Bill ${bill.billNumber} is not open`, 'CONFLICT');
        }
      }
      const payment = await tx.finPayment.create({
        data: {
          orgId,
          type: 'VENDOR_PAYMENT',
          entityId: input.vendorId,
          accountId,
          amount: input.amount,
          method: input.method,
          reference: input.reference,
          date: input.date,
          notes: input.notes,
          createdBy: actorId,
          applications: {
            create: [...applicationMap.entries()].map(([billId, amount]) => ({ billId, amount })),
          },
        },
      });
      for (const bill of bills) {
        const applied = applicationMap.get(bill.id)!;
        const paidAmount = money(decimal(bill.paidAmount) + applied);
        const paid = paidAmount >= decimal(bill.total);
        await tx.purBill.update({
          where: { id: bill.id },
          data: { paidAmount, status: paid ? 'PAID' : 'PARTIAL', paidAt: paid ? new Date() : null },
        });
        const updatedAp = await tx.finApEntry.updateMany({
          where: { orgId, billId: bill.id, balance: { gte: applied } },
          data: { balance: { decrement: applied } },
        });
        if (updatedAp.count !== 1) {
          throw new DomainError(`Payable balance changed for ${bill.billNumber}; retry the payment`, 'CONFLICT');
        }
      }
      const accounts = await getAccountsByCode(tx, orgId, ['2000']);
      await postJournal(tx, {
        orgId,
        createdBy: actorId,
        date: input.date,
        description: `Vendor payment ${input.reference ?? payment.id}`,
        referenceType: 'FIN_PAYMENT',
        referenceId: payment.id,
        lines: [
          { accountId: accounts.get('2000')!.id, debit: input.amount, description: 'Accounts payable' },
          { accountId, credit: input.amount, description: 'Cash paid' },
        ],
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinPayment',
        entityId: payment.id,
        action: 'CREATE_VENDOR_PAYMENT',
        newValues: { amount: input.amount, applicationCount: applicationMap.size },
      });
      return tx.finPayment.findUniqueOrThrow({ where: { id: payment.id }, include: paymentInclude });
    }, transactionOptions);
  }

  async reverse(orgId: string, id: string, reason: string, actorId: string) {
    return db.$transaction(async (tx) => {
      const payment = await tx.finPayment.findFirst({
        where: { id, orgId },
        include: { applications: true },
      });
      if (!payment) throw new DomainError('Payment not found', 'NOT_FOUND');
      if (payment.reversedAt) throw new DomainError('Payment is already reversed', 'CONFLICT');
      for (const application of payment.applications) {
        const amount = decimal(application.amount);
        if (application.invoiceId) {
          const invoice = await tx.salesInvoice.findUniqueOrThrow({ where: { id: application.invoiceId } });
          const paidAmount = money(decimal(invoice.paidAmount) - amount);
          await tx.salesInvoice.update({
            where: { id: invoice.id },
            data: { paidAmount, paidAt: null, status: paidAmount > 0 ? 'PARTIAL' : 'SENT' },
          });
          await tx.finArEntry.update({ where: { invoiceId: invoice.id }, data: { balance: { increment: amount } } });
        }
        if (application.billId) {
          const bill = await tx.purBill.findUniqueOrThrow({ where: { id: application.billId } });
          const paidAmount = money(decimal(bill.paidAmount) - amount);
          await tx.purBill.update({
            where: { id: bill.id },
            data: { paidAmount, paidAt: null, status: paidAmount > 0 ? 'PARTIAL' : 'RECEIVED' },
          });
          await tx.finApEntry.update({ where: { billId: bill.id }, data: { balance: { increment: amount } } });
        }
      }
      const journal = await tx.finJournal.findFirst({
        where: { orgId, referenceType: 'FIN_PAYMENT', referenceId: payment.id, status: 'POSTED' },
      });
      if (journal) await reverseJournal(tx, orgId, journal.id, actorId, reason);
      const updated = await tx.finPayment.update({
        where: { id },
        data: { reversedAt: new Date(), reversalReason: reason },
        include: paymentInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinPayment',
        entityId: id,
        action: 'REVERSE',
        newValues: { reason },
      });
      return updated;
    }, transactionOptions);
  }

  private aggregate<T extends Record<K, string> & { amount: number }, K extends keyof T>(items: T[], key: K) {
    const result = new Map<string, number>();
    for (const item of items) result.set(item[key], money((result.get(item[key]) ?? 0) + item.amount));
    return result;
  }

  private async resolveCashAccount(tx: TransactionClient, orgId: string, accountId?: string) {
    if (accountId) {
      const account = await tx.finAccount.findFirst({
        where: {
          id: accountId,
          orgId,
          isActive: true,
          type: 'ASSET',
          code: { startsWith: '10' },
        },
        select: { id: true },
      });
      if (!account) {
        throw new DomainError('Payment account must be an active cash or bank account', 'CONFLICT');
      }
      return accountId;
    }
    const accounts = await getAccountsByCode(tx, orgId, ['1000']);
    return accounts.get('1000')!.id;
  }
}
