import { Prisma, type PaymentType } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { assertMoneyAmount, sumDecimals, toDecimal, type Decimal, type DecimalValue } from '@/shared/money';
import { assertCustomer, assertVendor, businessDateFor, type TransactionClient, writeAudit } from '@/shared/db/erp';
import { getAccountsByCode, postJournal, reverseJournal } from '@/modules/finance/posting';
import { openBalance, settlement } from '@/modules/sales/invoices/settlement';
import { calendarDay, isoDay } from '@/shared/business-date';

interface BasePaymentInput {
  accountId?: string;
  amount: DecimalValue;
  method: string;
  reference?: string;
  date: Date;
  notes?: string;
}

interface InvoiceApplicationInput {
  invoiceId: string;
  amount: DecimalValue;
}

interface BillApplicationInput {
  billId: string;
  amount: DecimalValue;
}

interface CustomerPaymentInput extends BasePaymentInput {
  customerId: string;
  /** May be empty or less than the amount: the remainder is held on account. */
  applications?: InvoiceApplicationInput[];
}

interface VendorPaymentInput extends BasePaymentInput {
  vendorId: string;
  /** May be empty or less than the amount: the remainder is held on account. */
  applications?: BillApplicationInput[];
}

interface ListOptions {
  page: number;
  pageSize: number;
  type?: PaymentType;
  entityId?: string;
  fromDate?: Date;
  toDate?: Date;
}

const paymentInclude = {
  account: true,
  creator: { select: { id: true, name: true, email: true } },
  applications: {
    include: { invoice: { include: { customer: true } }, bill: { include: { vendor: true } } },
    orderBy: { createdAt: 'asc' as const },
  },
  refunds: { orderBy: { createdAt: 'asc' as const } },
};

