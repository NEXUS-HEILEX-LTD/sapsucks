import { beforeEach, describe, expect, it, vi } from 'vitest';

const erp = vi.hoisted(() => ({
  businessDateFor: vi.fn(async () => new Date('2026-12-19T00:00:00.000Z')),
  writeAudit: vi.fn(),
}));
const posting = vi.hoisted(() => ({
  getAccountsByCode: vi.fn(async () => new Map([['1100', { id: 'receivables' }]])),
  postJournal: vi.fn(),
  reverseJournal: vi.fn(),
}));
const { tx } = vi.hoisted(() => ({
  tx: {
    salesInvoice: { findFirst: vi.fn(), update: vi.fn() },
    salesWriteOff: { create: vi.fn(async () => ({ id: 'write-off-1' })), findFirst: vi.fn(), update: vi.fn() },
    finAccount: { findFirst: vi.fn() },
    finArEntry: { update: vi.fn() },
    finJournal: { findFirst: vi.fn(async () => ({ id: 'journal-1' })) },
  },
}));

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    finAccount: { findMany: vi.fn() },
  },
}));
vi.mock('@/shared/db/erp', () => erp);
vi.mock('@/modules/finance/posting', () => posting);

import { db } from '@/shared/db/client';
import { prismaDecimals } from '@/test/decimals';
import { WriteOffService } from './write-offs';

const orgId = 'org-a';
const actorId = 'user-a';
const day = (date: string) => new Date(`${date}T00:00:00.000Z`);
const invoice = (changes: Record<string, unknown> = {}) => prismaDecimals({
  id: 'invoice-1', invoiceNumber: 'INV-000009', status: 'PARTIAL', issueDate: day('2026-12-01'), paidAt: null,
  total: 121, paidAmount: 100, creditedAmount: 0, writtenOffAmount: 0, ...changes,
});

