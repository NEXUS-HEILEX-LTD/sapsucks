import { Prisma } from '@prisma/client';
import { isoDay } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import { assertBaseCurrency, businessDateFor, writeAudits, type TransactionClient } from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';
import { pageArgs, pageResult, type PagedListOptions } from '@/shared/listing';
import { hasAtMostPlaces, MONEY_PLACES, toDecimal, type DecimalValue } from '@/shared/money';
import {
  booksLockedThrough,
  getAccountsByCode,
  postJournals,
  reverseJournal,
  reverseJournals,
} from '@/modules/finance/posting';
import { dateForOpeningEntries, openingAccountId } from './cut-over';

export type OpeningDocumentKind = 'invoices' | 'bills';

/** A customer invoice or vendor bill that was still open in the previous system. */
export interface OpeningDocument {
  /** The customer or the vendor. */
  partnerId: string;
  /** The number it had; for a bill that is the vendor's own number. */
  number: string;
  issueDate: Date;
  dueDate: Date;
  /** What was still open at the end of the cut-over date. */
  amount: DecimalValue;
}

/** Something that keeps a document from being saved: its place in the list, and the field at fault. */
export interface OpeningProblem<Field> {
  index: number;
  field: Field;
  message: string;
}

/** Far more than any real amount, and few enough digits that sums and JSON numbers stay exact. */
export const MAX_AMOUNT = 99_999_999_999;

const KINDS = {
  invoices: {
    noun: 'invoice',
    partner: 'Customer',
    entityType: 'SalesInvoice',
    referenceType: 'OPENING_INVOICE',
    controlAccount: '1100',
    list: 'Sales → Invoices',
  },
  bills: {
    noun: 'bill',
    partner: 'Vendor',
    entityType: 'PurBill',
    referenceType: 'OPENING_BILL',
    controlAccount: '2000',
    list: 'Purchasing → Bills',
  },
} as const;

/** Entering or undoing thousands of opening balances takes longer than the 5 seconds Prisma allows. */
export const bulkTransaction = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  maxWait: 10_000,
  timeout: 120_000,
} as const;

interface Actor {
  id: string;
  orgId: string;
}

/** Invoice numbers are the company's own; a bill number identifies a bill only with its vendor. */
export function documentKey(kind: OpeningDocumentKind, document: { partnerId?: string; number?: string }): string {
  return kind === 'invoices' ? String(document.number) : `${document.partnerId}:${document.number}`;
}

/** The numbers that are taken: by other opening invoices, or by any bill of the same vendor. */
async function takenKeys(
  client: TransactionClient,
  orgId: string,
  kind: OpeningDocumentKind,
  numbers: string[]
): Promise<Set<string>> {
  const rows = kind === 'invoices'
    ? (await client.salesInvoice.findMany({
        where: { orgId, openingDate: { not: null }, status: { not: 'CANCELLED' }, invoiceNumber: { in: numbers } },
        select: { customerId: true, invoiceNumber: true },
      })).map((invoice) => ({ partnerId: invoice.customerId, number: invoice.invoiceNumber }))
    : (await client.purBill.findMany({
        where: { orgId, status: { not: 'CANCELLED' }, billNumber: { in: numbers } },
        select: { vendorId: true, billNumber: true },
      })).map((bill) => ({ partnerId: bill.vendorId, number: bill.billNumber }));
  return new Set(rows.map((row) => documentKey(kind, row)));
}

/**
 * Everything that keeps the documents from being saved. The form and the import both check with
 * this. Values that are missing, because an import could not read them, are left out of the check.
 */
