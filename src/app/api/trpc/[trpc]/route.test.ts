import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({ db: { user: { findUnique: vi.fn() } } }));

import { resetRateLimitsForTests } from '@/core/security/rate-limit';
import { MAX_BATCH_SIZE } from '@/lib/trpc/batch-size';
import { db } from '@/shared/db/client';
import { POST } from './route';

const credentials = { email: 'owner@example.com', password: 'a guess' };

/** A batch request: one call per path, each with the credentials as input. */
function batch(...paths: string[]): NextRequest {
  return new NextRequest(`http://localhost:8877/api/trpc/${paths.join(',')}?batch=1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(Object.fromEntries(paths.map((_path, index) => [index, { json: credentials }]))),
  });
}

describe('POST /api/trpc', () => {
  beforeEach(() => {
    resetRateLimitsForTests();
    vi.mocked(db.user.findUnique).mockReset().mockResolvedValue(null);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('answers a sign-in attempt sent on its own', async () => {
    const response = await POST(batch('auth.login'));

    expect(response.status).toBe(401);
    expect(db.user.findUnique).toHaveBeenCalledTimes(1);
  });

  it.each([
    [['auth.login', 'auth.login']],
    [['auth.logout', 'auth.login']],
    [['auth.recoverOwner', 'auth.logout']],
    [['auth.logout', 'auth.register']],
  ])('refuses the batch %j without looking anything up', async (paths) => {
    const response = await POST(batch(...paths));

    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('each need their own request');
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it('accepts only as many calls in one request as the browser sends', async () => {
    const statusOf = async (calls: number) => (await POST(batch(...Array(calls).fill('auth.logout')))).status;

    expect(await statusOf(MAX_BATCH_SIZE)).toBe(200);
    expect(await statusOf(MAX_BATCH_SIZE + 1)).toBe(400);
  });
});
