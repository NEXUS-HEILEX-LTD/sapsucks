import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { decimal } from '@/modules/inventory/stock/operations';
import { calculatePurchaseTotals, DomainError } from '@/shared/domain';
import { roundUnit, sumDecimals } from '@/shared/money';
import { assertBaseCurrency, businessDateFor, writeAudit } from '@/shared/db/erp';
import { calendarDay } from '@/shared/business-date';
import { getAccountsByCode, postJournal, reverseJournal } from '@/modules/finance/posting';
import { cancelOpeningDocument } from '@/modules/finance/opening-balances/documents';
import { refreshAutomaticStatuses } from '@/shared/db/automatic-statuses';
import { accrualDocuments, valueToClear } from '../accrual';

type BillStatus =
  | 'DRAFT'
  | 'RECEIVED'
  | 'PARTIAL'
  | 'PAID'
  | 'OVERDUE'
  | 'CANCELLED';

interface BillLineInput {
  orderLineId: string;
  quantity: number;
  unitCost: number;
}

interface CreateBillInput {
  vendorId: string;
  orderId: string;
  billNumber: string;
  issueDate?: Date;
  dueDate: Date;
  currency?: string;
  taxRate?: number;
  notes?: string;
  lines: BillLineInput[];
}

interface ListBillOptions {
  page: number;
  pageSize: number;
  status?: BillStatus;
  statuses?: BillStatus[];
  vendorId?: string;
  search?: string;
  ids?: string[];
  /** 'dueDate' lists the oldest due first, for allocating payments. */
  sort?: 'newest' | 'dueDate';
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

const billInclude = {
  vendor: true,
  order: true,
  lines: { include: { product: true, orderLine: true }, orderBy: { orderLine: { lineNumber: 'asc' } } },
  apEntries: true,
  paymentApplications: { include: { payment: true } },
} as const;

/** A debit of the amount, or a credit when it is negative. */
function debitOrCredit(amount: Prisma.Decimal) {
  return amount.isNegative() ? { credit: amount.negated() } : { debit: amount };
}

export class BillService {
  async create(orgId: string, input: CreateBillInput, actorId: string) {
    if (!input.billNumber.trim()) throw new DomainError('Bill number is required');
    if (input.lines.length === 0) throw new DomainError('At least one bill line is required');
    const orderLineIds = input.lines.map((line) => line.orderLineId);
    if (new Set(orderLineIds).size !== orderLineIds.length) {
      throw new DomainError('Each purchase order line may appear only once per bill');
    }
    if (
      input.lines.some(
        (line) =>
          !Number.isFinite(line.quantity) ||
          line.quantity <= 0 ||
          !Number.isFinite(line.unitCost) ||
          line.unitCost < 0
      )
    ) {
      throw new DomainError('Line quantity and unit cost are invalid');
    }
    if (
      input.taxRate !== undefined &&
      (!Number.isFinite(input.taxRate) || input.taxRate < 0 || input.taxRate > 100)
    ) {
      throw new DomainError('Tax rate must be between 0 and 100');
    }

    const dueDate = calendarDay(input.dueDate);
    if (input.issueDate && dueDate < calendarDay(input.issueDate)) {
      throw new DomainError('Due date cannot be before issue date');
    }

    const billNumber = input.billNumber.trim();
    return db.$transaction(async (tx) => {
      // Bill dates are calendar days; the default issue date is today in the organization's zone.
      const issueDate = input.issueDate ? calendarDay(input.issueDate) : await businessDateFor(tx, orgId);
      if (dueDate < issueDate) {
        throw new DomainError('Due date cannot be before issue date');
      }
      const [vendor, order, duplicate] = await Promise.all([
        tx.purVendor.findFirst({
          where: {
            id: input.vendorId,
            orgId,
            isActive: true,
            deletedAt: null,
          },
          select: { id: true },
        }),
        tx.purOrder.findUnique({
          where: { id: input.orderId, orgId },
          include: {
            lines: {
              select: {
                id: true,
                productId: true,
                quantityReceived: true,
                quantityBilled: true,
                unitCost: true,
                accrualRounding: true,
                ...accrualDocuments,
              },
            },
          },
        }),
        // The bill number is the vendor's own invoice number, unique per vendor. A cancelled bill
        // gives its number back: entering the bill again is how a mistake is corrected.
        tx.purBill.findFirst({
          where: { orgId, vendorId: input.vendorId, billNumber, status: { not: 'CANCELLED' } },
          select: { id: true },
        }),
      ]);

      if (!vendor) throw new DomainError('Vendor not found or inactive', 'NOT_FOUND');
      if (!order) throw new DomainError('Purchase order not found', 'NOT_FOUND');
      if (order.vendorId !== input.vendorId) {
        throw new DomainError('Bill vendor must match the purchase order vendor');
      }
      if (duplicate) {
        throw new DomainError(`This vendor already has a bill numbered ${billNumber}`, 'CONFLICT');
      }
      if (!['PARTIAL', 'RECEIVED', 'CANCELLED'].includes(order.status)) {
        throw new DomainError(
          `Purchase order in ${order.status} status has no billable receipts`,
          'CONFLICT'
        );
      }

      const currency = await assertBaseCurrency(
        tx,
        orgId,
        input.currency ?? order.currency
      );
      if (order.currency.trim().toUpperCase() !== currency) {
        throw new DomainError(
          'Purchase order currency does not match the organization base currency',
          'CONFLICT'
        );
      }

      const orderLineById = new Map(order.lines.map((line) => [line.id, line]));
      const matchedLines = input.lines.map((requested) => {
        const orderLine = orderLineById.get(requested.orderLineId);
        if (!orderLine) {
          throw new DomainError(
            `Purchase order line ${requested.orderLineId} not found`,
            'NOT_FOUND'
          );
        }
        const quantity = roundUnit(requested.quantity);
        if (!roundUnit(requested.unitCost).equals(orderLine.unitCost)) {
          throw new DomainError(
            `Bill unit cost must match purchase order line ${orderLine.id}`,
            'CONFLICT'
          );
        }
        const unbilledReceived = orderLine.quantityReceived.minus(
          orderLine.quantityBilled
        );
        if (quantity.greaterThan(unbilledReceived)) {
          throw new DomainError(
            `Bill exceeds received-unbilled quantity for line ${orderLine.id}`,
            'CONFLICT'
          );
        }
        return { orderLine, quantity, clearedValue: valueToClear(orderLine, quantity) };
      });
      // Without an explicit rate, the bill is taxed like its purchase order.
      const totals = calculatePurchaseTotals(
        matchedLines.map(({ orderLine, quantity }) => ({
          quantity,
          unitCost: orderLine.unitCost,
        })),
        input.taxRate ?? order.taxRate
      );
      const { subtotal, taxAmount, total } = totals;
      // Nothing is owed on a bill that totals zero (free samples), and no payment could be applied
      // to it: it is paid as recorded (RECEIVED would turn OVERDUE and keep its vendor open).
      const nothingToPay = total.isZero();

      const bill = await tx.purBill.create({
        data: {
          orgId,
          vendorId: input.vendorId,
          orderId: order.id,
          billNumber,
          status: nothingToPay ? 'PAID' : 'RECEIVED',
          paidAt: nothingToPay ? new Date() : undefined,
          subtotal,
          taxAmount,
          taxRate: totals.taxRate,
          total,
          currency,
          issueDate,
          dueDate,
          notes: input.notes,
          lines: {
            create: matchedLines.map(({ orderLine, quantity, clearedValue }, index) => ({
              orderLineId: orderLine.id,
              productId: orderLine.productId,
              quantity,
              unitCost: orderLine.unitCost,
              total: totals.lineTotals[index],
              clearedValue,
            })),
          },
        },
      });

      for (const { orderLine, quantity } of matchedLines) {
        await tx.purOrderLine.update({
          where: { id: orderLine.id, orderId: order.id },
          data: { quantityBilled: orderLine.quantityBilled.plus(quantity) },
        });
      }

      await tx.finApEntry.create({
        data: {
          orgId,
          vendorId: input.vendorId,
          billId: bill.id,
          amount: total,
          balance: total,
          dueDate,
        },
      });

      // Header amounts are already in cents, so the journal and the payable carry the same total.
      // The cents between the vendor's amounts and what leaves goods received not invoiced (2200)
      // go to inventory adjustments (5100).
      const grniCleared = sumDecimals(matchedLines.map(({ clearedValue }) => clearedValue));
      const roundingDifference = subtotal.minus(grniCleared);
      const journalTax = taxAmount;
      const journalTotal = total;
      // A bill that totals 0.00 can still clear a cent of 2200 against 5100.
      if ([grniCleared, roundingDifference, journalTax, journalTotal].some((amount) => !amount.isZero())) {
        const accounts = await getAccountsByCode(tx, orgId, ['2200', '1300', '2000', '5100']);
        await postJournal(tx, {
          orgId,
          createdBy: actorId,
          date: issueDate,
          description: `Record vendor bill ${bill.billNumber}`,
          referenceType: 'PURCHASE_BILL',
          referenceId: bill.id,
          lines: [
            {
              accountId: accounts.get('2200')!.id,
              ...debitOrCredit(grniCleared),
              description: 'Clear goods received not invoiced',
            },
            ...(roundingDifference.isZero()
              ? []
              : [{
                  accountId: accounts.get('5100')!.id,
                  ...debitOrCredit(roundingDifference),
                  description: 'Purchase rounding difference',
                }]),
            {
              accountId: accounts.get('1300')!.id,
              debit: journalTax,
              description: 'Recoverable purchase tax',
            },
            {
              accountId: accounts.get('2000')!.id,
              credit: journalTotal,
              description: 'Accounts payable',
            },
          ],
        });
      }
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'PurBill',
        entityId: bill.id,
        action: 'CREATE',
        newValues: { billNumber: bill.billNumber, total: total.toNumber() },
      });

      return tx.purBill.findUniqueOrThrow({
        where: { id: bill.id, orgId },
        include: billInclude,
      });
    }, transactionOptions);
  }

  async getById(orgId: string, id: string) {
    await refreshAutomaticStatuses(orgId);
    const bill = await db.purBill.findUnique({
      where: { id, orgId },
      include: billInclude,
    });
    if (!bill) throw new DomainError('Bill not found', 'NOT_FOUND');
    return bill;
  }

  /** Bill numbers are the vendors' own, so they identify a bill only together with its vendor. */
  async getByNumber(orgId: string, vendorId: string, billNumber: string) {
    await refreshAutomaticStatuses(orgId);
    const bills = await db.purBill.findMany({
      where: { orgId, vendorId, billNumber },
      include: billInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    // Cancelled bills may have had the same number before.
    const bill = bills.find((candidate) => candidate.status !== 'CANCELLED') ?? bills[0];
    if (!bill) throw new DomainError('Bill not found', 'NOT_FOUND');
    return bill;
  }

  async list(orgId: string, options: ListBillOptions) {
    await refreshAutomaticStatuses(orgId);
    const { page, pageSize, status, statuses, vendorId, search, ids, sort } = options;
    const where: Prisma.PurBillWhereInput = {
      orgId,
      ...(ids && ids.length > 0 ? { id: { in: ids } } : {}),
      ...(status
        ? { status }
        : statuses && statuses.length > 0
          ? { status: { in: statuses } }
          : {}),
      ...(vendorId ? { vendorId } : {}),
      ...(search
        ? {
            OR: [
              { billNumber: { contains: search, mode: 'insensitive' } },
              { vendor: { name: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [data, total] = await Promise.all([
      db.purBill.findMany({
        where,
        include: {
          vendor: true,
          order: true,
          _count: { select: { lines: true, paymentApplications: true } },
        },
        // Different vendors' bills can share a number: the id breaks the remaining ties.
        orderBy: sort === 'dueDate'
          ? [{ dueDate: 'asc' }, { billNumber: 'asc' }, { id: 'asc' }]
          : [{ issueDate: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.purBill.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async updateStatus(orgId: string, id: string, status: BillStatus, actorId: string) {
    return db.$transaction(async (tx) => {
      const bill = await tx.purBill.findUnique({
        where: { id, orgId },
        include: {
          apEntries: true,
          lines: { select: { orderLineId: true, quantity: true } },
        },
      });
      if (!bill) throw new DomainError('Bill not found', 'NOT_FOUND');
      if (bill.status === status) {
        return tx.purBill.findUniqueOrThrow({
          where: { id: bill.id, orgId },
          include: billInclude,
        });
      }
      // A bill that totals zero is PAID as recorded, without any payment (see create).
      const cancelsUnpaidZeroTotal = status === 'CANCELLED' && bill.status === 'PAID' && decimal(bill.total).isZero();
      if (['PAID', 'CANCELLED'].includes(bill.status) && !cancelsUnpaidZeroTotal) {
        throw new DomainError(`Bill in ${bill.status} status cannot be changed`, 'CONFLICT');
      }
      if (status === 'PARTIAL' || status === 'PAID') {
        throw new DomainError(
          'Payment statuses are managed by payment applications',
          'CONFLICT'
        );
      }
      if (status === 'DRAFT') {
        throw new DomainError('A received bill cannot be returned to draft', 'CONFLICT');
      }
      // Like invoices: OVERDUE only after the due date, and back to RECEIVED only without payments.
      if (status === 'OVERDUE' && calendarDay(bill.dueDate) >= (await businessDateFor(tx, orgId))) {
        throw new DomainError('Bill is not overdue', 'CONFLICT');
      }
      if (status === 'RECEIVED' && !decimal(bill.paidAmount).isZero()) {
        throw new DomainError('A bill with payments cannot return to received', 'CONFLICT');
      }
      if (status === 'CANCELLED' && !decimal(bill.paidAmount).isZero()) {
        throw new DomainError('A bill with payments cannot be cancelled; reverse the payments first', 'CONFLICT');
      }

      await tx.purBill.update({
        where: { id: bill.id, orgId },
        data: { status },
      });
      const { openingDate } = bill;
      if (status === 'CANCELLED' && openingDate) {
        await cancelOpeningDocument(tx, { ...bill, openingDate }, { actorId, kind: 'bills', reason: 'Vendor bill cancelled' });
      } else if (status === 'CANCELLED') {
        const journal = await tx.finJournal.findFirst({
          where: { orgId, referenceType: 'PURCHASE_BILL', referenceId: bill.id, status: 'POSTED' },
        });
        if (!journal && !decimal(bill.total).isZero()) {
          throw new DomainError('Posted vendor bill journal not found', 'CONFLICT');
        }
        if (journal) {
          await reverseJournal(tx, orgId, journal.id, actorId, 'Vendor bill cancelled');
        }
        for (const line of bill.lines) {
          const restored = await tx.purOrderLine.updateMany({
            where: {
              id: line.orderLineId,
              orderId: bill.orderId!,
              quantityBilled: { gte: line.quantity },
            },
            data: { quantityBilled: { decrement: line.quantity } },
          });
          if (restored.count !== 1) {
            throw new DomainError(
              'Billed quantity is inconsistent with the purchase order',
              'CONFLICT'
            );
          }
        }
        await tx.finApEntry.updateMany({
          where: { orgId, billId: bill.id },
          data: { balance: decimal(0) },
        });
      }

      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'PurBill',
        entityId: bill.id,
        action: 'STATUS_CHANGE',
        oldValues: { status: bill.status },
        newValues: { status },
      });

      return tx.purBill.findUniqueOrThrow({
        where: { id: bill.id, orgId },
        include: billInclude,
      });
    }, transactionOptions);
  }
}