export async function openingDocumentProblems(
  client: TransactionClient,
  orgId: string,
  kind: OpeningDocumentKind,
  openingDate: Date,
  documents: Array<Partial<OpeningDocument>>
): Promise<Array<OpeningProblem<keyof OpeningDocument>>> {
  const { noun } = KINDS[kind];
  const taken = await takenKeys(client, orgId, kind, documents.flatMap(({ number }) => number ?? []));
  return documents.flatMap((document, index) => {
    const { number, issueDate, dueDate, amount } = document;
    const problems: Array<OpeningProblem<keyof OpeningDocument>> = [];
    const add = (field: keyof OpeningDocument, message: string) => problems.push({ index, field, message });
    if (number !== undefined && taken.has(documentKey(kind, document))) {
      add('number', kind === 'invoices'
        ? `Invoice ${number} has already been entered as an opening balance`
        : `This vendor already has a bill numbered ${number}`);
    }
    if (issueDate && issueDate > openingDate) {
      add('issueDate', `The ${noun} date ${isoDay(issueDate)} is after the cut-over date ${isoDay(openingDate)}; ` +
        'only what was open on that day belongs in the opening balances');
    }
    if (issueDate && dueDate && dueDate < issueDate) {
      add('dueDate', `The due date ${isoDay(dueDate)} is before the ${noun} date ${isoDay(issueDate)}`);
    }
    if (amount !== undefined) {
      const open = toDecimal(amount);
      if (open.lessThanOrEqualTo(0)) add('amount', 'The open amount must be greater than zero');
      else if (open.greaterThan(MAX_AMOUNT)) add('amount', 'The open amount is too large');
      else if (!hasAtMostPlaces(open, MONEY_PLACES)) add('amount', `The open amount cannot have more than ${MONEY_PLACES} decimals`);
    }
    return problems;
  });
}

/** The names of the customers or vendors, which must be active ones of the organization. */
async function partnerNames(tx: TransactionClient, orgId: string, kind: OpeningDocumentKind, ids: string[]) {
  const query = { where: { orgId, id: { in: ids }, isActive: true, deletedAt: null }, select: { id: true, name: true } };
  const partners = await (kind === 'invoices' ? tx.salesCustomer.findMany(query) : tx.purVendor.findMany(query));
  if (partners.length !== ids.length) throw new DomainError(`${KINDS[kind].partner} not found`, 'NOT_FOUND');
  return new Map(partners.map((partner) => [partner.id, partner.name]));
}

/**
 * Saves opening invoices or bills and posts each one on the cut-over date:
 *
 * - invoice: debit receivables (1100), credit the account for opening balances;
 * - bill: debit the account for opening balances, credit payables (2000).
 *
 * Revenue, expenses and tax were recorded in the previous system, so nothing is posted to them.
 */
