import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const helpers = vi.hoisted(() => ({
  assertAccounts: vi.fn(),
  businessDateFor: vi.fn(),
  nextDocumentNumber: vi.fn(),
  nextDocumentNumbers: vi.fn(),
  writeAudit: vi.fn(),
  writeAudits: vi.fn(),
}));

vi.mock('@/shared/db/erp', () => helpers);

import { getAccountsByCode, postJournal, postJournals, reverseJournal, reverseJournals } from './posting';

function makeTx(lockedThrough: string | null = null) {
  return {
    finAccount: { findMany: vi.fn() },
    finJournal: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    $queryRaw: vi.fn(async () => [
      { lockedThrough: lockedThrough && new Date(`${lockedThrough}T00:00:00.000Z`) },
    ]),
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
      ['receivables', 'revenue', 'tax-payable'],
      { allowInactive: false }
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

  describe('locked books', () => {
    // Today is 17 November 2026.
    const lines = [{ accountId: 'cash', debit: 10 }, { accountId: 'revenue', credit: 10 }];
    const post = (tx: ReturnType<typeof makeTx>, input: { date?: Date; status?: 'DRAFT'; lockedRemedy?: string }) =>
      postJournal(tx as never, { orgId: 'org-a', createdBy: 'user-a', description: 'Posting', lines, ...input });

    it.each([
      ['2026-10-31T00:00:00.000Z', '2026-10-31'],
      ['2026-09-30T00:00:00.000Z', '2026-09-30'],
      // The time of day does not matter: journals are dated by calendar day.
      ['2026-10-31T23:59:59.999Z', '2026-10-31'],
    ])('refuses to post at %s when the books are locked through 31 October', async (date, day) => {
      const tx = makeTx('2026-10-31');

      await expect(post(tx, { date: new Date(date) })).rejects.toMatchObject({
        code: 'CONFLICT',
        message: `The books are locked through 2026-10-31, so nothing can be posted on ${day}. ` +
          'Use a later date, or ask an administrator to reopen the period.',
      });
      expect(tx.finJournal.create).not.toHaveBeenCalled();
      expect(helpers.nextDocumentNumber).not.toHaveBeenCalled();
    });

    it('posts from the day after the lock, and on any date without one', async () => {
      for (const [lockedThrough, date] of [['2026-10-31', '2026-11-01'], [null, '2001-01-01']] as const) {
        const tx = makeTx(lockedThrough);
        tx.finJournal.create.mockResolvedValue({ id: 'journal-1' });

        await post(tx, { date: new Date(`${date}T00:00:00.000Z`) });

        expect(tx.finJournal.create).toHaveBeenCalledTimes(1);
      }
    });

    it('holds the lock date of the tenant until the posting commits', async () => {
      const tx = makeTx('2026-10-31');
      tx.finJournal.create.mockResolvedValue({ id: 'journal-1' });

      await post(tx, {});

      const [query] = tx.$queryRaw.mock.calls[0] as unknown as [{ sql: string; values: unknown[] }];
      expect(query.sql).toMatch(/FROM "organizations" WHERE "id" = \? FOR KEY SHARE/);
      expect(query.values).toEqual(['org-a']);
      expect(tx.$queryRaw.mock.invocationCallOrder[0])
        .toBeLessThan(tx.finJournal.create.mock.invocationCallOrder[0]);
    });

    it('checks postings without a date against today, and says when to try again', async () => {
      const tx = makeTx('2026-11-17');

      await expect(post(tx, { lockedRemedy: 'Change the date' })).rejects.toThrow(
        'The books are locked through 2026-11-17, so nothing can be posted on 2026-11-17. ' +
          'Try again tomorrow, or ask an administrator to reopen the period.'
      );
      expect(tx.finJournal.create).not.toHaveBeenCalled();
    });

    it('tells the user what the workflow offers when the date cannot simply be changed', async () => {
      await expect(post(makeTx('2026-10-31'), {
        date: new Date('2026-10-02T00:00:00.000Z'),
        lockedRemedy: 'Cancel this draft',
      })).rejects.toThrow('Cancel this draft, or ask an administrator to reopen the period.');
    });

    it('saves a draft with any date: drafts are checked when they are posted', async () => {
      const tx = makeTx('2026-10-31');
      tx.finJournal.create.mockResolvedValue({ id: 'journal-1' });

      await post(tx, { date: new Date('2026-10-02T00:00:00.000Z'), status: 'DRAFT' });

      expect(tx.finJournal.create).toHaveBeenCalledTimes(1);
    });

    const original = {
      id: 'journal-1',
      journalNumber: 'JE-000100',
      status: 'POSTED',
      date: new Date('2026-10-02T00:00:00.000Z'),
      lines: [
        { accountId: 'cash', debit: 10, credit: 0, description: null },
        { accountId: 'revenue', debit: 0, credit: 10, description: null },
      ],
    };

    it('reverses a journal of a locked month today', async () => {
      const tx = makeTx('2026-10-31');
      tx.finJournal.findFirst.mockResolvedValue(original);
      tx.finJournal.create.mockResolvedValue({ id: 'journal-2' });

      await reverseJournal(tx as never, 'org-a', 'journal-1', 'user-a', 'Duplicate');

      expect(tx.finJournal.create.mock.calls[0][0].data.date).toEqual(new Date('2026-11-17T00:00:00.000Z'));
      expect(tx.finJournal.update).toHaveBeenCalledTimes(1);
    });

    it('refuses to reverse while today is locked', async () => {
      const tx = makeTx('2026-11-17');
      tx.finJournal.findFirst.mockResolvedValue(original);

      await expect(reverseJournal(tx as never, 'org-a', 'journal-1', 'user-a', 'Duplicate'))
        .rejects.toThrow('The books are locked through 2026-11-17');
      expect(tx.finJournal.update).not.toHaveBeenCalled();
    });
  });

  describe('many journals at once', () => {
    const CUT_OVER = new Date('2026-10-31T00:00:00.000Z');

    function makeBulkTx(lockedThrough: string | null = null) {
      const base = makeTx(lockedThrough);
      return {
        ...base,
        finJournal: {
          ...base.finJournal,
          findMany: vi.fn(),
          updateMany: vi.fn(),
          // The database returns the rows in an order of its own.
          createManyAndReturn: vi.fn(async ({ data }: { data: Array<{ journalNumber: string }> }) =>
            data.map(({ journalNumber }) => ({ id: `id-of-${journalNumber}`, journalNumber })).reverse()),
        },
        finJournalLine: { createMany: vi.fn() },
      };
    }
    const opening = (amount: number, referenceId: string) => ({
      description: `Opening balance ${referenceId}`,
      referenceType: 'OPENING_INVOICE',
      referenceId,
      lines: [{ accountId: 'receivables', debit: amount, description: 'Accounts receivable' }, { accountId: 'opening', credit: amount }],
    });
    const post = (tx: ReturnType<typeof makeBulkTx>, journals: Parameters<typeof postJournals>[1]['journals'], lockedRemedy?: string) =>
      postJournals(tx as never, { orgId: 'org-a', createdBy: 'user-a', date: CUT_OVER, lockedRemedy, journals });

    beforeEach(() => helpers.nextDocumentNumbers.mockResolvedValue(['JE-000007', 'JE-000008']));

    it('gives each journal its own number, totals, lines and audit event', async () => {
      const tx = makeBulkTx();

      await post(tx, [opening(10.005, 'a'), opening(20, 'b')]);

      expect(helpers.nextDocumentNumbers).toHaveBeenCalledWith(tx, 'org-a', 'FIN_JOURNAL', 'JE', 2);
      expect(tx.finJournal.createManyAndReturn.mock.calls[0][0].data).toEqual([
        expect.objectContaining({ journalNumber: 'JE-000007', referenceId: 'a', status: 'POSTED', date: CUT_OVER, totalDebits: 10.01, totalCredits: 10.01 }),
        expect.objectContaining({ journalNumber: 'JE-000008', referenceId: 'b', totalDebits: 20, totalCredits: 20 }),
      ]);
      expect(tx.finJournalLine.createMany).toHaveBeenCalledWith({
        data: [
          { journalId: 'id-of-JE-000007', lineNumber: 1, accountId: 'receivables', debit: 10.01, credit: 0, description: 'Accounts receivable' },
          { journalId: 'id-of-JE-000007', lineNumber: 2, accountId: 'opening', debit: 0, credit: 10.01, description: undefined },
          { journalId: 'id-of-JE-000008', lineNumber: 1, accountId: 'receivables', debit: 20, credit: 0, description: 'Accounts receivable' },
          { journalId: 'id-of-JE-000008', lineNumber: 2, accountId: 'opening', debit: 0, credit: 20, description: undefined },
        ],
      });
      expect(helpers.writeAudits).toHaveBeenCalledWith(tx, [
        expect.objectContaining({ action: 'POST', entityId: 'id-of-JE-000007' }),
        expect.objectContaining({ action: 'POST', entityId: 'id-of-JE-000008' }),
      ]);
    });

    it('posts none of them when one does not balance or the day is closed', async () => {
      const unbalanced = { ...opening(10, 'b'), lines: [{ accountId: 'receivables', debit: 10 }, { accountId: 'opening', credit: 9 }] };
      const open = makeBulkTx();
      await expect(post(open, [opening(10, 'a'), unbalanced])).rejects.toThrow('must balance');
      expect(open.finJournal.createManyAndReturn).not.toHaveBeenCalled();

      const closed = makeBulkTx('2026-10-31');
      await expect(post(closed, [opening(10, 'a')], 'Wait')).rejects.toThrow(
        'nothing can be posted on 2026-10-31. Wait, or ask an administrator to reopen the period.'
      );
      expect(closed.finJournal.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('does nothing when there is nothing to post', async () => {
      const tx = makeBulkTx();
      await post(tx, []);
      expect(tx.$queryRaw).not.toHaveBeenCalled();
      expect(helpers.nextDocumentNumbers).not.toHaveBeenCalled();
    });

    it('reverses many on the given day, linked to their originals, or none of them', async () => {
      const tx = makeBulkTx();
      tx.finJournal.findMany.mockResolvedValue(['a', 'b'].map((id, index) => ({
        id,
        journalNumber: `JE-00000${index + 1}`,
        lines: [
          { accountId: 'receivables', debit: 10, credit: 0, description: 'Accounts receivable' },
          { accountId: 'opening', debit: 0, credit: 10, description: null },
        ],
      })));
      const reverse = (journalIds: string[]) =>
        reverseJournals(tx as never, { orgId: 'org-a', createdBy: 'user-a', journalIds, date: CUT_OVER, reason: 'Mistake' });

      await reverse(['a', 'b']);

      expect(tx.finJournal.createManyAndReturn.mock.calls[0][0].data).toEqual(['a', 'b'].map((id, index) => expect.objectContaining({
        date: CUT_OVER,
        description: `Reversal of JE-00000${index + 1}: Mistake`,
        referenceType: 'JOURNAL_REVERSAL',
        referenceId: id,
        reversalOfId: id,
      })));
      expect(tx.finJournalLine.createMany.mock.calls[0][0].data.slice(0, 2)).toEqual([
        expect.objectContaining({ accountId: 'receivables', debit: 0, credit: 10 }),
        expect.objectContaining({ accountId: 'opening', debit: 10, credit: 0 }),
      ]);
      expect(tx.finJournal.updateMany).toHaveBeenCalledWith({
        where: { orgId: 'org-a', id: { in: ['a', 'b'] } },
        data: { status: 'REVERSED', reversedAt: expect.any(Date) },
      });

      // One of these is not posted (any more), so it is not found.
      await expect(reverse(['a', 'b', 'c'])).rejects.toMatchObject({ code: 'CONFLICT', message: 'Only posted journals can be reversed' });
      expect(tx.finJournal.updateMany).toHaveBeenCalledTimes(1);
    });
  });

  describe('inactive accounts', () => {
    /** A transaction whose accounts are filtered like the database would filter them. */
    function txWithAccounts(accounts: Array<{ id: string; code: string; name: string; isActive: boolean }>) {
      const matching = ({ where }: { where: { id: { in: string[] }; orgId: string; isActive?: boolean } }) =>
        accounts.filter((account) =>
          where.orgId === 'org-a' &&
          where.id.in.includes(account.id) &&
          (where.isActive === undefined || account.isActive === where.isActive));
      return {
        ...makeTx(),
        finAccount: {
          findMany: vi.fn(async (args: Parameters<typeof matching>[0]) => matching(args)),
          count: vi.fn(async (args: Parameters<typeof matching>[0]) => matching(args).length),
        },
      };
    }
    const accounts = [
      { id: 'cash', code: '1000', name: 'Cash', isActive: true },
      { id: 'old-bank', code: '1010', name: 'Old Bank', isActive: false },
    ];

    beforeEach(async () => {
      const actual = await vi.importActual<typeof import('@/shared/db/erp')>('@/shared/db/erp');
      helpers.assertAccounts.mockImplementation(actual.assertAccounts);
    });
    afterEach(() => helpers.assertAccounts.mockReset());

    it('reports an inactive account as inactive, by name, not as foreign', async () => {
      const tx = txWithAccounts(accounts);

      await expect(postJournal(tx as never, {
        orgId: 'org-a',
        createdBy: 'user-a',
        description: 'Transfer',
        lines: [{ accountId: 'old-bank', debit: 10 }, { accountId: 'cash', credit: 10 }],
      })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Account 1010 Old Bank is inactive' });
      expect(tx.finJournal.create).not.toHaveBeenCalled();
    });

    it('still refuses an account of another organization', async () => {
      const tx = txWithAccounts(accounts);

      await expect(postJournal(tx as never, {
        orgId: 'org-a',
        createdBy: 'user-a',
        description: 'Transfer',
        lines: [{ accountId: 'foreign', debit: 10 }, { accountId: 'old-bank', credit: 10 }],
      })).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'One or more accounts do not belong to this organization' });
    });

    it('reverses a journal whose account was deactivated after it was posted', async () => {
      const tx = txWithAccounts(accounts);
      tx.finJournal.findFirst.mockResolvedValue({
        id: 'payment-journal',
        journalNumber: 'JE-000100',
        status: 'POSTED',
        date: new Date('2026-11-02T00:00:00.000Z'),
        lines: [
          { accountId: 'old-bank', debit: 100, credit: 0, description: 'Cash received' },
          { accountId: 'cash', debit: 0, credit: 100, description: 'Other side' },
        ],
      });
      tx.finJournal.create.mockResolvedValue({ id: 'reversal' });

      await reverseJournal(tx as never, 'org-a', 'payment-journal', 'user-a', 'Chargeback');

      expect(tx.finJournal.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          reversalOfId: 'payment-journal',
          lines: {
            create: [
              expect.objectContaining({ accountId: 'old-bank', debit: 0, credit: 100 }),
              expect.objectContaining({ accountId: 'cash', debit: 100, credit: 0 }),
            ],
          },
        }),
      }));
      expect(tx.finJournal.update).toHaveBeenCalledWith({
        where: { id: 'payment-journal' },
        data: { status: 'REVERSED', reversedAt: expect.any(Date) },
      });
    });
  });
});