export interface RefundInput {
  amount: DecimalValue;
  method: string;
  reference?: string;
  /** Defaults to the organization's current day, or the payment's date if that is later. */
  date?: Date;
  /** The cash or bank account the refund is paid from or into; defaults to the payment's. */
  accountId?: string;
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

const OPEN_INVOICE_STATUSES = ['SENT', 'PARTIAL', 'OVERDUE'];
const OPEN_BILL_STATUSES = ['RECEIVED', 'PARTIAL', 'OVERDUE'];

/**
 * Validates application amounts against the money still available to apply. The applications may
 * total less than the available amount; the remainder stays on account.
 */
function validateApplications(available: Decimal, applications: Array<{ amount: DecimalValue }>): Decimal {
  const applied = sumDecimals(
    applications.map((application) => assertMoneyAmount(application.amount, 'Application amount'))
  );
  if (applied.greaterThan(available)) {
    throw new DomainError('Payment applications cannot exceed the amount available to apply');
  }
  return applied;
}

/** Sums repeated applications to the same document. */
function aggregate<K extends string>(
  items: Array<Record<K, string> & { amount: DecimalValue }>,
  key: K
): Map<string, Decimal> {
  const result = new Map<string, Decimal>();
  for (const item of items) result.set(item[key], sumDecimals([result.get(item[key]), item.amount]));
  return result;
}

/** What is still applied to each document, without what a credit note released (a negative application). */
function netApplications(applications: Array<{ invoiceId: string | null; billId: string | null; amount: Decimal }>) {
  const net = new Map<string, (typeof applications)[number]>();
  for (const { invoiceId, billId, amount } of applications) {
    const key = `${invoiceId ?? billId}`;
    net.set(key, { invoiceId, billId, amount: amount.plus(net.get(key)?.amount ?? 0) });
  }
  return [...net.values()].filter(({ amount }) => !amount.isZero());
}

/** An opening invoice or bill is what was still open on the cut-over date: what was paid before is off it. */
function assertNotPaidBefore(document: { openingDate: Date | null }, number: string, appliedOn: Date) {
  if (!document.openingDate || appliedOn >= document.openingDate) return;
  const day = isoDay(document.openingDate);
  throw new DomainError(
    `${number} was brought over with what was still open on ${day}, so earlier payments are already taken off it. ` +
      `Date this payment ${day} or later.`
  );
}

/** Adds the applied and the unapplied (on-account) amount of a payment to its record. */
export function withAllocation<T extends {
  amount: Decimal;
  reversedAt: Date | null;
  applications: Array<{ amount: Decimal }>;
  refunds?: Array<{ amount: Decimal }>;
}>(payment: T) {
  const appliedAmount = sumDecimals(payment.applications.map((application) => application.amount));
  const refundedAmount = sumDecimals((payment.refunds ?? []).map((refund) => refund.amount));
  const unappliedAmount = payment.reversedAt
    ? toDecimal(0)
    : payment.amount.minus(appliedAmount).minus(refundedAmount);
  return { ...payment, appliedAmount, refundedAmount, unappliedAmount };
}

/** Customer or vendor names for a page of payments (payments reference them by entityId). */
/** Names a journal after the customer or vendor, and the reference people know the payment by. */
function paymentDescription(what: string, partner: string | undefined, reference?: string | null) {
  return [what, partner, reference && `(${reference})`].filter(Boolean).join(' ');
}

async function partnerNames(client: TransactionClient, orgId: string, payments: Array<{ type: PaymentType; entityId: string }>) {
  const ids = (type: PaymentType) => [
    ...new Set(payments.filter((payment) => payment.type === type).map((payment) => payment.entityId)),
  ];
  const customerIds = ids('CUSTOMER_PAYMENT');
  const vendorIds = ids('VENDOR_PAYMENT');
  const [customers, vendors] = await Promise.all([
    customerIds.length
      ? client.salesCustomer.findMany({ where: { orgId, id: { in: customerIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
    vendorIds.length
      ? client.purVendor.findMany({ where: { orgId, id: { in: vendorIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
  ]);
  return new Map([...customers, ...vendors].map((partner) => [partner.id, partner.name]));
}

export class PaymentService {
  async list(orgId: string, options: ListOptions) {
    const where: Prisma.FinPaymentWhereInput = {
      orgId,
      ...(options.type ? { type: options.type } : {}),
      ...(options.entityId ? { entityId: options.entityId } : {}),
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
    const names = await partnerNames(db, orgId, data);
    return {
      data: data.map((payment) => ({
        ...withAllocation(payment),
        partnerName: names.get(payment.entityId) ?? null,
      })),
      total,
      page: options.page,
      pageSize: options.pageSize,
      totalPages: Math.ceil(total / options.pageSize),
    };
  }

  async getById(orgId: string, id: string) {
    const payment = await db.finPayment.findFirst({ where: { id, orgId }, include: paymentInclude });
    if (!payment) throw new DomainError('Payment not found', 'NOT_FOUND');
    const names = await partnerNames(db, orgId, [payment]);
    return { ...withAllocation(payment), partnerName: names.get(payment.entityId) ?? null };
  }

  async createCustomer(orgId: string, input: CustomerPaymentInput, actorId: string) {
    const amount = assertMoneyAmount(input.amount, 'Payment amount');
    const applications = input.applications ?? [];
    const applied = validateApplications(amount, applications);
    return db.$transaction(async (tx) => {
      const customer = await assertCustomer(tx, orgId, input.customerId);
      const accountId = await this.resolveCashAccount(tx, orgId, input.accountId);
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
        },
      });
      const applicationMap = aggregate(applications, 'invoiceId');
      await this.applyToInvoices(tx, orgId, input.customerId, payment.id, applicationMap, payment.date);
      const accounts = await getAccountsByCode(tx, orgId, ['1100']);
      // The full amount leaves receivables; an unapplied remainder is a credit on the customer's account.
      await postJournal(tx, {
        orgId,
        createdBy: actorId,
        date: input.date,
        description: paymentDescription('Payment from', customer.name, input.reference),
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
        newValues: {
          amount: amount.toNumber(),
          applied: applied.toNumber(),
          unapplied: amount.minus(applied).toNumber(),
          applicationCount: applicationMap.size,
        },
      });
      return withAllocation(await tx.finPayment.findUniqueOrThrow({ where: { id: payment.id }, include: paymentInclude }));
    }, transactionOptions);
  }

  async createVendor(orgId: string, input: VendorPaymentInput, actorId: string) {
    const amount = assertMoneyAmount(input.amount, 'Payment amount');
    const applications = input.applications ?? [];
    const applied = validateApplications(amount, applications);
    return db.$transaction(async (tx) => {
      const vendor = await assertVendor(tx, orgId, input.vendorId);
      const accountId = await this.resolveCashAccount(tx, orgId, input.accountId);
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
        },
      });
      const applicationMap = aggregate(applications, 'billId');
      await this.applyToBills(tx, orgId, input.vendorId, payment.id, applicationMap, payment.date);
      const accounts = await getAccountsByCode(tx, orgId, ['2000']);
      // The full amount reduces payables; an unapplied remainder is a prepayment to the vendor.
      await postJournal(tx, {
        orgId,
        createdBy: actorId,
        date: input.date,
        description: paymentDescription('Payment to', vendor.name, input.reference),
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
        newValues: {
          amount: amount.toNumber(),
          applied: applied.toNumber(),
          unapplied: amount.minus(applied).toNumber(),
          applicationCount: applicationMap.size,
        },
      });
      return withAllocation(await tx.finPayment.findUniqueOrThrow({ where: { id: payment.id }, include: paymentInclude }));
    }, transactionOptions);
  }

  /**
   * Applies the unapplied (on-account) part of an existing payment to open documents of the same
   * customer or vendor. The cash journal already moved the full amount through AR or AP, so only
   * the documents and their sub-ledger balances change.
   */
  async apply(
    orgId: string,
    paymentId: string,
    applications: Array<{ invoiceId?: string; billId?: string; amount: DecimalValue }>,
    actorId: string
  ) {
    if (applications.length === 0) throw new DomainError('Choose at least one document to apply the payment to');
    return db.$transaction(async (tx) => {
      const payment = await tx.finPayment.findFirst({ where: { id: paymentId, orgId }, include: paymentInclude });
      if (!payment) throw new DomainError('Payment not found', 'NOT_FOUND');
      if (payment.reversedAt) throw new DomainError('A reversed payment cannot be applied', 'CONFLICT');
      const { unappliedAmount } = withAllocation(payment);
      const applied = validateApplications(unappliedAmount, applications);
      // Applied today (never before the payment's own date): earlier periods stay as reported.
      const today = await businessDateFor(tx, orgId);
      const appliedOn = today > payment.date ? today : payment.date;
      if (payment.type === 'CUSTOMER_PAYMENT') {
        if (applications.some((application) => !application.invoiceId || application.billId)) {
          throw new DomainError('A customer payment can only be applied to invoices');
        }
        await this.applyToInvoices(
          tx,
          orgId,
          payment.entityId,
          payment.id,
          aggregate(applications as InvoiceApplicationInput[], 'invoiceId'),
          appliedOn
        );
      } else {
        if (applications.some((application) => !application.billId || application.invoiceId)) {
          throw new DomainError('A vendor payment can only be applied to bills');
        }
        await this.applyToBills(
          tx,
          orgId,
          payment.entityId,
          payment.id,
          aggregate(applications as BillApplicationInput[], 'billId'),
          appliedOn
        );
      }
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinPayment',
        entityId: payment.id,
        action: 'APPLY',
        newValues: {
          applied: applied.toNumber(),
          unappliedBefore: unappliedAmount.toNumber(),
          unappliedAfter: unappliedAmount.minus(applied).toNumber(),
        },
      });
      return withAllocation(await tx.finPayment.findUniqueOrThrow({ where: { id: payment.id }, include: paymentInclude }));
    }, transactionOptions);
  }

  /**
   * Refunds part or all of a payment's unapplied (on-account) amount: money paid back to a customer
   * who paid too much (Dr receivables 1100, Cr cash) or returned by a prepaid vendor (Dr cash,
   * Cr payables 2000). Manual journals cannot post to 1100 or 2000, so this settles those balances.
   */
  async refund(orgId: string, paymentId: string, input: RefundInput, actorId: string) {
    const amount = assertMoneyAmount(input.amount, 'Refund amount');
    return db.$transaction(async (tx) => {
      const payment = await tx.finPayment.findFirst({ where: { id: paymentId, orgId }, include: paymentInclude });
      if (!payment) throw new DomainError('Payment not found', 'NOT_FOUND');
      if (payment.reversedAt) throw new DomainError('A reversed payment cannot be refunded', 'CONFLICT');
      const { unappliedAmount } = withAllocation(payment);
      if (amount.greaterThan(unappliedAmount)) {
        throw new DomainError(`The refund exceeds the unapplied amount of ${unappliedAmount.toFixed(2)}`);
      }
      // A refund pays back money the payment brought in, so it is never dated before the payment
      // (a post-dated cheque is refunded on its date at the earliest).
      let date: Date;
      if (input.date) {
        date = calendarDay(input.date);
        if (date < payment.date) {
          throw new DomainError(
            `A refund cannot be dated before its payment (${payment.date.toISOString().slice(0, 10)})`
          );
        }
      } else {
        const today = await businessDateFor(tx, orgId);
        date = today > payment.date ? today : payment.date;
      }
      // The refund is new cash movement: it may go through another active cash or bank account,
      // which it must when the payment's account has been deactivated (a closed bank account).
      if (!input.accountId && payment.account && !payment.account.isActive) {
        throw new DomainError(
          `The payment's account ${payment.account.code} ${payment.account.name} is inactive; choose an active cash or bank account for the refund`,
          'CONFLICT'
        );
      }
      const cashAccountId = input.accountId
        ? await this.resolveCashAccount(tx, orgId, input.accountId)
        : payment.accountId ?? (await this.resolveCashAccount(tx, orgId));
      const refund = await tx.finPaymentRefund.create({
        data: {
          orgId,
          paymentId: payment.id,
          amount,
          date,
          method: input.method,
          reference: input.reference,
          createdBy: actorId,
        },
      });
      const customer = payment.type === 'CUSTOMER_PAYMENT';
      const controlCode = customer ? '1100' : '2000';
      const controlAccountId = (await getAccountsByCode(tx, orgId, [controlCode])).get(controlCode)!.id;
      const partner = (await partnerNames(tx, orgId, [payment])).get(payment.entityId);
      await postJournal(tx, {
        orgId,
        createdBy: actorId,
        date,
        description: paymentDescription(customer ? 'Refund to' : 'Refund from', partner, input.reference ?? payment.reference),
        referenceType: 'FIN_PAYMENT_REFUND',
        referenceId: refund.id,
        lines: customer
          ? [
              { accountId: controlAccountId, debit: amount, description: 'Customer credit refunded' },
              { accountId: cashAccountId, credit: amount, description: 'Refund paid' },
            ]
          : [
              { accountId: cashAccountId, debit: amount, description: 'Prepayment returned' },
              { accountId: controlAccountId, credit: amount, description: 'Vendor prepayment refunded' },
            ],
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinPayment',
        entityId: payment.id,
        action: 'REFUND',
        newValues: {
          refundId: refund.id,
          amount: amount.toNumber(),
          unappliedBefore: unappliedAmount.toNumber(),
          unappliedAfter: unappliedAmount.minus(amount).toNumber(),
        },
      });
      return withAllocation(await tx.finPayment.findUniqueOrThrow({ where: { id: payment.id }, include: paymentInclude }));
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
      if ((await tx.finPaymentRefund.count({ where: { paymentId: payment.id } })) > 0) {
        throw new DomainError('A payment with refunds cannot be reversed', 'CONFLICT');
      }
      for (const application of netApplications(payment.applications)) {
        const amount = application.amount;
        if (application.invoiceId) {
          const invoice = await tx.salesInvoice.findUniqueOrThrow({ where: { id: application.invoiceId } });
          await tx.salesInvoice.update({
            where: { id: invoice.id },
            data: settlement(invoice, { paidAmount: invoice.paidAmount.minus(amount) }),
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
      return withAllocation(updated);
    }, transactionOptions);
  }

  private async applyToInvoices(
    tx: TransactionClient,
    orgId: string,
    customerId: string,
    paymentId: string,
    applicationMap: Map<string, Decimal>,
    appliedOn: Date
  ) {
    if (applicationMap.size === 0) return;
    const invoices = await tx.salesInvoice.findMany({
      where: { id: { in: [...applicationMap.keys()] }, orgId, customerId },
      include: { arEntries: true },
    });
    if (invoices.length !== applicationMap.size) throw new DomainError('One or more invoices were not found', 'NOT_FOUND');
    for (const invoice of invoices) {
      const applied = applicationMap.get(invoice.id)!;
      const balance = openBalance(invoice);
      if (applied.greaterThan(balance)) throw new DomainError(`Application exceeds balance for ${invoice.invoiceNumber}`);
      if (!OPEN_INVOICE_STATUSES.includes(invoice.status)) {
        throw new DomainError(`Invoice ${invoice.invoiceNumber} is not open`, 'CONFLICT');
      }
      assertNotPaidBefore(invoice, invoice.invoiceNumber, appliedOn);
    }
    await tx.finPaymentApplication.createMany({
      data: [...applicationMap.entries()].map(([invoiceId, amount]) => ({ paymentId, invoiceId, amount, appliedOn })),
    });
    for (const invoice of invoices) {
      const applied = applicationMap.get(invoice.id)!;
      await tx.salesInvoice.update({
        where: { id: invoice.id },
        data: settlement(invoice, { paidAmount: invoice.paidAmount.plus(applied) }),
      });
      const updatedAr = await tx.finArEntry.updateMany({
        where: { orgId, invoiceId: invoice.id, balance: { gte: applied } },
        data: { balance: { decrement: applied } },
      });
      if (updatedAr.count !== 1) {
        throw new DomainError(`Receivable balance changed for ${invoice.invoiceNumber}; retry the payment`, 'CONFLICT');
      }
    }
  }

  private async applyToBills(
    tx: TransactionClient,
    orgId: string,
    vendorId: string,
    paymentId: string,
    applicationMap: Map<string, Decimal>,
    appliedOn: Date
  ) {
    if (applicationMap.size === 0) return;
    const bills = await tx.purBill.findMany({
      where: { id: { in: [...applicationMap.keys()] }, orgId, vendorId },
      include: { apEntries: true },
    });
    if (bills.length !== applicationMap.size) throw new DomainError('One or more bills were not found', 'NOT_FOUND');
    for (const bill of bills) {
      const applied = applicationMap.get(bill.id)!;
      const balance = bill.total.minus(bill.paidAmount);
      if (applied.greaterThan(balance)) throw new DomainError(`Application exceeds balance for ${bill.billNumber}`);
      if (!OPEN_BILL_STATUSES.includes(bill.status)) {
        throw new DomainError(`Bill ${bill.billNumber} is not open`, 'CONFLICT');
      }
      assertNotPaidBefore(bill, bill.billNumber, appliedOn);
    }
    await tx.finPaymentApplication.createMany({
      data: [...applicationMap.entries()].map(([billId, amount]) => ({ paymentId, billId, amount, appliedOn })),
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