describe('WriteOffService', () => {
  const service = new WriteOffService();
  const writeOff = (changes: Partial<Parameters<typeof service.create>[1]> = {}) =>
    service.create(orgId, { invoiceId: 'invoice-1', amount: 21, accountId: 'bad-debts', reason: 'Went out of business', ...changes }, actorId);

  beforeEach(() => {
    vi.clearAllMocks();
    tx.salesInvoice.findFirst.mockResolvedValue(invoice());
    tx.finAccount.findFirst.mockResolvedValue({ id: 'bad-debts', code: '6500', name: 'Bad debts' });
  });

  it('posts what is not paid as an expense against receivables, and settles the invoice', async () => {
    await writeOff();

    expect(tx.salesInvoice.findFirst).toHaveBeenCalledWith({ where: { id: 'invoice-1', orgId } });
    expect(tx.finAccount.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'bad-debts', orgId, type: 'EXPENSE', isActive: true },
    }));
    expect(posting.postJournal).toHaveBeenCalledWith(tx, {
      orgId,
      createdBy: actorId,
      date: day('2026-12-19'),
      description: 'Write off INV-000009',
      referenceType: 'SALES_WRITE_OFF',
      referenceId: 'write-off-1',
      lines: [
        { accountId: 'bad-debts', debit: 21, description: 'Receivable written off' },
        { accountId: 'receivables', credit: 21, description: 'Accounts receivable' },
      ],
    });
    expect(tx.salesInvoice.update).toHaveBeenCalledWith({
      where: { id: 'invoice-1' }, data: { writtenOffAmount: 21, status: 'WRITTEN_OFF', paidAt: null },
    });
    expect(tx.finArEntry.update).toHaveBeenCalledWith({ where: { invoiceId: 'invoice-1' }, data: { balance: { increment: -21 } } });
    expect(erp.writeAudit).toHaveBeenCalledWith(tx, expect.objectContaining({
      entityType: 'SalesInvoice', entityId: 'invoice-1', action: 'WRITE_OFF',
      newValues: { amount: 21, account: '6500 Bad debts', reason: 'Went out of business' },
    }));
  });

  it('leaves the rest to be paid when only a part is written off', async () => {
    await writeOff({ amount: 20.5 });

    expect(tx.salesInvoice.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { writtenOffAmount: 20.5, status: 'PARTIAL', paidAt: null },
    }));
  });

  it.each([
    ['more than is left to pay', { amount: 21.01 }, {}, 'Only 21.00 is left to pay on this invoice'],
    ['half a cent', { amount: 1.005 }, {}, 'The amount to write off cannot have more than 2 decimal places'],
    ['anything of a draft', {}, { status: 'DRAFT' }, 'This invoice has not been issued. Cancel the draft instead'],
    ['anything of a paid invoice', {}, { status: 'PAID', paidAmount: 121 }, 'Nothing is left to pay on this invoice'],
    ['anything of a cancelled invoice', {}, { status: 'CANCELLED' }, 'Nothing is left to pay on this invoice'],
    ['before the invoice', { date: day('2026-11-30') }, {}, 'The date cannot be before the date of the invoice, 2026-12-01'],
    ['an opening invoice before it was brought over', { date: day('2026-12-09') }, { openingDate: day('2026-12-10') }, 'The date cannot be before the cut-over date, 2026-12-10'],
  ])('does not write off %s', async (_what, input, changes, message) => {
    tx.salesInvoice.findFirst.mockResolvedValue(invoice(changes));

    await expect(writeOff(input)).rejects.toThrow(message);
    expect(tx.salesWriteOff.create).not.toHaveBeenCalled();
    expect(posting.postJournal).not.toHaveBeenCalled();
  });

  it('can be dated back to the cut-over date for an opening invoice', async () => {
    tx.salesInvoice.findFirst.mockResolvedValue(invoice({ openingDate: day('2026-12-10') }));
    await writeOff({ date: day('2026-12-10') });
    expect(posting.postJournal).toHaveBeenCalledWith(tx, expect.objectContaining({ date: day('2026-12-10') }));
  });

  it('needs an active expense account of the organization', async () => {
    tx.finAccount.findFirst.mockResolvedValue(null);
    await expect(writeOff()).rejects.toThrow('Choose an active expense account');

    vi.mocked(db.finAccount.findMany).mockResolvedValue([]);
    await service.accounts(orgId);
    expect(db.finAccount.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId, type: 'EXPENSE', isActive: true } }));
  });

  it('can be undone once, after which the amount is owed again', async () => {
    tx.salesWriteOff.findFirst.mockResolvedValue(prismaDecimals({
      id: 'write-off-1', amount: 21, date: day('2026-12-10'), cancelledOn: null, invoice: invoice({ status: 'WRITTEN_OFF', writtenOffAmount: 21 }),
    }));

    await service.undo(orgId, 'write-off-1', 'Paid after all', actorId);

    expect(posting.reverseJournal).toHaveBeenCalledWith(tx, orgId, 'journal-1', actorId, 'Write-off of INV-000009 undone');
    expect(tx.salesInvoice.update).toHaveBeenCalledWith({
      where: { id: 'invoice-1' }, data: { writtenOffAmount: 0, status: 'PARTIAL', paidAt: null },
    });
    expect(tx.finArEntry.update).toHaveBeenCalledWith({ where: { invoiceId: 'invoice-1' }, data: { balance: { increment: 21 } } });
    expect(tx.salesWriteOff.update).toHaveBeenCalledWith({
      where: { id: 'write-off-1' }, data: { cancelledOn: day('2026-12-19'), cancelledBy: actorId, cancellationReason: 'Paid after all' },
    });

    tx.salesWriteOff.findFirst.mockResolvedValue({ cancelledOn: day('2026-12-19') });
    await expect(service.undo(orgId, 'write-off-1', 'Again', actorId)).rejects.toThrow('This write-off has already been undone');
  });
});
