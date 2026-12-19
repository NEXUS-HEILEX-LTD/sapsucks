import { beforeEach, describe, expect, it, vi } from 'vitest';

const erp = vi.hoisted(() => ({
  assertBaseCurrency: vi.fn(async () => 'EUR'),
  businessDateFor: vi.fn(async () => new Date('2027-01-10T00:00:00.000Z')),
  writeAudits: vi.fn(),
}));
const posting = vi.hoisted(() => ({
  booksLockedThrough: vi.fn(),
  getAccountsByCode: vi.fn(async () => new Map([['1100', { id: 'receivables' }], ['2000', { id: 'payables' }]])),
  postJournals: vi.fn(),
  reverseJournal: vi.fn(),
  reverseJournals: vi.fn(),
}));
const { tx } = vi.hoisted(() => {
  const documents = () => ({ findMany: vi.fn(), createManyAndReturn: vi.fn(), updateMany: vi.fn() });
  const entries = () => ({ createMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() });
  return {
    tx: {
      organization: { findUniqueOrThrow: vi.fn() },
      finAccount: { findFirst: vi.fn() },
      finJournal: { findFirst: vi.fn(), findMany: vi.fn() },
      salesCustomer: { findMany: vi.fn() },
      purVendor: { findMany: vi.fn() },
      salesInvoice: documents(),
      purBill: documents(),
      finArEntry: entries(),
      finApEntry: entries(),
    },
  };
});
vi.mock('@/shared/db/erp', () => erp);
vi.mock('@/modules/finance/posting', () => posting);
vi.mock('@/shared/db/client', () => ({
  db: { $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)) },
}));

import {
  cancelOpeningDocument,
  enterOpeningDocument,
  openingDocumentProblems,
  undoOpeningDocuments,
  type OpeningDocument,
} from './documents';
import { prismaDecimals } from '@/test/decimals';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const CUT_OVER = day('2026-12-31');
const actor = { id: 'user-1', orgId: 'org-1' };
const document = (changes: Partial<OpeningDocument> = {}): OpeningDocument => ({
  partnerId: 'partner-1', number: 'OLD-77', issueDate: day('2026-11-20'), dueDate: day('2027-01-19'), amount: 120.5, ...changes,
});

beforeEach(() => {
  vi.clearAllMocks();
  tx.organization.findUniqueOrThrow.mockResolvedValue({ openingDate: CUT_OVER });
  tx.finAccount.findFirst.mockResolvedValue({ id: 'opening', code: '3900', name: 'Opening Balances' });
  tx.salesCustomer.findMany.mockResolvedValue([{ id: 'partner-1', name: 'Harbor Hotel' }]);
  tx.purVendor.findMany.mockResolvedValue([{ id: 'partner-1', name: 'Lumen Works' }]);
  for (const table of [tx.salesInvoice, tx.purBill]) table.findMany.mockResolvedValue([]);
  tx.salesInvoice.createManyAndReturn.mockResolvedValue([{ id: 'invoice-1', customerId: 'partner-1', invoiceNumber: 'OLD-77' }]);
  tx.purBill.createManyAndReturn.mockResolvedValue([{ id: 'bill-1', vendorId: 'partner-1', billNumber: 'OLD-77' }]);
  posting.booksLockedThrough.mockResolvedValue(null);
});