export async function enterOpeningDocuments(
  tx: TransactionClient,
  { id: actorId, orgId }: Actor,
  kind: OpeningDocumentKind,
  documents: OpeningDocument[]
): Promise<string[]> {
  const { noun, entityType, referenceType, controlAccount } = KINDS[kind];
  const openingDate = await dateForOpeningEntries(tx, orgId);
  const names = await partnerNames(tx, orgId, kind, [...new Set(documents.map(({ partnerId }) => partnerId))]);
  const [problem] = await openingDocumentProblems(tx, orgId, kind, openingDate, documents);
  if (problem) throw new DomainError(problem.message, problem.field === 'number' ? 'CONFLICT' : 'BAD_REQUEST');

  const currency = await assertBaseCurrency(tx, orgId);
  const today = await businessDateFor(tx, orgId);
  const row = (document: OpeningDocument) => {
    const amount = toDecimal(document.amount);
    const { issueDate, dueDate } = document;
    return { orgId, currency, subtotal: amount, total: amount, issueDate, dueDate, openingDate };
  };
  // Balances that are overdue already are saved as such, instead of becoming overdue one by one later.
  const overdue = (document: OpeningDocument) => document.dueDate < today;
  const created = kind === 'invoices'
    ? (await tx.salesInvoice.createManyAndReturn({
        data: documents.map((document) => ({
          ...row(document),
          customerId: document.partnerId,
          invoiceNumber: document.number,
          status: overdue(document) ? 'OVERDUE' as const : 'SENT' as const,
        })),
        select: { id: true, customerId: true, invoiceNumber: true },
      })).map((invoice) => ({ id: invoice.id, partnerId: invoice.customerId, number: invoice.invoiceNumber }))
    : (await tx.purBill.createManyAndReturn({
        data: documents.map((document) => ({
          ...row(document),
          vendorId: document.partnerId,
          billNumber: document.number,
          status: overdue(document) ? 'OVERDUE' as const : 'RECEIVED' as const,
        })),
        select: { id: true, vendorId: true, billNumber: true },
      })).map((bill) => ({ id: bill.id, partnerId: bill.vendorId, number: bill.billNumber }));
  const idByKey = new Map(created.map((document) => [documentKey(kind, document), document.id]));
  const ids = documents.map((document) => idByKey.get(documentKey(kind, document))!);

  const entries = documents.map((document, index) => ({ id: ids[index], ...document, amount: toDecimal(document.amount) }));
  if (kind === 'invoices') {
    await tx.finArEntry.createMany({
      data: entries.map(({ id, partnerId, amount, dueDate }) => ({
        orgId, customerId: partnerId, invoiceId: id, amount, balance: amount, dueDate,
      })),
    });
  } else {
    await tx.finApEntry.createMany({
      data: entries.map(({ id, partnerId, amount, dueDate }) => ({
        orgId, vendorId: partnerId, billId: id, amount, balance: amount, dueDate,
      })),
    });
  }

  const control = (await getAccountsByCode(tx, orgId, [controlAccount])).get(controlAccount)!;
  const opening = await openingAccountId(tx, orgId);
  await postJournals(tx, {
    orgId,
    createdBy: actorId,
    date: openingDate,
    journals: entries.map(({ id, partnerId, number, amount }) => ({
      description: `Opening balance: ${noun} ${number}, ${names.get(partnerId)}`,
      referenceType,
      referenceId: id,
      lines: kind === 'invoices'
        ? [
            { accountId: control.id, debit: amount, description: 'Accounts receivable' },
            { accountId: opening, credit: amount, description: 'Opening balance' },
          ]
        : [
            { accountId: opening, debit: amount, description: 'Opening balance' },
            { accountId: control.id, credit: amount, description: 'Accounts payable' },
          ],
    })),
  });
  await writeAudits(tx, entries.map(({ id, number, amount }) => ({
    orgId,
    userId: actorId,
    entityType,
    entityId: id,
    action: 'ENTER_OPENING_BALANCE',
    newValues: { number, openAmount: amount.toNumber(), cutOverDate: isoDay(openingDate) },
  })));
  return ids;
}

/** Enters one opening invoice or bill. */
export async function enterOpeningDocument(actor: Actor, kind: OpeningDocumentKind, document: OpeningDocument) {
  return db.$transaction(async (tx) => {
    const [id] = await enterOpeningDocuments(tx, actor, kind, [document]);
    return { id };
  }, bulkTransaction);
}

interface TakeBack {
  orgId: string;
  actorId: string;
  kind: OpeningDocumentKind;
  openingDate: Date;
  reason: string;
}

/**
 * Takes opening documents out of the books on the cut-over date itself, so that the balances of that
 * day, and every aging since, are as if they had never been entered.
 */
async function takeBackOnCutOverDate(tx: TransactionClient, ids: string[], input: TakeBack & { lockedRemedy?: string }) {
  const { orgId, actorId, kind, openingDate } = input;
  const journals = await tx.finJournal.findMany({
    where: { orgId, referenceType: KINDS[kind].referenceType, referenceId: { in: ids }, status: 'POSTED' },
    select: { id: true },
  });
  if (journals.length !== ids.length) throw new DomainError('An opening balance has no posted journal', 'CONFLICT');
  await reverseJournals(tx, {
    orgId,
    createdBy: actorId,
    journalIds: journals.map((journal) => journal.id),
    date: openingDate,
    reason: input.reason,
    lockedRemedy: input.lockedRemedy,
  });
  if (kind === 'invoices') await tx.finArEntry.deleteMany({ where: { orgId, invoiceId: { in: ids } } });
  else await tx.finApEntry.deleteMany({ where: { orgId, billId: { in: ids } } });
}

/**
 * What cancelling an opening invoice or bill does to the books; the caller cancels the document.
 * While the cut-over date is open, the opening balance itself is corrected. Once it is closed, its
 * balances stay as they were reported, and the cancellation is dated today, like any other.
 */
