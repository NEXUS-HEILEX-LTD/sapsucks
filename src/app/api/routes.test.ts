import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: { refreshToken: { findFirst: vi.fn() }, user: { findFirst: vi.fn() } },
}));

import { signAccessToken } from '@/core/auth/jwt';
import { db } from '@/shared/db/client';
import { GET as health } from './health/route';
import { GET as ready } from './ready/route';
import { GET as trpc } from './trpc/[trpc]/route';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function request(path: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://localhost:8877${path}`, { headers });
}

describe('API routes', () => {
  let logged: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.mocked(db.user.findFirst).mockReset().mockResolvedValue(null);
    vi.mocked(db.refreshToken.findFirst).mockReset();
    logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    ['/api/health', health],
    ['/api/ready', ready],
    ['/api/trpc/auth.me', trpc],
  ])('%s returns the id it was given, or a new one', async (path, get) => {
    const given = await get(request(path, { 'x-request-id': 'proxy-request-0001' }));
    expect(given.headers.get('x-request-id')).toBe('proxy-request-0001');

    const generated = await get(request(path));
    expect(generated.headers.get('x-request-id')).toMatch(UUID);
  });

  it('names the failed readiness check in the response and the log', async () => {
    vi.mocked(db.user.findFirst).mockRejectedValue(new Error('connection refused'));

    const response = await ready(request('/api/ready'));

    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('5');
    const requestId = response.headers.get('x-request-id');
    expect(requestId).toMatch(UUID);
    expect(JSON.parse(String(logged.mock.calls[0][0]))).toMatchObject({ event: 'readiness.failed', requestId });
  });

  it('is not ready while a setting is invalid', async () => {
    vi.stubEnv('REGISTRATION_MODE', 'sometimes');

    const response = await ready(request('/api/ready'));

    expect(response.status).toBe(503);
    expect(String(logged.mock.calls[0][0])).toContain('REGISTRATION_MODE must be open, invite or closed');
  });

  it('names a request that crashed in the header, the body and the log', async () => {
    vi.mocked(db.refreshToken.findFirst).mockRejectedValue(new Error('connection refused'));
    const authorization = `Bearer ${signAccessToken({ sub: 'user-1', sid: 'family-1' })}`;

    // An id that is not one is replaced rather than repeated.
    const response = await trpc(request('/api/trpc/auth.me', { authorization, 'x-request-id': '<script>' }));

    expect(response.status).toBe(500);
    const requestId = response.headers.get('x-request-id');
    expect(requestId).toMatch(UUID);
    expect(await response.json()).toEqual({ error: 'Internal server error', requestId });
    expect(JSON.parse(String(logged.mock.calls[0][0]))).toMatchObject({ event: 'http.request_crashed', requestId });
  });
});
