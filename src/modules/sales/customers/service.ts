import { Prisma, type InvoiceStatus, type QuoteStatus } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { sumDecimals } from '@/shared/money';
import { refreshAutomaticStatuses } from '@/shared/db/automatic-statuses';
import { writeAudit, writeAudits, type TransactionClient } from '@/shared/db/erp';

export interface Address {
  street?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}

export interface CreateCustomerInput {
  name: string;
  email?: string;
  phone?: string;
  billingAddress?: Address;
  shippingAddress?: Address;
  taxId?: string;
  notes?: string;
  priceListId?: string | null;
}

/** An optional field sent as null is cleared; one left out stays unchanged. */
export interface UpdateCustomerInput {
  name?: string;
  email?: string | null;
  phone?: string | null;
  billingAddress?: Address | null;
  shippingAddress?: Address | null;
  taxId?: string | null;
  notes?: string | null;
  priceListId?: string | null;
  isActive?: boolean;
}

const priceListSummary = { select: { id: true, name: true } } as const;

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

/** Quote and invoice states that are still open business with the customer. */
const OPEN_QUOTE_STATUSES: QuoteStatus[] = ['DRAFT', 'SENT', 'ACCEPTED'];
const OPEN_INVOICE_STATUSES: InvoiceStatus[] = ['DRAFT', 'SENT', 'PARTIAL', 'OVERDUE'];

async function assertPriceList(tx: TransactionClient, orgId: string, priceListId?: string | null) {
  if (!priceListId) return;
  const list = await tx.salesPriceList.findFirst({ where: { id: priceListId, orgId }, select: { id: true } });
  if (!list) throw new DomainError('Price list not found', 'NOT_FOUND');
}

function newCustomer(orgId: string, input: CreateCustomerInput) {
  return {
    orgId,
    priceListId: input.priceListId ?? undefined,
    name: input.name.trim(),
    email: input.email?.trim().toLowerCase(),
    phone: input.phone?.trim(),
    billingAddress: input.billingAddress as Prisma.InputJsonValue | undefined,
    shippingAddress: input.shippingAddress as Prisma.InputJsonValue | undefined,
    taxId: input.taxId?.trim(),
    notes: input.notes?.trim(),
  };
}

/** A Json column update: null stores SQL NULL (Prisma refuses a plain null for Json fields). */
function addressUpdate(address: Address | null | undefined) {
  return address === null ? Prisma.DbNull : (address as Prisma.InputJsonValue | undefined);
}

/**
 * An inactive or deleted customer fails assertCustomer, which blocks converting its quotes,
 * invoicing its shipped orders and recording its payments; so it must not have open quotes,
 * orders not yet cancelled or invoiced, open invoices or payments with money still on account.
 */
async function assertCustomerCanBeRetired(
  tx: TransactionClient,
  orgId: string,
  customerId: string,
  action: 'deactivating' | 'deleting'
): Promise<void> {
  const [invoices, orders, quotes, payments] = await Promise.all([
    tx.salesInvoice.count({ where: { orgId, customerId, status: { in: OPEN_INVOICE_STATUSES } } }),
    tx.salesOrder.count({
      where: {
        orgId,
        customerId,
        OR: [
          { status: { in: ['DRAFT', 'CONFIRMED', 'PROCESSING'] } },
          { status: { in: ['SHIPPED', 'DELIVERED'] }, invoices: { none: { status: { not: 'CANCELLED' } } } },
        ],
      },
    }),
    tx.salesQuote.count({ where: { orgId, customerId, status: { in: OPEN_QUOTE_STATUSES } } }),
    tx.finPayment.findMany({
      where: { orgId, type: 'CUSTOMER_PAYMENT', entityId: customerId, reversedAt: null },
      select: { amount: true, applications: { select: { amount: true } }, refunds: { select: { amount: true } } },
    }),
  ]);
  const paymentsOnAccount = payments.filter((payment) =>
    payment.amount
      .minus(sumDecimals(payment.applications.map((application) => application.amount)))
      .minus(sumDecimals(payment.refunds.map((refund) => refund.amount)))
      .greaterThan(0)
  ).length;

  const open = [
    [invoices, 'invoice', 'invoices'],
    [orders, 'order', 'orders'],
    [quotes, 'quote', 'quotes'],
    [paymentsOnAccount, 'payment with an unapplied balance', 'payments with unapplied balances'],
  ] as const;
  const reasons = open
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  if (reasons.length > 0) {
    throw new DomainError(
      `This customer has open documents: ${reasons.join(', ')}. Close or cancel them before ${action}.`,
      'CONFLICT'
    );
  }
}

interface ListOptions {
  page: number;
  pageSize: number;
  search?: string;
  isActive?: boolean;
  ids?: string[];
}