describe('entering opening invoices and bills', () => {
  it('debits receivables and credits opening balances on the cut-over date for an open invoice', async () => {
    await expect(enterOpeningDocument(actor, 'invoices', document())).resolves.toEqual({ id: 'invoice-1' });

    expect(tx.salesInvoice.createManyAndReturn.mock.calls[0][0].data).toEqual([{
      orgId: 'org-1', customerId: 'partner-1', invoiceNumber: 'OLD-77', currency: 'EUR', status: 'SENT',
      subtotal: 120.5, total: 120.5, issueDate: day('2026-11-20'), dueDate: day('2027-01-19'), openingDate: CUT_OVER,
    }]);
    expect(tx.finArEntry.createMany).toHaveBeenCalledWith({
      data: [{ orgId: 'org-1', customerId: 'partner-1', invoiceId: 'invoice-1', amount: 120.5, balance: 120.5, dueDate: day('2027-01-19') }],
    });
    expect(posting.postJournals).toHaveBeenCalledWith(tx, {
      orgId: 'org-1',
      createdBy: 'user-1',
      date: CUT_OVER,
      journals: [{
        description: 'Opening balance: invoice OLD-77, Harbor Hotel',
        referenceType: 'OPENING_INVOICE',
        referenceId: 'invoice-1',
        lines: [
          { accountId: 'receivables', debit: 120.5, description: 'Accounts receivable' },
          { accountId: 'opening', credit: 120.5, description: 'Opening balance' },
        ],
      }],
    });
  });

  it('debits opening balances and credits payables for an open bill', async () => {
    await expect(enterOpeningDocument(actor, 'bills', document())).resolves.toEqual({ id: 'bill-1' });

    expect(tx.purBill.createManyAndReturn.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ vendorId: 'partner-1', billNumber: 'OLD-77', status: 'RECEIVED', openingDate: CUT_OVER }),
    ]);
    expect(tx.finApEntry.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ vendorId: 'partner-1', billId: 'bill-1', balance: 120.5 })],
    });
    expect(posting.postJournals.mock.calls[0][1].journals).toEqual([{
      description: 'Opening balance: bill OLD-77, Lumen Works',
      referenceType: 'OPENING_BILL',
      referenceId: 'bill-1',
      lines: [
        { accountId: 'opening', debit: 120.5, description: 'Opening balance' },
        { accountId: 'payables', credit: 120.5, description: 'Accounts payable' },
      ],
    }]);
  });

  it.each(['invoices', 'bills'] as const)('saves %s due before today as overdue', async (kind) => {
    await enterOpeningDocument(actor, kind, document({ dueDate: day('2027-01-09') }));

    const table = kind === 'invoices' ? tx.salesInvoice : tx.purBill;
    expect(table.createManyAndReturn.mock.calls[0][0].data[0].status).toBe('OVERDUE');
  });

  it('needs a cut-over date first', async () => {
    tx.organization.findUniqueOrThrow.mockResolvedValue({ openingDate: null });

    await expect(enterOpeningDocument(actor, 'invoices', document())).rejects.toMatchObject({
      code: 'CONFLICT', message: 'Choose the cut-over date under Finance → Opening balances first',
    });
  });

  it('refuses while the cut-over date is in a closed period, and says what to do', async () => {
    posting.booksLockedThrough.mockResolvedValue(day('2027-01-31'));

    await expect(enterOpeningDocument(actor, 'invoices', document())).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'The books are locked through 2027-01-31, and opening balances are posted on the cut-over date, ' +
        '2026-12-31. Ask an administrator to reopen the period first.',
    });
    expect(tx.salesInvoice.createManyAndReturn).not.toHaveBeenCalled();
  });

  it('refuses a customer who is inactive, deleted or of another organization', async () => {
    tx.salesCustomer.findMany.mockResolvedValue([]);

    await expect(enterOpeningDocument(actor, 'invoices', document())).rejects.toMatchObject({
      code: 'NOT_FOUND', message: 'Customer not found',
    });
    expect(tx.salesCustomer.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orgId: 'org-1', id: { in: ['partner-1'] }, isActive: true, deletedAt: null },
    }));
  });
});

