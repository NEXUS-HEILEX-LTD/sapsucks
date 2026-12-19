import { beforeEach, describe, expect, it, vi } from 'vitest';

const service = vi.hoisted(() => ({
  status: vi.fn(),
  draftsInPeriod: vi.fn(),
  history: vi.fn(),
  close: vi.fn(),
  reopen: vi.fn(),
}));

vi.mock('./service', () => ({
  BooksService: class {
    status = service.status;
    draftsInPeriod = service.draftsInPeriod;
    history = service.history;
    close = service.close;
    reopen = service.reopen;
  },
}));

import { createCallerFactory } from '@/server/trpc/trpc';
import { booksRouter } from './router';

const through = new Date('2026-10-31T00:00:00.000Z');

describe('books router', () => {
  const as = (role: string) => createCallerFactory(booksRouter)({
    user: { id: 'user-1', email: 'user@example.com', orgId: 'org-1', role, permissions: [] },
  });

  beforeEach(() => vi.clearAllMocks());

  it('lets an accountant close the books, but not move the lock back or remove it', async () => {
    await as('ACCOUNTANT').close({ through });
    expect(service.close).toHaveBeenCalledWith('org-1', 'user-1', through);

    await expect(as('ACCOUNTANT').reopen({ through })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(as('ACCOUNTANT').reopen({ through: null })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(service.reopen).not.toHaveBeenCalled();
  });

  it.each(['ADMIN', 'OWNER'])('lets %s close and reopen the books', async (role) => {
    await as(role).close({ through });
    await as(role).reopen({ through: null });

    expect(service.close).toHaveBeenCalledTimes(1);
    expect(service.reopen).toHaveBeenCalledWith('org-1', 'user-1', null);
  });

  it('shows the lock and its history to readers of finance data only', async () => {
    await as('VIEWER').status();
    await as('VIEWER').history({});
    await as('VIEWER').draftsInPeriod({ through });
    expect(service.history).toHaveBeenCalledWith('org-1', { page: 1, pageSize: 20 });
    await expect(as('VIEWER').close({ through })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(as('SALES_REP').status()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(as('SALES_REP').history({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
