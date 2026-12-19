import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: {
    refreshToken: { findFirst: vi.fn() },
    organization: { findUniqueOrThrow: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));
vi.mock('@/modules/admin/organization-export', () => ({ exportOrganization: vi.fn() }));

import { signAccessToken } from '@/core/auth/jwt';
import { resetRateLimitsForTests } from '@/core/security/rate-limit';
import { exportOrganization } from '@/modules/admin/organization-export';
import { db } from '@/shared/db/client';
import { POST } from './route';

type Write = (text: string) => Promise<void>;

/** Signs in as a user of the organization, with the given role. */
function signedIn(orgId = 'org-1', overrides: object = {}): NextRequest {
  vi.mocked(db.refreshToken.findFirst).mockResolvedValue({
    user: {
      id: 'user-1', email: 'owner@example.com', name: 'Owner', orgId, role: 'OWNER', permissions: [],
      mustChangePassword: false, ...overrides,
    },
  } as any);
  return request({ authorization: `Bearer ${signAccessToken({ sub: 'user-1', sid: 'family-1' })}` });
}

function request(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://localhost:8877/api/organization/export', { method: 'POST', headers });
}

let exports: Array<{ orgId: string; write: Write; finish: () => void; fail: (error: unknown) => void }>;

describe('POST /api/organization/export', () => {
  beforeEach(() => {
    resetRateLimitsForTests();
    vi.mocked(db.refreshToken.findFirst).mockReset().mockResolvedValue(null);
    vi.mocked(db.organization.findUniqueOrThrow).mockReset().mockResolvedValue({ slug: 'acme' } as any);
    vi.mocked(db.auditLog.create).mockReset();
    // Every export runs until its test, or afterEach, finishes it.
    exports = [];
    vi.mocked(exportOrganization).mockReset().mockImplementation((orgId, write) =>
      new Promise<void>((resolve, reject) => { exports.push({ orgId, write, finish: resolve, fail: reject }); }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    exports.forEach((running) => running.finish());
    await new Promise((resolve) => setTimeout(resolve, 5));
    vi.restoreAllMocks();
  });

  it.each([
    ['nobody', () => request(), 401],
    ['an administrator', () => signedIn('org-1', { role: 'ADMIN', permissions: ['*'] }), 403],
    ['an owner with a temporary password', () => signedIn('org-1', { mustChangePassword: true }), 403],
  ])('refuses %s', async (_who, as, status) => {
    const response = await POST(as());

    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: expect.any(String), requestId: response.headers.get('x-request-id') });
    expect(exportOrganization).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  it("streams the signed-in owner's organization as a file, recorded before it starts", async () => {
    vi.mocked(exportOrganization).mockImplementation(async (_orgId, write) => {
      expect(db.auditLog.create).toHaveBeenCalledTimes(1);
      await write('{"tables":');
      await write('{}}');
    });

    const response = await POST(signedIn('org-7'));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="sapsucks-acme-\d{4}-\d\d-\d\d\.json"$/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(await response.json()).toEqual({ tables: {} });
    expect(exportOrganization).toHaveBeenCalledWith('org-7', expect.any(Function));
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ orgId: 'org-7', userId: 'user-1', entityType: 'Organization', entityId: 'org-7', action: 'EXPORT' }),
    });
  });

  it('reads on only as fast as the client does, and stops when it leaves', async () => {
    const response = await POST(signedIn());
    const written: string[] = [];
    const writing = (async () => {
      for (const part of ['one', 'two', 'three']) {
        await exports[0].write(part);
        written.push(part);
      }
    })();
    writing.catch(exports[0].fail);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(written).toEqual([]);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('one');
    await reader.cancel('the browser tab was closed');
    await expect(writing).rejects.toBe('the browser tab was closed');
    expect(written).not.toContain('three');

    // The organization can export again.
    await vi.waitFor(async () => expect((await POST(signedIn())).status).toBe(200));
  });

  it('breaks the download off when the export fails, so that the file cannot pass for complete', async () => {
    const response = await POST(signedIn());
    const body = response.text();
    await exports[0].write('{"tables":{');
    exports[0].fail(new Error('database went away'));

    await expect(body).rejects.toThrow('database went away');
    await vi.waitFor(async () => expect((await POST(signedIn())).status).toBe(200));
  });

  it('runs one export per organization and few at once', async () => {
    expect((await POST(signedIn('org-a'))).status).toBe(200);
    expect((await POST(signedIn('org-a'))).status).toBe(409);
    expect((await POST(signedIn('org-b'))).status).toBe(200);
    expect((await POST(signedIn('org-c'))).status).toBe(429);
    // Refused requests are not recorded as exports.
    expect(db.auditLog.create).toHaveBeenCalledTimes(2);

    exports[0].finish();
    await vi.waitFor(async () => expect((await POST(signedIn('org-c'))).status).toBe(200));
  });

  it('gives its turn back when it cannot be recorded', async () => {
    vi.mocked(db.auditLog.create).mockRejectedValueOnce(new Error('database went away'));
    expect((await POST(signedIn())).status).toBe(500);
    expect(exportOrganization).not.toHaveBeenCalled();

    expect((await POST(signedIn())).status).toBe(200);
  });

  it('gives up on a client that stops reading', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const response = await POST(signedIn());
      const write = exports[0].write('never read');
      const outcome = expect(write).rejects.toThrow('The client stopped reading the export');
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      await outcome;
      write.catch(exports[0].fail);
      await expect(response.text()).rejects.toThrow('The client stopped reading the export');
    } finally {
      vi.useRealTimers();
    }
  });
});