describe('the rules for opening invoices and bills', () => {
  const problems = async (kind: 'invoices' | 'bills', documents: Array<Partial<OpeningDocument>>) =>
    (await openingDocumentProblems(tx as never, 'org-1', kind, CUT_OVER, documents)).map(({ index, field, message }) => [index, field, message]);

  it.each([
    [{ issueDate: day('2027-01-02') }, 'issueDate',
      'The invoice date 2027-01-02 is after the cut-over date 2026-12-31; only what was open on that day belongs in the opening balances'],
    [{ dueDate: day('2026-11-19') }, 'dueDate', 'The due date 2026-11-19 is before the invoice date 2026-11-20'],
    [{ number: '9'.repeat(101) }, 'number', 'The number is longer than 100 characters'],
    [{ amount: 0 }, 'amount', 'The open amount must be greater than zero'],
    [{ amount: '-5' }, 'amount', 'The open amount must be greater than zero'],
    [{ amount: '10.005' }, 'amount', 'The open amount cannot have more than 2 decimals'],
    [{ amount: 1e12 }, 'amount', 'The open amount is too large'],
  ])('refuses %j', async (changes, field, message) => {
    await expect(problems('invoices', [document(), document(changes)])).resolves.toEqual([[1, field, message]]);
  });

  it('accepts an invoice written and due on the cut-over date, for one cent', async () => {
    await expect(problems('invoices', [document({ issueDate: CUT_OVER, dueDate: CUT_OVER, amount: '0.01' })])).resolves.toEqual([]);
  });

  it('refuses the number of another opening invoice, whoever the customer is, but leaves those made here alone', async () => {
    tx.salesInvoice.findMany.mockResolvedValue([{ customerId: 'partner-2', invoiceNumber: 'OLD-77' }]);

    await expect(problems('invoices', [document(), document({ number: 'OLD-78' })])).resolves.toEqual([
      [0, 'number', 'Invoice OLD-77 has already been entered as an opening balance'],
    ]);
    expect(tx.salesInvoice.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orgId: 'org-1', openingDate: { not: null }, status: { not: 'CANCELLED' }, invoiceNumber: { in: ['OLD-77', 'OLD-78'] } },
    }));
  });

  it('refuses a number that the same vendor used on any bill', async () => {
    tx.purBill.findMany.mockResolvedValue([{ vendorId: 'partner-1', billNumber: 'OLD-77' }]);

    await expect(problems('bills', [document(), document({ partnerId: 'partner-2' })])).resolves.toEqual([
      [0, 'number', 'This vendor already has a bill numbered OLD-77'],
    ]);
  });

  it('checks what an import could read of a row', async () => {
    await expect(problems('invoices', [{ dueDate: day('2026-01-01') }, { issueDate: day('2027-02-01'), amount: 0 }])).resolves.toEqual([
      [1, 'issueDate', expect.any(String)], [1, 'amount', expect.any(String)],
    ]);
  });
});