export async function cancelOpeningDocument(
  tx: TransactionClient,
  document: { id: string; orgId: string; openingDate: Date },
  input: Pick<TakeBack, 'actorId' | 'kind' | 'reason'>
): Promise<void> {
  const { id, orgId, openingDate } = document;
  const { actorId, kind, reason } = input;
  const lockedThrough = await booksLockedThrough(tx, orgId);
  if (!lockedThrough || openingDate > lockedThrough) {
    await takeBackOnCutOverDate(tx, [id], { orgId, actorId, kind, openingDate, reason });
    return;
  }
  const journal = await tx.finJournal.findFirst({
    where: { orgId, referenceType: KINDS[kind].referenceType, referenceId: id, status: 'POSTED' },
    select: { id: true },
  });
  if (!journal) throw new DomainError('An opening balance has no posted journal', 'CONFLICT');
  await reverseJournal(tx, orgId, journal.id, actorId, reason);
  // The entry stays, as for other cancelled documents: aging before today still needs it.
  if (kind === 'invoices') await tx.finArEntry.updateMany({ where: { orgId, invoiceId: id }, data: { balance: 0 } });
  else await tx.finApEntry.updateMany({ where: { orgId, billId: id }, data: { balance: 0 } });
}

/** The opening invoices or bills that are in effect, by number, for the list on the checklist page. */
export async function listOpeningDocuments(orgId: string, kind: OpeningDocumentKind, options: PagedListOptions) {
  const contains = { contains: options.search, mode: 'insensitive' as const };
  const common = { orgId, openingDate: { not: null }, status: { not: 'CANCELLED' as const } };
  if (kind === 'invoices') {
    const where: Prisma.SalesInvoiceWhereInput = {
      ...common,
      ...(options.search ? { OR: [{ invoiceNumber: contains }, { customer: { name: contains } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      db.salesInvoice.findMany({
        where,
        include: { customer: { select: { name: true } }, arEntries: { select: { balance: true } } },
        orderBy: [{ invoiceNumber: 'asc' }, { id: 'asc' }],
        ...pageArgs(options),
      }),
      db.salesInvoice.count({ where }),
    ]);
    const data = rows.map(({ id, invoiceNumber, customer, issueDate, dueDate, total: amount, arEntries }) => ({
      id, number: invoiceNumber, partner: customer.name, issueDate, dueDate, amount, balance: arEntries[0]?.balance ?? amount,
    }));
    return pageResult(data, total, options);
  }
  const where: Prisma.PurBillWhereInput = {
    ...common,
    ...(options.search ? { OR: [{ billNumber: contains }, { vendor: { name: contains } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.purBill.findMany({
      where,
      include: { vendor: { select: { name: true } }, apEntries: { select: { balance: true } } },
      orderBy: [{ billNumber: 'asc' }, { id: 'asc' }],
      ...pageArgs(options),
    }),
    db.purBill.count({ where }),
  ]);
  const data = rows.map(({ id, billNumber, vendor, issueDate, dueDate, total: amount, apEntries }) => ({
    id, number: billNumber, partner: vendor.name, issueDate, dueDate, amount, balance: apEntries[0]?.balance ?? amount,
  }));
  return pageResult(data, total, options);
}

/** The opening documents to undo, all or one, with what has been paid on each since. */
async function documentsToUndo(tx: TransactionClient, orgId: string, kind: OpeningDocumentKind, id?: string) {
  const where = { orgId, openingDate: { not: null }, ...(id ? { id } : { status: { not: 'CANCELLED' as const } }) };
  const paymentApplications = {
    where: { payment: { reversedAt: null } },
    select: { amount: true, payment: { select: { date: true } } },
  };
  if (kind === 'invoices') {
    const writeOffs = { where: { cancelledOn: null }, select: { amount: true, date: true } };
    const invoices = await tx.salesInvoice.findMany({
      where,
      include: { arEntries: { select: { balance: true } }, paymentApplications, writeOffs },
      orderBy: { invoiceNumber: 'asc' },
    });
    return invoices.map(({ invoiceNumber, arEntries, ...invoice }) => ({ ...invoice, number: invoiceNumber, entries: arEntries }));
  }
  const bills = await tx.purBill.findMany({
    where,
    include: { apEntries: { select: { balance: true } }, paymentApplications },
    orderBy: { billNumber: 'asc' },
  });
  return bills.map(({ billNumber, apEntries, ...bill }) => ({ ...bill, number: billNumber, entries: apEntries, writeOffs: [] }));
}

type DocumentToUndo = Awaited<ReturnType<typeof documentsToUndo>>[number];

/** Says what depends on one opening document now, and what to do about it. */
function stillNeeded({ number, paymentApplications, writeOffs }: DocumentToUndo, noun: string): string {
  const list = (entries: Array<{ amount: Prisma.Decimal; date: Date }>) =>
    entries.map(({ amount, date }) => `${amount.toFixed(MONEY_PLACES)} on ${isoDay(date)}`).join(', ');
  if (paymentApplications.length > 0) {
    const paid = list(paymentApplications.map(({ amount, payment }) => ({ amount, date: payment.date })));
    return `${number} has been paid since (${paid}). Reverse that under Finance → Payments first, then undo the ${noun}.`;
  }
  return `${number} has been written off since (${list(writeOffs)}). ` +
    `Undo that in its details under Sales → Invoices first, then undo the ${noun}.`;
}

/** The same when all were to be undone, with the numbers of those that can't be. */
function someStillNeeded(documents: DocumentToUndo[], kind: OpeningDocumentKind): string {
  const { noun } = KINDS[kind];
  const named = documents.slice(0, 5).map(({ number }) => number).join(', ');
  const others = documents.length > 5 ? ` and ${documents.length - 5} more` : '';
  const remedy = kind === 'invoices'
    ? 'Take back their payments and write-offs first'
    : 'Reverse their payments under Finance → Payments first';
  return `Nothing was undone, because some ${noun}s are no longer open in full: ${named}${others}. ` +
    `${remedy}, or undo the other ${noun}s one by one.`;
}

/**
 * Undoes opening invoices or bills that were entered by mistake, all or one: their entries are taken
 * back on the cut-over date and their numbers can be used again. Refused if anything was paid or
 * written off on one of them. Returns how many were undone.
 */
export async function undoOpeningDocuments(
  { id: actorId, orgId }: Actor,
  kind: OpeningDocumentKind,
  id?: string
): Promise<{ undone: number }> {
  const { noun, entityType, list } = KINDS[kind];
  return db.$transaction(async (tx) => {
    const documents = await documentsToUndo(tx, orgId, kind, id);
    if (documents.length === 0) {
      throw id
        ? new DomainError(`Opening ${noun} not found`, 'NOT_FOUND')
        : new DomainError(`There are no opening ${noun}s to undo`, 'CONFLICT');
    }
    if (documents[0].status === 'CANCELLED') {
      throw new DomainError(`${documents[0].number} has already been undone or cancelled`, 'CONFLICT');
    }
    const needed = documents.filter(({ total, entries }) => !entries[0]?.balance.equals(total));
    if (needed.length > 0) {
      throw new DomainError(id ? stillNeeded(needed[0], noun) : someStillNeeded(needed, kind), 'CONFLICT');
    }

    const ids = documents.map((document) => document.id);
    await takeBackOnCutOverDate(tx, ids, {
      orgId,
      actorId,
      kind,
      // The cut-over date can only change while nothing is entered, so it is the same for all.
      openingDate: documents[0].openingDate!,
      reason: 'Entered by mistake',
      lockedRemedy: `Cancel the ${noun} under ${list} instead, which is dated today`,
    });
    const change = { where: { orgId, id: { in: ids } }, data: { status: 'CANCELLED' as const } };
    await (kind === 'invoices' ? tx.salesInvoice.updateMany(change) : tx.purBill.updateMany(change));
    await writeAudits(tx, documents.map(({ id: entityId, number, total }) => ({
      orgId,
      userId: actorId,
      entityType,
      entityId,
      action: 'UNDO_OPENING_BALANCE',
      oldValues: { number, openAmount: total.toNumber() },
    })));
    return { undone: documents.length };
  }, bulkTransaction);
}
