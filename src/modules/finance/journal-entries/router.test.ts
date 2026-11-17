import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ update: vi.fn(), delete: vi.fn() }));

vi.mock('./service', () => ({
  JournalEntryService: class {
    update = mocks.update;
    delete = mocks.delete;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('journalEntriesRouter draft editing', () => {
  const createCaller = createCallerFactory(appRouter);
  const accountant = {
    id: 'user-1',
    email: 'accountant@example.com',
    orgId: 'org-1',
    role: 'ACCOUNTANT',
    permissions: ['finance.*'],
  };

  beforeEach(() => vi.clearAllMocks());

  it('passes draft edits to the service with the acting user', async () => {
    mocks.update.mockResolvedValue({ id: 'journal-1' });

    await createCaller({ user: accountant }).finance.journalEntries.update({
      id: 'journal-1',
      description: 'Corrected',
      lines: [
        { accountId: 'cash', debit: 10, credit: 0 },
        { accountId: 'equity', debit: 0, credit: 10 },
      ],
    });

    expect(mocks.update).toHaveBeenCalledWith('org-1', 'journal-1', 'user-1', {
      description: 'Corrected',
      lines: [
        { accountId: 'cash', debit: 10, credit: 0 },
        { accountId: 'equity', debit: 0, credit: 10 },
      ],
    });
  });

  it('validates replacement lines like new journals', async () => {
    await expect(createCaller({ user: accountant }).finance.journalEntries.update({
      id: 'journal-1',
      lines: [
        { accountId: 'cash', debit: 10, credit: 10 },
        { accountId: 'equity', debit: 0, credit: 10 },
      ],
    })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('requires journal update and delete permissions', async () => {
    const viewer = { ...accountant, role: 'VIEWER', permissions: ['*.read'] };

    await expect(createCaller({ user: viewer }).finance.journalEntries.delete({ id: 'journal-1' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(createCaller({ user: viewer }).finance.journalEntries.update({ id: 'journal-1', description: 'x' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });

    mocks.delete.mockResolvedValue(undefined);
    await expect(createCaller({ user: accountant }).finance.journalEntries.delete({ id: 'journal-1' }))
      .resolves.toEqual({ success: true });
    expect(mocks.delete).toHaveBeenCalledWith('org-1', 'journal-1', 'user-1');
  });
});