export class CustomerService {
  async create(orgId: string, input: CreateCustomerInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      await assertPriceList(tx, orgId, input.priceListId);
      const customer = await tx.salesCustomer.create({ data: newCustomer(orgId, input) });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesCustomer',
        entityId: customer.id,
        action: 'CREATE',
        newValues: { name: customer.name, email: customer.email, priceListId: customer.priceListId },
      });
      return customer;
    });
  }

  /** Creates the customers of an import, in its transaction. */
  async createMany(tx: TransactionClient, orgId: string, inputs: CreateCustomerInput[], actorId: string) {
    const customers = await tx.salesCustomer.createManyAndReturn({
      data: inputs.map((input) => newCustomer(orgId, input)),
      select: { id: true, name: true, email: true, priceListId: true },
    });
    await writeAudits(tx, customers.map(({ id, ...newValues }) => ({
      orgId, userId: actorId, entityType: 'SalesCustomer', entityId: id, action: 'CREATE', newValues,
    })));
  }

  async getById(orgId: string, id: string) {
    const customer = await db.salesCustomer.findFirst({
      where: { id, orgId, deletedAt: null },
      include: {
        priceList: priceListSummary,
        quotes: { orderBy: { createdAt: 'desc' }, take: 10 },
        orders: { orderBy: { createdAt: 'desc' }, take: 10 },
        invoices: { orderBy: { createdAt: 'desc' }, take: 10 },
        arEntries: { orderBy: { dueDate: 'asc' } },
      },
    });
    if (!customer) throw new DomainError('Customer not found', 'NOT_FOUND');
    return customer;
  }

  async list(orgId: string, options: ListOptions) {
    const { page, pageSize, search, isActive, ids } = options;
    const where: Prisma.SalesCustomerWhereInput = {
      orgId,
      deletedAt: null,
      ...(ids && ids.length > 0 ? { id: { in: ids } } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
              { phone: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(isActive === undefined ? {} : { isActive }),
    };

    const [data, total] = await Promise.all([
      db.salesCustomer.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        include: { priceList: priceListSummary, _count: { select: { orders: true, invoices: true } } },
      }),
      db.salesCustomer.count({ where }),
    ]);
    return { data, total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  }

  async update(orgId: string, id: string, input: UpdateCustomerInput, actorId?: string) {
    // Expired quotes are no longer open business.
    if (input.isActive === false) await refreshAutomaticStatuses(orgId);
    return db.$transaction(async (tx) => {
      const existing = await tx.salesCustomer.findFirst({ where: { id, orgId, deletedAt: null } });
      if (!existing) throw new DomainError('Customer not found', 'NOT_FOUND');
      if (input.isActive === false && existing.isActive) {
        await assertCustomerCanBeRetired(tx, orgId, id, 'deactivating');
      }
      await assertPriceList(tx, orgId, input.priceListId);
      const customer = await tx.salesCustomer.update({
        where: { id },
        data: {
          ...input,
          name: input.name?.trim(),
          email: input.email === null ? null : input.email?.trim().toLowerCase(),
          phone: input.phone === null ? null : input.phone?.trim(),
          billingAddress: addressUpdate(input.billingAddress),
          shippingAddress: addressUpdate(input.shippingAddress),
        },
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesCustomer',
        entityId: id,
        action: 'UPDATE',
        oldValues: {
          name: existing.name,
          email: existing.email,
          isActive: existing.isActive,
          priceListId: existing.priceListId,
        },
        newValues: {
          name: customer.name,
          email: customer.email,
          isActive: customer.isActive,
          priceListId: customer.priceListId,
        },
      });
      return customer;
    }, transactionOptions);
  }

  async delete(orgId: string, id: string, actorId?: string) {
    await refreshAutomaticStatuses(orgId);
    return this.setDeleted(orgId, id, true, actorId);
  }

  async restore(orgId: string, id: string, actorId?: string) {
    return this.setDeleted(orgId, id, false, actorId);
  }

  private async setDeleted(orgId: string, id: string, deleted: boolean, actorId?: string) {
    return db.$transaction(async (tx) => {
      const existing = await tx.salesCustomer.findFirst({ where: { id, orgId } });
      if (!existing) throw new DomainError('Customer not found', 'NOT_FOUND');
      if (deleted) await assertCustomerCanBeRetired(tx, orgId, id, 'deleting');
      const customer = await tx.salesCustomer.update({
        where: { id },
        data: { deletedAt: deleted ? new Date() : null, isActive: !deleted },
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesCustomer',
        entityId: id,
        action: deleted ? 'DELETE' : 'RESTORE',
      });
      return customer;
    }, transactionOptions);
  }
}
