import { Prisma, type PaymentType } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { assertMoneyAmount, sumDecimals, type Decimal, type DecimalValue } from '@/shared/money';
import { assertCustomer, assertVendor, type TransactionClient, writeAudit } from '@/shared/db/erp';
import { getAccountsByCode, postJournal, reverseJournal } from '@/modules/finance/posting';

interface BasePaymentInput {
  accountId?: string;
  amount: DecimalValue;
  method: string;
  reference?: string;
  date: Date;
  notes?: string;
}

interface CustomerPaymentInput extends BasePaymentInput {
  customerId: string;
  applications: Array<{ invoiceId: string; amount: DecimalValue }>;
}

interface VendorPaymentInput extends BasePaymentInput {
  vendorId: string;
  applications: Array<{ billId: string; amount: DecimalValue }>;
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

function validateApplications(amount: DecimalValue, applications: Array<{ amount: DecimalValue }>): Decimal {
  const paymentAmount = assertMoneyAmount(amount, 'Payment amount');
  if (applications.length === 0) throw new DomainError('At least one payment application is required');
  const applied = sumDecimals(
    applications.map((application) => assertMoneyAmount(application.amount, 'Application amount'))
  );
  if (!applied.equals(paymentAmount)) {
    throw new DomainError('Payment applications must equal the payment amount');
  }
  return paymentAmount;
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
    const amount = validateApplications(input.amount, input.applications);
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
        const balance = invoice.total.minus(invoice.paidAmount);
        if (applied.greaterThan(balance)) throw new DomainError(`Application exceeds balance for ${invoice.invoiceNumber}`);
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
          amount,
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
        const paidAmount = invoice.paidAmount.plus(applied);
        const paid = paidAmount.greaterThanOrEqualTo(invoice.total);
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
          { accountId, debit: amount, description: 'Cash received' },
          { accountId: accounts.get('1100')!.id, credit: amount, description: 'Accounts receivable' },
        ],
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinPayment',
        entityId: payment.id,
        action: 'CREATE_CUSTOMER_PAYMENT',
        newValues: { amount: amount.toNumber(), applicationCount: applicationMap.size },
      });
      return tx.finPayment.findUniqueOrThrow({ where: { id: payment.id }, include: paymentInclude });
    }, transactionOptions);
  }

  async createVendor(orgId: string, input: VendorPaymentInput, actorId: string) {
    const amount = validateApplications(input.amount, input.applications);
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
        const balance = bill.total.minus(bill.paidAmount);
        if (applied.greaterThan(balance)) throw new DomainError(`Application exceeds balance for ${bill.billNumber}`);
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
          amount,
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
        const paidAmount = bill.paidAmount.plus(applied);
        const paid = paidAmount.greaterThanOrEqualTo(bill.total);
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
          { accountId: accounts.get('2000')!.id, debit: amount, description: 'Accounts payable' },
          { accountId, credit: amount, description: 'Cash paid' },
        ],
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinPayment',
        entityId: payment.id,
        action: 'CREATE_VENDOR_PAYMENT',
        newValues: { amount: amount.toNumber(), applicationCount: applicationMap.size },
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
        const amount = application.amount;
        if (application.invoiceId) {
          const invoice = await tx.salesInvoice.findUniqueOrThrow({ where: { id: application.invoiceId } });
          const paidAmount = invoice.paidAmount.minus(amount);
          await tx.salesInvoice.update({
            where: { id: invoice.id },
            data: { paidAmount, paidAt: null, status: paidAmount.greaterThan(0) ? 'PARTIAL' : 'SENT' },
          });
          await tx.finArEntry.update({ where: { invoiceId: invoice.id }, data: { balance: { increment: amount } } });
        }
        if (application.billId) {
          const bill = await tx.purBill.findUniqueOrThrow({ where: { id: application.billId } });
          const paidAmount = bill.paidAmount.minus(amount);
          await tx.purBill.update({
            where: { id: bill.id },
            data: { paidAmount, paidAt: null, status: paidAmount.greaterThan(0) ? 'PARTIAL' : 'RECEIVED' },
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

  private aggregate<T extends Record<K, string> & { amount: DecimalValue }, K extends keyof T>(items: T[], key: K) {
    const result = new Map<string, Decimal>();
    for (const item of items) {
      result.set(item[key], sumDecimals([result.get(item[key]), item.amount]));
    }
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
