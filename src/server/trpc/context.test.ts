import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { signAccessToken } from '@/core/auth/jwt';
import { db } from '@/shared/db/client';
import { createContext } from './context';

vi.mock('@/shared/db/client', () => ({
  db: { refreshToken: { findFirst: vi.fn() } },
}));

describe('createContext', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns an anonymous request context without querying the database', async () => {
    const req = new NextRequest('http://localhost:8877/api/trpc/test');
    const ctx = await createContext(req);

    expect(ctx.user).toBeNull();
    expect(ctx.requestId).toBeTruthy();
    expect(db.refreshToken.findFirst).not.toHaveBeenCalled();
  });

  it('strictly rejects malformed authorization schemes', async () => {
    const token = signAccessToken({ sub: 'user-1', sid: 'family-1' });
    const req = new NextRequest('http://localhost:8877/api/trpc/test', {
      headers: { authorization: `bearer ${token}` },
    });

    expect((await createContext(req)).user).toBeNull();
    expect(db.refreshToken.findFirst).not.toHaveBeenCalled();
  });

  it('loads current user authority from a live database session', async () => {
    vi.mocked(db.refreshToken.findFirst).mockResolvedValue({
      user: {
        id: 'user-1',
        email: 'current@example.com',
        name: 'Current User',
        orgId: 'org-current',
        role: 'VIEWER',
        permissions: ['sales.orders.create'],
        mustChangePassword: true,
      },
    } as any);
    const token = signAccessToken({ sub: 'user-1', sid: 'family-1' });
    const req = new NextRequest('http://localhost:8877/api/trpc/test', {
      headers: {
        authorization: `Bearer ${token}`,
        'x-request-id': 'request_12345678',
      },
    });

    const ctx = await createContext(req);

    expect(db.refreshToken.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        family: 'family-1',
        revokedAt: null,
        expiresAt: { gt: expect.any(Date) },
        user: { is: { isActive: true, deletedAt: null, org: { is: { closedAt: null } } } },
      },
      select: {
        user: {
          select: {
            id: true,
            email: true,
            name: true,
            orgId: true,
            permissions: true,
            role: true,
            mustChangePassword: true,
          },
        },
      },
    });
    expect(ctx.user).toEqual({
      id: 'user-1',
      email: 'current@example.com',
      name: 'Current User',
      orgId: 'org-current',
      role: 'VIEWER',
      permissions: ['*.read', 'sales.orders.create'],
      mustChangePassword: true,
    });
    expect(ctx.requestId).toBe('request_12345678');
  });

  it('rejects an otherwise valid JWT after its session family is revoked', async () => {
    vi.mocked(db.refreshToken.findFirst).mockResolvedValue(null);
    const token = signAccessToken({ sub: 'user-1', sid: 'revoked-family' });
    const req = new NextRequest('http://localhost:8877/api/trpc/test', {
      headers: { authorization: `Bearer ${token}` },
    });

    expect((await createContext(req)).user).toBeNull();
  });

  it('reads the refresh secret and the known accounts from HttpOnly cookies', async () => {
    const req = new NextRequest('http://localhost:8877/api/trpc/test', {
      headers: { cookie: 'sapsucks-refresh=opaque-secret; sapsucks-device=one.digest~two.digest' },
    });

    expect(await createContext(req)).toMatchObject({
      refreshToken: 'opaque-secret',
      deviceToken: 'one.digest~two.digest',
    });
  });
});
