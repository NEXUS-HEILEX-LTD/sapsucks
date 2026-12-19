import { Prisma, type CreditNoteStatus } from '@prisma/client';
import { getAccountsByCode, postJournal, reverseJournal } from '@/modules/finance/posting';
import { applyAgain, releasePayments, releasesOfCreditNote } from '@/modules/finance/payments/release';
import { returnToStock, undoReturn } from '@/modules/inventory/stock/returns';
import { laterDay } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import {
  assertWarehouse,
  businessDateFor,
  nextDocumentNumber,
  type TransactionClient,
  writeAudit,
} from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';
import { idsFilter, LINE_ORDER, pageArgs, pageResult, type PagedListOptions } from '@/shared/listing';
import { minDecimal } from '@/shared/money';
import { correctionDate, settleInvoice } from '../invoices/corrections';
import { openBalance } from '../invoices/settlement';
import { printedParties } from '../printed-details';
import { creditAmounts, returnedCost, type CreditRequest } from './amounts';

interface CreateCreditNoteInput {
  invoiceId: string;
  /** Defaults to the organization's current day. */
  date?: Date;
  reason: string;
  /** The warehouse of a line is where its goods came back to; without one, they didn't come back. */
  lines: Array<CreditRequest & { warehouseId?: string }>;
}

interface ListOptions extends PagedListOptions {
  status?: CreditNoteStatus;
  customerId?: string;
  invoiceId?: string;
}

const creditNoteInclude = {
  customer: true,
  invoice: { select: { id: true, invoiceNumber: true, issueDate: true } },
  lines: { include: { product: true, warehouse: { select: { id: true, name: true } } }, orderBy: LINE_ORDER },
  creator: { select: { id: true, name: true } },
  canceller: { select: { id: true, name: true } },
} satisfies Prisma.SalesCreditNoteInclude;

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

const REMEDY = 'If the customer owes the amount after all, invoice it with a new order.';

/** An issued invoice with what its credit notes in effect took back. */
async function creditedInvoice(client: TransactionClient, orgId: string, id: string) {
  const invoice = await client.salesInvoice.findFirst({
    where: { id, orgId },
    include: {
      customer: { select: { name: true } },
      order: { select: { warehouseId: true, lines: { select: { productId: true, fulfillmentUnitCost: true } } } },
      lines: {
        include: { product: { select: { sku: true, name: true, unit: true, cost: true, isActive: true, deletedAt: true } } },
        orderBy: LINE_ORDER,
      },
      creditNotes: {
        where: { status: 'ISSUED' },
        select: {
          subtotal: true,
          taxAmount: true,
          returnedCost: true,
          lines: { select: { invoiceLineId: true, unitPrice: true, quantity: true, unitCost: true } },
        },
      },
    },
  });
  if (!invoice) throw new DomainError('Invoice not found', 'NOT_FOUND');
  if (invoice.status === 'DRAFT') {
    throw new DomainError('This invoice has not been issued. Edit or cancel the draft instead', 'CONFLICT');
  }
  if (invoice.status === 'CANCELLED') throw new DomainError('A cancelled invoice cannot be credited', 'CONFLICT');
  return invoice;
}

type CreditedInvoice = Awaited<ReturnType<typeof creditedInvoice>>;

/** Products that were deactivated or deleted can't have stock. */
const canHaveStock = (product: CreditedInvoice['lines'][number]['product']) => product.isActive && !product.deletedAt;

/** The cost a product was shipped at, or null if the invoice is not for a shipment. */
function shippedCost(invoice: CreditedInvoice, productId: string) {
  return invoice.order?.lines.find((line) => line.productId === productId)?.fulfillmentUnitCost ?? null;
}

/** How much of a credit was already paid. The rest takes off what is still to pay. */
function alreadyPaid(invoice: CreditedInvoice, total: Prisma.Decimal) {
  const open = openBalance(invoice);
  const paid = total.minus(minDecimal(total, open));
  if (paid.greaterThan(invoice.paidAmount)) {
    throw new DomainError(
      `${invoice.writtenOffAmount.toFixed(2)} of this invoice was written off, so only ${open.plus(invoice.paidAmount).toFixed(2)} ` +
        'of it can be credited. Undo the write-off to credit more',
      'CONFLICT'
    );
  }
  return paid;
}

