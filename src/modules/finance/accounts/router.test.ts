import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ update: vi.fn() }));

vi.mock('./service', () => ({
  AccountService: class {
    update = mocks.update;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('accountsRouter.update', () => {
  const createCaller = createCallerFactory(appRouter);
  const accountant = {
    id: 'user-1',
    email: 'accountant@example.com',
    orgId: 'org-1',
    role: 'ACCOUNTANT',
    permissions: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.update.mockResolvedValue({ id: 'account-1' });
  });

  it('passes null through to clear an emptied parent and description', async () => {
    await createCaller({ user: accountant }).finance.accounts.update({
      id: 'account-1',
      parentId: null,
      description: null,
    });

    expect(mocks.update).toHaveBeenCalledWith('org-1', 'account-1', { parentId: null, description: null }, 'user-1');
  });

  it('leaves out fields that were not sent, so they stay unchanged', async () => {
    await createCaller({ user: accountant }).finance.accounts.update({ id: 'account-1', name: 'Operating Cash' });

    expect(mocks.update).toHaveBeenCalledWith('org-1', 'account-1', { name: 'Operating Cash' }, 'user-1');
  });
});