describe('taking opening invoices and bills back', () => {
  const invoice = (changes: Record<string, unknown> = {}) => prismaDecimals({
    id: 'invoice-1', invoiceNumber: 'OLD-77', status: 'SENT', openingDate: CUT_OVER, total: 120.5,
    arEntries: [{ balance: 120.5 }], paymentApplications: [], ...changes,
  });
  const paid = (amount: number, date: string) => ({ amount, payment: { date: day(date) } });

  it('undoes an invoice on the cut-over date and removes it from every aging', async () => {
    tx.salesInvoice.findMany.mockResolvedValue([invoice()]);
    tx.finJournal.findMany.mockResolvedValue([{ id: 'journal-1' }]);

    await expect(undoOpeningDocuments(actor, 'invoices', 'invoice-1')).resolves.toEqual({ undone: 1 });

    expect(posting.reverseJournals).toHaveBeenCalledWith(tx, {
      orgId: 'org-1',
      createdBy: 'user-1',
      journalIds: ['journal-1'],
      date: CUT_OVER,
      reason: 'Entered by mistake',
      lockedRemedy: 'Cancel the invoice under Sales → Invoices instead, which is dated today',
    });
    expect(tx.finArEntry.deleteMany).toHaveBeenCalledWith({ where: { orgId: 'org-1', invoiceId: { in: ['invoice-1'] } } });
    expect(tx.salesInvoice.updateMany).toHaveBeenCalledWith({
      where: { orgId: 'org-1', id: { in: ['invoice-1'] } }, data: { status: 'CANCELLED' },
    });
    expect(erp.writeAudits).toHaveBeenCalledWith(tx, [expect.objectContaining({
      action: 'UNDO_OPENING_BALANCE', entityType: 'SalesInvoice', entityId: 'invoice-1', oldValues: { number: 'OLD-77', openAmount: 120.5 },
    })]);
  });

  it('says which payments an invoice depends on', async () => {
    tx.salesInvoice.findMany.mockResolvedValue([invoice({
      status: 'PARTIAL', arEntries: [{ balance: 20.5 }], paymentApplications: [paid(60, '2027-01-05'), paid(40, '2027-01-08')],
    })]);

    await expect(undoOpeningDocuments(actor, 'invoices', 'invoice-1')).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'OLD-77 has been paid since (60.00 on 2027-01-05, 40.00 on 2027-01-08). ' +
        'Reverse that under Finance → Payments first, then undo the invoice.',
    });
    expect(posting.reverseJournals).not.toHaveBeenCalled();
  });

  it('undoes all or none, naming the ones that were paid', async () => {
    const numbers = ['OLD-1', 'OLD-2', 'OLD-3', 'OLD-4', 'OLD-5', 'OLD-6', 'OLD-7'];
    tx.salesInvoice.findMany.mockResolvedValue([
      invoice(),
      ...numbers.map((invoiceNumber) => invoice({ invoiceNumber, arEntries: [{ balance: 0 }], paymentApplications: [paid(120.5, '2027-01-05')] })),
    ]);

    await expect(undoOpeningDocuments(actor, 'invoices')).rejects.toThrow(
      'Nothing was undone, because some invoices are no longer open in full: OLD-1, OLD-2, OLD-3, OLD-4, OLD-5 and 2 more.'
    );
    expect(posting.reverseJournals).not.toHaveBeenCalled();
  });

  it('names what was written off since', async () => {
    tx.salesInvoice.findMany.mockResolvedValue([invoice({
      arEntries: [{ balance: 100 }], writeOffs: [prismaDecimals({ amount: 20.5, date: new Date('2027-01-09T00:00:00.000Z') })],
    })]);

    await expect(undoOpeningDocuments(actor, 'invoices', 'invoice-1')).rejects.toThrow(
      'OLD-77 has been written off since (20.50 on 2027-01-09). Undo that in its details under Sales → Invoices first, then undo the invoice.'
    );
    expect(posting.reverseJournals).not.toHaveBeenCalled();
  });

  it.each([
    ['invoice-1', [], 'NOT_FOUND', 'Opening invoice not found'],
    ['invoice-1', [invoice({ status: 'CANCELLED', arEntries: [] })], 'CONFLICT', 'OLD-77 has already been undone or cancelled'],
    [undefined, [], 'CONFLICT', 'There are no opening invoices to undo'],
  ])('says when there is nothing to undo (%s)', async (id, found, code, message) => {
    tx.salesInvoice.findMany.mockResolvedValue(found);

    await expect(undoOpeningDocuments(actor, 'invoices', id)).rejects.toMatchObject({ code, message });
  });

  it('cancels on the cut-over date while that is open', async () => {
    posting.booksLockedThrough.mockResolvedValue(day('2026-12-30'));
    tx.finJournal.findMany.mockResolvedValue([{ id: 'journal-1' }]);

    await cancelOpeningDocument(tx as never, { id: 'bill-1', orgId: 'org-1', openingDate: CUT_OVER }, { actorId: 'user-1', kind: 'bills', reason: 'Vendor bill cancelled' });

    expect(posting.reverseJournals).toHaveBeenCalledWith(tx, expect.objectContaining({ date: CUT_OVER, reason: 'Vendor bill cancelled' }));
    expect(tx.finApEntry.deleteMany).toHaveBeenCalledWith({ where: { orgId: 'org-1', billId: { in: ['bill-1'] } } });
    expect(posting.reverseJournal).not.toHaveBeenCalled();
  });

  it('cancels today once the cut-over date is closed, and keeps the entry for aging before today', async () => {
    posting.booksLockedThrough.mockResolvedValue(CUT_OVER);
    tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1' });

    await cancelOpeningDocument(tx as never, { id: 'bill-1', orgId: 'org-1', openingDate: CUT_OVER }, { actorId: 'user-1', kind: 'bills', reason: 'Vendor bill cancelled' });

    expect(posting.reverseJournal).toHaveBeenCalledWith(tx, 'org-1', 'journal-1', 'user-1', 'Vendor bill cancelled');
    expect(tx.finApEntry.updateMany).toHaveBeenCalledWith({ where: { orgId: 'org-1', billId: 'bill-1' }, data: { balance: 0 } });
    expect(tx.finApEntry.deleteMany).not.toHaveBeenCalled();
    expect(posting.reverseJournals).not.toHaveBeenCalled();
  });
});