export class CreditNoteService {
  /** What is left to credit of an invoice, and the warehouses its goods can come back to. */
  async creditable(orgId: string, invoiceId: string) {
    const invoice = await creditedInvoice(db, orgId, invoiceId);
    const warehouses = await db.invWarehouse.findMany({
      where: { orgId, isActive: true, deletedAt: null },
      select: { id: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const { id, invoiceNumber, customer, issueDate, currency, total } = invoice;
    return {
      id,
      invoiceNumber,
      customerName: customer.name,
      issueDate,
      currency,
      total,
      balance: openBalance(invoice),
      lines: invoice.lines.map((line) => ({
        id: line.id,
        sku: line.sku ?? line.product.sku,
        name: line.name ?? line.product.name,
        unit: line.unit ?? line.product.unit,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discount: line.discount,
        quantityLeft: line.quantity.minus(line.creditedQuantity),
        canComeBack: canHaveStock(line.product) && shippedCost(invoice, line.productId) !== null,
      })),
      // Goods mostly go back to where they came from.
      warehouses: warehouses.sort((a, b) =>
        Number(b.id === invoice.order?.warehouseId) - Number(a.id === invoice.order?.warehouseId)),
    };
  }

  /** The totals that a credit note over these lines would have, and what it would settle. */
  async preview(orgId: string, invoiceId: string, lines: CreditRequest[]) {
    const invoice = await creditedInvoice(db, orgId, invoiceId);
    const { subtotal, taxAmount, total } = creditAmounts(invoice, lines);
    const released = alreadyPaid(invoice, total);
    return {
      currency: invoice.currency,
      subtotal,
      taxRate: invoice.taxRate,
      taxAmount,
      total,
      balanceAfter: openBalance(invoice).minus(total).plus(released),
      // It becomes available on the customer's account.
      toAccount: released,
    };
  }

  async create(orgId: string, input: CreateCreditNoteInput, actorId: string) {
    return db.$transaction(async (tx) => {
      const invoice = await creditedInvoice(tx, orgId, input.invoiceId);
      const date = await correctionDate(tx, orgId, invoice, input.date);
      const { lines, subtotal, taxAmount, total } = creditAmounts(invoice, input.lines);
      const credited = lines.map((line, index) => ({ ...line, ...this.returnOf(invoice, line.invoiceLine, input.lines[index].warehouseId) }));
      for (const warehouseId of new Set(credited.flatMap((line) => line.warehouseId ?? []))) {
        await assertWarehouse(tx, orgId, warehouseId);
      }
      const goods = credited.flatMap(({ invoiceLine: { productId }, quantity, warehouseId, unitCost }) =>
        warehouseId && unitCost ? [{ productId, warehouseId, quantity, unitCost }] : []);
      if (total.isZero() && goods.length === 0) {
        throw new DomainError('This would credit nothing. Enter a price to credit, or take the goods back into stock');
      }
      const cost = returnedCost(credited, invoice.creditNotes);
      const released = alreadyPaid(invoice, total);

      const creditNoteNumber = await nextDocumentNumber(tx, orgId, 'SALES_CREDIT_NOTE', 'CN');
      const creditNote = await tx.salesCreditNote.create({
        data: {
          orgId,
          customerId: invoice.customerId,
          invoiceId: invoice.id,
          creditNoteNumber,
          date,
          subtotal,
          taxAmount,
          taxRate: invoice.taxRate,
          total,
          currency: invoice.currency,
          reason: input.reason,
          returnedCost: cost,
          createdBy: actorId,
          ...(await printedParties(tx, orgId, invoice.customerId)),
          lines: {
            create: credited.map(({ invoiceLine, quantity, unitPrice, discount, total: lineTotal, warehouseId, unitCost }, index) => ({
              invoiceLineId: invoiceLine.id,
              productId: invoiceLine.productId,
              lineNumber: index + 1,
              // Named as on the invoice, even if the product has been renamed since.
              sku: invoiceLine.sku ?? invoiceLine.product.sku,
              name: invoiceLine.name ?? invoiceLine.product.name,
              unit: invoiceLine.unit ?? invoiceLine.product.unit,
              quantity,
              unitPrice,
              discount,
              total: lineTotal,
              warehouseId,
              unitCost,
              productCostBefore: warehouseId && invoiceLine.product.cost,
            })),
          },
        },
      });
      for (const { invoiceLine, quantity, total: lineTotal } of credited) {
        await tx.salesInvoiceLine.update({
          where: { id: invoiceLine.id },
          data: { creditedQuantity: { increment: quantity }, creditedTotal: { increment: lineTotal } },
        });
      }

      if (goods.length > 0) {
        await returnToStock(tx, orgId, goods, {
          referenceType: 'SALES_CREDIT_NOTE',
          referenceId: creditNote.id,
          reason: `Returned with ${creditNoteNumber}`,
        });
      }
      if (released.greaterThan(0)) {
        await releasePayments(tx, { orgId, actorId, invoice, creditNote }, released, date);
      }
      await settleInvoice(tx, invoice, {
        creditedAmount: invoice.creditedAmount.plus(total),
        paidAmount: invoice.paidAmount.minus(released),
      });

      // Free goods that cost nothing either come back without a journal.
      if (!total.isZero() || !cost.isZero()) {
        const accounts = await getAccountsByCode(tx, orgId, ['1100', '1200', '2100', '4000', '5000']);
        await postJournal(tx, {
          orgId,
          createdBy: actorId,
          date,
          description: `Credit note ${creditNoteNumber} for ${invoice.invoiceNumber}`,
          referenceType: 'SALES_CREDIT_NOTE',
          referenceId: creditNote.id,
          lines: [
            { accountId: accounts.get('4000')!.id, debit: subtotal, description: 'Sales revenue credited' },
            { accountId: accounts.get('2100')!.id, debit: taxAmount, description: 'Sales tax credited' },
            { accountId: accounts.get('1100')!.id, credit: total, description: 'Accounts receivable' },
            { accountId: accounts.get('1200')!.id, debit: cost, description: 'Goods returned to inventory' },
            { accountId: accounts.get('5000')!.id, credit: cost, description: 'Cost of goods sold' },
          ],
        });
      }
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesCreditNote',
        entityId: creditNote.id,
        action: 'CREATE',
        newValues: {
          creditNoteNumber,
          invoiceNumber: invoice.invoiceNumber,
          total: total.toNumber(),
          releasedPayments: released.toNumber(),
          returnedCost: cost.toNumber(),
        },
      });
      return tx.salesCreditNote.findUniqueOrThrow({ where: { id: creditNote.id }, include: creditNoteInclude });
    }, transactionOptions);
  }

  /**
   * Cancels a credit note that was made by mistake: its goods leave the stock again, its journal is
   * reversed, and the customer owes the amount again or has it paid by the payments it released.
   */
  async cancel(orgId: string, id: string, reason: string, actorId: string) {
    return db.$transaction(async (tx) => {
      const creditNote = await tx.salesCreditNote.findFirst({
        where: { id, orgId },
        include: {
          invoice: true,
          lines: { include: { warehouse: { select: { name: true } } } },
          paymentApplications: releasesOfCreditNote,
        },
      });
      if (!creditNote) throw new DomainError('Credit note not found', 'NOT_FOUND');
      if (creditNote.status === 'CANCELLED') throw new DomainError('This credit note is already cancelled', 'CONFLICT');
      const { invoice, creditNoteNumber, total } = creditNote;
      // The day reverseJournal gives the reversal.
      const cancelledOn = laterDay(await businessDateFor(tx, orgId), creditNote.date);

      const applied = await applyAgain(
        tx, { orgId, actorId, invoice, creditNote }, creditNote.paymentApplications, cancelledOn, REMEDY
      );
      const goods = creditNote.lines.flatMap(({ productId, name, quantity, warehouseId, warehouse, unitCost, productCostBefore }) =>
        warehouseId && warehouse && unitCost && productCostBefore
          ? [{ productId, productName: name, warehouseId, warehouseName: warehouse.name, quantity, unitCost, productCostBefore }]
          : []);
      if (goods.length > 0) {
        const reference = { referenceType: 'SALES_CREDIT_NOTE_CANCELLATION', referenceId: id, reason: `${creditNoteNumber} cancelled: ${reason}` };
        await undoReturn(tx, orgId, goods, reference, REMEDY);
      }

      for (const { invoiceLineId, quantity, total: lineTotal } of creditNote.lines) {
        await tx.salesInvoiceLine.update({
          where: { id: invoiceLineId },
          data: { creditedQuantity: { decrement: quantity }, creditedTotal: { decrement: lineTotal } },
        });
      }
      await settleInvoice(tx, invoice, {
        creditedAmount: invoice.creditedAmount.minus(total),
        paidAmount: invoice.paidAmount.plus(applied),
      });

      const journal = await tx.finJournal.findFirst({
        where: { orgId, referenceType: 'SALES_CREDIT_NOTE', referenceId: id, status: 'POSTED' },
        select: { id: true },
      });
      if (journal) await reverseJournal(tx, orgId, journal.id, actorId, `Credit note ${creditNoteNumber} cancelled`);
      const cancelled = await tx.salesCreditNote.update({
        where: { id },
        data: { status: 'CANCELLED', cancelledOn, cancelledBy: actorId, cancellationReason: reason },
        include: creditNoteInclude,
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'SalesCreditNote',
        entityId: id,
        action: 'CANCEL',
        newValues: { creditNoteNumber, invoiceNumber: invoice.invoiceNumber, reason },
      });
      return cancelled;
    }, transactionOptions);
  }

  async getById(orgId: string, id: string) {
    const creditNote = await db.salesCreditNote.findFirst({ where: { id, orgId }, include: creditNoteInclude });
    if (!creditNote) throw new DomainError('Credit note not found', 'NOT_FOUND');
    return creditNote;
  }

  async getByNumber(orgId: string, creditNoteNumber: string) {
    const creditNote = await db.salesCreditNote.findUnique({
      where: { orgId_creditNoteNumber: { orgId, creditNoteNumber } },
      include: creditNoteInclude,
    });
    if (!creditNote) throw new DomainError('Credit note not found', 'NOT_FOUND');
    return creditNote;
  }

  async list(orgId: string, options: ListOptions) {
    const { search } = options;
    const where: Prisma.SalesCreditNoteWhereInput = {
      orgId,
      ...idsFilter(options.ids),
      ...(options.status ? { status: options.status } : {}),
      ...(options.customerId ? { customerId: options.customerId } : {}),
      ...(options.invoiceId ? { invoiceId: options.invoiceId } : {}),
      ...(search
        ? {
            OR: [
              { creditNoteNumber: { contains: search, mode: 'insensitive' } },
              { invoice: { invoiceNumber: { contains: search, mode: 'insensitive' } } },
              { customer: { name: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [data, total] = await Promise.all([
      db.salesCreditNote.findMany({
        where,
        omit: { companyDetails: true, customerDetails: true },
        include: {
          customer: { select: { id: true, name: true } },
          invoice: { select: { id: true, invoiceNumber: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...pageArgs(options),
      }),
      db.salesCreditNote.count({ where }),
    ]);
    return pageResult(data, total, options);
  }

  /** Where the goods of a credited line come back to and at which cost; nulls if they don't. */
  private returnOf(invoice: CreditedInvoice, line: CreditedInvoice['lines'][number], warehouseId?: string) {
    if (!warehouseId) return { warehouseId: null, unitCost: null };
    const name = line.name ?? line.product.name;
    if (!canHaveStock(line.product)) {
      throw new DomainError(
        `${name} is no longer an active product, so it cannot come back into stock. Activate it first, or credit it without taking it back`,
        'CONFLICT'
      );
    }
    const unitCost = shippedCost(invoice, line.productId);
    if (!unitCost) {
      throw new DomainError(
        `${name} was not shipped with this invoice, so its cost is not known. Credit it without taking it back, and add the goods with a stock adjustment`,
        'CONFLICT'
      );
    }
    return { warehouseId, unitCost };
  }
}
