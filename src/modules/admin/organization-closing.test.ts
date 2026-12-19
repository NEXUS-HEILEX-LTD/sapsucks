import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn(),
    user: { findFirst: vi.fn() },
    organization: { findUnique: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
    refreshToken: { updateMany: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));
vi.mock('@/core/auth/password', () => ({
  generateTemporaryPassword: vi.fn(),
  hashPassword: vi.fn(),
  passwordStrengthError: vi.fn(),
  verifyPassword: vi.fn(),
}));

import { verifyPassword } from '@/core/auth/password';
import { resetRateLimitsForTests } from '@/core/security/rate-limit';
import { createCallerFactory, type Context } from '@/server/trpc/trpc';
import { db } from '@/shared/db/client';
import { adminRouter } from './router';

function context(role = 'OWNER'): Context {
  return {
    user: { id: 'user-1', email: 'owner@example.com', orgId: 'org-1', role, permissions: ['*'] },
    clientIp: '192.0.2.7',
    userAgent: 'Owner browser',
    responseHeaders: new Headers(),
  };
}
const close = (ctx: Context, input: object = {}) => createCallerFactory(adminRouter)(ctx).organization.close({
  currentPassword: 'my password',
  organizationName: 'Café Süd',
  ...input,
});

describe('closing an organization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitsForTests();
    vi.mocked(db.$transaction).mockImplementation((async (run: any) => run(db)) as any);
    vi.mocked(db.user.findFirst).mockResolvedValue({ passwordHash: 'hash', org: { name: 'Café Süd' } } as any);
    vi.mocked(db.organization.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(db.refreshToken.updateMany).mockResolvedValue({ count: 3 });
    vi.mocked(verifyPassword).mockResolvedValue(true);
  });

  it('closes it, ends every session and records who did it', async () => {
    const ctx = context();

    await expect(close(ctx)).resolves.toEqual({ success: true });

    expect(db.organization.updateMany).toHaveBeenCalledWith({
      where: { id: 'org-1', closedAt: null },
      data: { closedAt: expect.any(Date) },
    });
    expect(db.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { user: { orgId: 'org-1' }, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId: 'org-1',
        userId: 'user-1',
        entityType: 'Organization',
        action: 'CLOSE',
        newValues: { closedAt: expect.any(String), sessionsRevoked: 3 },
        ipAddress: '192.0.2.7',
        userAgent: 'Owner browser',
      }),
    });
    expect(ctx.responseHeaders?.get('set-cookie')).toContain('Max-Age=0');
  });

  it('accepts the name with spaces around it and accents typed another way', async () => {
    await expect(close(context(), { organizationName: ` ${'Café Süd'.normalize('NFD')} ` })).resolves.toEqual({ success: true });
  });

  it.each([
    ['another name', { organizationName: 'café süd' }, true, 'type the name exactly like this: Café Süd'],
    ['a wrong password', {}, false, 'Current password is incorrect'],
  ])('changes nothing with %s', async (_mistake, input, passwordMatches, message) => {
    vi.mocked(verifyPassword).mockResolvedValue(passwordMatches);

    await expect(close(context(), input)).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining(message) });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('is for owners only, whatever permissions someone else has', async () => {
    vi.mocked(db.user.findFirst).mockResolvedValue(null);

    await expect(close(context('ADMIN'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'user-1', orgId: 'org-1', role: 'OWNER', isActive: true, deletedAt: null },
    }));
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('limits guesses at the password', async () => {
    vi.mocked(verifyPassword).mockResolvedValue(false);
    for (let guess = 0; guess < 10; guess += 1) {
      await expect(close(context())).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    await expect(close(context())).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });
});
