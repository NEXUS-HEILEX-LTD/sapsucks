import { NextRequest } from 'next/server';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { generateRefreshToken, generateTokenFamily, hashRefreshToken, signAccessToken } from '@/core/auth/jwt';
import { AuthService } from '@/core/auth/service';
import { resetRateLimitsForTests } from '@/core/security/rate-limit';
import { reopenOrganization } from '@/modules/admin/organization-closing';
import { createContext } from '@/server/trpc/context';
import { db } from '@/shared/db/client';
import {
  createCaller,
  databaseAvailable,
  registerOrganization,
  removeCreatedOrganizations,
  requestContext,
} from './support';

afterAll(removeCreatedOrganizations);

const ownerPassword = 'Integration-Test-Password-2026!';
const viewerPassword = 'Integration-Viewer-Password-2026!';
const auth = new AuthService();

/** Who the server takes a request with this access token for. */
async function userOf(accessToken: string) {
  const { user } = await createContext(new NextRequest('http://localhost:8877/api/trpc/auth.me', {
    headers: { authorization: `Bearer ${accessToken}` },
  }));
  return user?.email ?? null;
}

const signIn = (email: string, password: string) =>
  createCaller(requestContext()).auth.login({ email, password });

async function organizationWithViewer(label: string) {
  const organization = await registerOrganization(label);
  const viewer = await organization.caller.admin.users.create({
    email: `viewer-${organization.runId}@integration.example`,
    name: 'Viewer',
    password: viewerPassword,
    role: 'VIEWER',
  });
  const { name, slug } = await db.organization.findUniqueOrThrow({ where: { id: organization.orgId } });
  const close = () => organization.caller.admin.organization.close({
    currentPassword: ownerPassword,
    organizationName: name,
  });
  return { ...organization, owner: organization.registration.user, viewer, slug, close };
}

describe.skipIf(!databaseAvailable)('closing an organization on PostgreSQL', () => {
  beforeEach(() => resetRateLimitsForTests());

  it('signs everyone out, refuses them clearly and leaves everyone else alone', async () => {
    const closing = await organizationWithViewer('Closing');
    const bystander = await registerOrganization('Bystander');
    const viewerSession = await auth.login({ email: closing.viewer.email, password: viewerPassword });
    expect(await userOf(viewerSession.accessToken)).toBe(closing.viewer.email);
    expect(await userOf(closing.registration.accessToken)).toBe(closing.owner.email);

    await closing.close();

    expect(await userOf(viewerSession.accessToken)).toBeNull();
    expect(await userOf(closing.registration.accessToken)).toBeNull();
    await expect(auth.refreshTokens(viewerSession.refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
    for (const [email, password] of [[closing.owner.email, ownerPassword], [closing.viewer.email, viewerPassword]]) {
      await expect(signIn(email, password)).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: expect.stringContaining('This organization is closed'),
      });
      await expect(signIn(email, 'a wrong guess')).rejects.toMatchObject({ code: 'UNAUTHORIZED', message: 'Invalid email or password' });
    }

    expect(await userOf(bystander.registration.accessToken)).toBe(bystander.registration.user.email);
    expect((await db.organization.findUniqueOrThrow({ where: { id: bystander.orgId } })).closedAt).toBeNull();
    const events = await db.auditLog.findMany({ where: { orgId: closing.orgId, action: 'CLOSE' } });
    expect(events).toEqual([expect.objectContaining({
      userId: closing.owner.id,
      entityId: closing.orgId,
      newValues: { closedAt: expect.any(String), sessionsRevoked: 2 },
    })]);
  });

  it('gives no access to a session that a sign-in created at the same moment', async () => {
    const { owner, close } = await organizationWithViewer('Closing Race');
    await close();
    const family = generateTokenFamily();
    const refreshToken = generateRefreshToken();
    await db.refreshToken.create({
      data: { userId: owner.id, family, tokenHash: hashRefreshToken(refreshToken), expiresAt: new Date(Date.now() + 60_000) },
    });

    expect(await userOf(signAccessToken({ sub: owner.id, sid: family }))).toBeNull();
    await expect(auth.refreshTokens(refreshToken)).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
    expect(await db.refreshToken.count({ where: { userId: owner.id, revokedAt: null } })).toBe(0);
  });

  it('is closed once, however often it is asked for at the same time', async () => {
    const { orgId, close } = await organizationWithViewer('Closing Twice');

    const results = await Promise.allSettled([close(), close(), close()]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'CONFLICT' });
    }
    expect(await db.auditLog.count({ where: { orgId, action: 'CLOSE' } })).toBe(1);
  });

  it('can be reopened with everything as it was, except the sessions', async () => {
    const { orgId, owner, viewer, slug, caller, close, registration } = await organizationWithViewer('Reopening');
    await caller.sales.customers.create({ name: 'Still here' });
    await expect(reopenOrganization(slug)).rejects.toThrow('is not closed');
    await close();
    // A closed organization keeps its recovery code, even when someone tries to use it.
    const recover = () => createCaller(requestContext()).auth.recoverOwner({
      email: owner.email,
      recoveryCode: registration.recoveryCode,
      newPassword: 'Integration-New-Password-2026!',
    });
    await expect(recover()).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await reopenOrganization(slug);

    expect(await userOf(registration.accessToken)).toBeNull();
    const session = await signIn(owner.email, ownerPassword);
    expect(await userOf(session.accessToken)).toBe(owner.email);
    await expect(signIn(viewer.email, viewerPassword)).resolves.toBeDefined();
    expect((await createCaller(requestContext(session.user)).sales.customers.list({})).data.map((row) => row.name)).toEqual(['Still here']);
    await expect(recover()).resolves.toMatchObject({ success: true });
    const events = await db.auditLog.findMany({
      where: { orgId, action: { in: ['CLOSE', 'REOPEN'] } },
      orderBy: { timestamp: 'asc' },
    });
    expect(events.map((event) => [event.action, event.userId])).toEqual([['CLOSE', owner.id], ['REOPEN', null]]);
  });
});
