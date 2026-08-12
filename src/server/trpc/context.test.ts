import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { createContext } from './context';
import { signAccessToken } from '@/core/auth/jwt';

describe('createContext', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns null user when no authorization header', async () => {
    const req = new NextRequest('http://localhost:8877/api/trpc/test');

    const ctx = await createContext(req);

    expect(ctx.user).toBeNull();
  });

  it('returns null user when authorization header is empty', async () => {
    const req = new NextRequest('http://localhost:8877/api/trpc/test', {
      headers: { authorization: '' },
    });

    const ctx = await createContext(req);

    expect(ctx.user).toBeNull();
  });

  it('returns null user when token is invalid', async () => {
    const req = new NextRequest('http://localhost:8877/api/trpc/test', {
      headers: { authorization: 'Bearer invalid-token' },
    });

    const ctx = await createContext(req);

    expect(ctx.user).toBeNull();
  });

  it('returns user when token is valid', async () => {
    const token = signAccessToken({
      sub: 'user-123',
      email: 'test@example.com',
      orgId: 'org-456',
      role: 'ADMIN',
      permissions: ['sales.*'],
    });

    const req = new NextRequest('http://localhost:8877/api/trpc/test', {
      headers: { authorization: `Bearer ${token}` },
    });

    const ctx = await createContext(req);

    expect(ctx.user).not.toBeNull();
    expect(ctx.user?.id).toBe('user-123');
    expect(ctx.user?.email).toBe('test@example.com');
    expect(ctx.user?.orgId).toBe('org-456');
    expect(ctx.user?.role).toBe('ADMIN');
    expect(ctx.user?.permissions).toEqual(['sales.*']);
  });

  it('extracts user correctly from Bearer token format', async () => {
    const token = signAccessToken({
      sub: 'user-789',
      email: 'other@example.com',
      orgId: 'org-abc',
      role: 'VIEWER',
      permissions: ['*.read'],
    });

    const req = new NextRequest('http://localhost:8877/api/trpc/test', {
      headers: { authorization: `Bearer ${token}` },
    });

    const ctx = await createContext(req);

    expect(ctx.user?.id).toBe('user-789');
    expect(ctx.user?.email).toBe('other@example.com');
  });
});
