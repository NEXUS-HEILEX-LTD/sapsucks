import { beforeEach, describe, expect, it, vi } from 'vitest';

const helpers = vi.hoisted(() => ({
  assertAccounts: vi.fn(),
  businessDateFor: vi.fn(),
  nextDocumentNumber: vi.fn(),
  writeAudit: vi.fn(),
}));

vi.mock('@/shared/db/erp', () => helpers);

import { getAccountsByCode, postJournal, reverseJournal } from './posting';

function makeTx() {
  return {
    finAccount: { findMany: vi.fn() },
    finJournal: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  };
}

describe('finance posting engine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    helpers.nextDocumentNumber.mockResolvedValue('JE-000123');
    helpers.businessDateFor.mockResolvedValue(new Date('2026-11-17T00:00:00.000Z'));
  });

  it('resolves required active accounts inside the tenant', async () => {
    const tx = makeTx();
    tx.finAccount.findMany.mockResolvedValue([
      { id: 'cash', code: '1000' },
      { id: 'revenue', code: '4000' },
    ]);

    const accounts = await getAccountsByCode(tx as never, 'org-a', ['1000', '4000']);

    expect(tx.finAccount.findMany).toHaveBeenCalledWith({
      where: { orgId: 'org-a', code: { in: ['1000', '4000'] }, isActive: true },
    });
    expect(accounts.get('1000')).toMatchObject({ id: 'cash' });
  });

  it('fails fast when a required posting account is not configured', async () => {
    const tx = makeTx();
    tx.finAccount.findMany.mockResolvedValue([{ id: 'cash', code: '1000' }]);

    await expect(getAccountsByCode(tx as never, 'org-a', ['1000', '4000'])).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Required account 4000 is not configured',
    });
  });

  it('posts a balanced journal with canonical numbering, totals, and sequential lines', async () => {
    const tx = makeTx();
    tx.finJournal.create.mockResolvedValue({ id: 'journal-1', journalNumber: 'JE-000123' });

    await postJournal(tx as never, {
      orgId: 'org-a',
      createdBy: 'user-a',
      date: new Date('2026-08-27T00:00:00.000Z'),
      description: 'Invoice posting',
      lines: [
        { accountId: 'receivables', debit: 107.25 },
        { accountId: 'revenue', credit: 100 },
        { accountId: 'tax-payable', credit: 7.25 },
        { accountId: 'zero-line', debit: 0, credit: 0 },
      ],
    });

    expect(helpers.assertAccounts).toHaveBeenCalledWith(
      tx,
      'org-a',
      ['receivables', 'revenue', 'tax-payable']
    );
    expect(helpers.nextDocumentNumber).toHaveBeenCalledWith(tx, 'org-a', 'FIN_JOURNAL', 'JE');
    expect(tx.finJournal.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId: 'org-a',
        journalNumber: 'JE-000123',
        status: 'POSTED',
        totalDebits: 107.25,
        totalCredits: 107.25,
        postedAt: expect.any(Date),
        lines: {
          create: [
            expect.objectContaining({ lineNumber: 1, accountId: 'receivables', debit: 107.25, credit: 0 }),
            expect.objectContaining({ lineNumber: 2, accountId: 'revenue', debit: 0, credit: 100 }),
            expect.objectContaining({ lineNumber: 3, accountId: 'tax-payable', debit: 0, credit: 7.25 }),
          ],
        },
      }),
      include: { lines: { include: { account: true } } },
    });
    expect(helpers.writeAudit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'POST', entityId: 'journal-1' })
    );
  });

  it.each([
    [
      'unbalanced totals',
      [{ accountId: 'a', debit: 100 }, { accountId: 'b', credit: 99 }],
      'must balance',
    ],
    [
      'dual-sided line',
      [{ accountId: 'a', debit: 100, credit: 100 }, { accountId: 'b', credit: 100 }],
      'either a debit or a credit',
    ],
    [
      'negative amount',
      [{ accountId: 'a', debit: -100 }, { accountId: 'b', credit: 100 }],
      'cannot be negative',
    ],
  ])('rejects %s before persistence', async (_label, lines, message) => {
    const tx = makeTx();

    await expect(
      postJournal(tx as never, {
        orgId: 'org-a',
        createdBy: 'user-a',
        description: 'Invalid',
        lines,
      })
    ).rejects.toThrow(message as string);
    expect(tx.finJournal.create).not.toHaveBeenCalled();
  });

  it('normalizes every persisted journal line to currency precision before balancing', async () => {
    const tx = makeTx();
    tx.finJournal.create.mockResolvedValue({ id: 'journal-1', journalNumber: 'JE-000123' });

    await postJournal(tx as never, {
      orgId: 'org-a',
      createdBy: 'user-a',
      description: 'Precision normalization',
      lines: [
        { accountId: 'cash', debit: 0.014 },
        { accountId: 'revenue', credit: 0.006 },
      ],
    });

    expect(tx.finJournal.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalDebits: 0.01,
          totalCredits: 0.01,
          lines: {
            create: [
              expect.objectContaining({ accountId: 'cash', debit: 0.01 }),
              expect.objectContaining({ accountId: 'revenue', credit: 0.01 }),
            ],
          },
        }),
      }),
    );
  });

  it('balances journals with exact decimal totals', async () => {
    const tx = makeTx();
    tx.finJournal.create.mockResolvedValue({ id: 'journal-1', journalNumber: 'JE-000123' });

    await postJournal(tx as never, {
      orgId: 'org-a',
      createdBy: 'user-a',
      description: 'Exact totals',
      lines: [
        { accountId: 'cash', debit: 0.1 },
        { accountId: 'cash', debit: 0.2 },
        { accountId: 'revenue', credit: '0.3' },
      ],
    });

    const data = tx.finJournal.create.mock.calls[0][0].data;
    expect(data.totalDebits.toString()).toBe('0.3');
    expect(data.totalCredits.toString()).toBe('0.3');
  });

  it('rounds journal lines half away from zero before balancing', async () => {
    const tx = makeTx();
    tx.finJournal.create.mockResolvedValue({ id: 'journal-1', journalNumber: 'JE-000123' });

    await postJournal(tx as never, {
      orgId: 'org-a',
      createdBy: 'user-a',
      description: 'Half cents',
      lines: [
        { accountId: 'cash', debit: 10.075 },
        { accountId: 'revenue', credit: 10.08 },
      ],
    });

    const data = tx.finJournal.create.mock.calls[0][0].data;
    expect(data.lines.create[0].debit.toFixed(2)).toBe('10.08');
  });

  it('reverses a tenant-owned posted journal by swapping debits and credits', async () => {
    const tx = makeTx();
    tx.finJournal.findFirst.mockResolvedValue({
      id: 'journal-1',
      journalNumber: 'JE-000100',
      status: 'POSTED',
      lines: [
        { accountId: 'cash', debit: 100, credit: 0, description: 'Cash' },
        { accountId: 'revenue', debit: 0, credit: 100, description: 'Revenue' },
      ],
    });
    tx.finJournal.create.mockResolvedValue({ id: 'journal-2', journalNumber: 'JE-000123' });

    await reverseJournal(tx as never, 'org-a', 'journal-1', 'user-a', 'Duplicate');

    expect(tx.finJournal.findFirst).toHaveBeenCalledWith({
      where: { id: 'journal-1', orgId: 'org-a' },
      include: { lines: true },
    });
    expect(tx.finJournal.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        description: 'Reversal of JE-000100: Duplicate',
        referenceType: 'JOURNAL_REVERSAL',
        referenceId: 'journal-1',
        reversalOfId: 'journal-1',
        lines: {
          create: [
            expect.objectContaining({ accountId: 'cash', debit: 0, credit: 100 }),
            expect.objectContaining({ accountId: 'revenue', debit: 100, credit: 0 }),
          ],
        },
      }),
      include: { lines: { include: { account: true } } },
    });
    expect(tx.finJournal.update).toHaveBeenCalledWith({
      where: { id: 'journal-1' },
      data: { status: 'REVERSED', reversedAt: expect.any(Date) },
    });
  });

  it('does not reverse a draft or already reversed journal', async () => {
    const tx = makeTx();
    tx.finJournal.findFirst.mockResolvedValue({ id: 'journal-1', status: 'DRAFT', lines: [] });

    await expect(
      reverseJournal(tx as never, 'org-a', 'journal-1', 'user-a', 'Nope')
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(tx.finJournal.create).not.toHaveBeenCalled();
  });

  describe('reversal date', () => {
    const postedJournal = (date: string) => ({
      id: 'journal-1',
      journalNumber: 'JE-000100',
      status: 'POSTED',
      date: new Date(date),
      lines: [
        { accountId: 'ar', debit: 0, credit: 100, description: null },
        { accountId: 'cash', debit: 100, credit: 0, description: null },
      ],
    });

    it('dates the reversal of a future-dated journal on its own date, never before it', async () => {
      // A post-dated cheque dated 5 January 2027, stopped on 17 November 2026 (today).
      const tx = makeTx();
      tx.finJournal.findFirst.mockResolvedValue(postedJournal('2027-01-05T00:00:00.000Z'));
      tx.finJournal.create.mockResolvedValue({ id: 'journal-2' });

      await reverseJournal(tx as never, 'org-a', 'journal-1', 'user-a', 'Cheque stopped');

      expect(tx.finJournal.create.mock.calls[0][0].data.date).toEqual(new Date('2027-01-05T00:00:00.000Z'));
    });

    it('dates the reversal of an earlier journal today', async () => {
      const tx = makeTx();
      tx.finJournal.findFirst.mockResolvedValue(postedJournal('2026-08-27T00:00:00.000Z'));
      tx.finJournal.create.mockResolvedValue({ id: 'journal-2' });

      await reverseJournal(tx as never, 'org-a', 'journal-1', 'user-a', 'Duplicate');

      expect(tx.finJournal.create.mock.calls[0][0].data.date).toEqual(new Date('2026-11-17T00:00:00.000Z'));
    });
  });
});
