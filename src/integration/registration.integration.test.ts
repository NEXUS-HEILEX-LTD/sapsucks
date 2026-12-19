import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInvite, hashInviteCode } from '@/core/auth/registration-invite';
import { resetRateLimitsForTests } from '@/core/security/rate-limit';
import { db } from '@/shared/db/client';
import { businessDateFor } from '@/shared/db/erp';
import {
  createCaller,
  createdOrganizationIds,
  databaseAvailable,
  removeCreatedOrganizations,
  requestContext,
} from './support';

const runId = randomUUID();
const address = (name: string) => `${name}-${runId}@invites.example`;

async function register(email: string, inviteCode?: string, timezone?: string) {
  const registration = await createCaller(requestContext()).auth.register({
    email,
    password: 'Integration-Test-Password-2026!',
    name: 'New Owner',
    orgName: `Organization of ${email}`,
    inviteCode,
    timezone,
  });
  createdOrganizationIds.add(registration.user.orgId);
  return registration;
}

afterAll(async () => {
  if (databaseAvailable) {
    await db.registrationInvite.deleteMany({ where: { orgId: null, email: { endsWith: `${runId}@invites.example` } } });
  }
  await removeCreatedOrganizations();
});

describe.skipIf(!databaseAvailable)('registration invites on PostgreSQL', () => {
  beforeEach(() => {
    vi.stubEnv('REGISTRATION_MODE', 'invite');
    resetRateLimitsForTests();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('lets only one of several people who share a code create an organization', async () => {
    const { code } = await createInvite({ days: 1 });
    const people = ['race-1', 'race-2', 'race-3', 'race-4'].map(address);

    // Passwords are hashed one at a time, which would space the registrations out. Without the
    // wait, all four find the code unused and their transactions compete for it.
    const hashing = vi.spyOn(bcrypt, 'hash').mockResolvedValue('not-a-real-hash' as never);
    const results = await Promise.allSettled(people.map((email) => register(email, code)));
    hashing.mockRestore();

    const winners = results.filter((result) => result.status === 'fulfilled');
    expect(winners).toHaveLength(1);
    for (const result of results) {
      if (result.status === 'rejected') {
        expect(result.reason).toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('This invite code cannot be used') });
      }
    }
    // Nothing is left of the others, and the code remembers who used it.
    const users = await db.user.findMany({ where: { email: { in: people } } });
    expect(users).toHaveLength(1);
    expect(await db.organization.count({ where: { name: { in: people.map((email) => `Organization of ${email}`) } } })).toBe(1);
    expect(await db.registrationInvite.findUniqueOrThrow({ where: { codeHash: hashInviteCode(code) } }))
      .toMatchObject({ orgId: users[0].orgId });
  });

  it('answers wrong, used, expired and misdirected codes alike, also for a registered address', async () => {
    const used = await createInvite({ days: 1 });
    const registered = address('registered');
    await register(registered, used.code);
    const misdirected = await createInvite({ email: address('intended'), days: 1 });
    const expired = await createInvite({ days: 1 }, new Date(Date.now() - 2 * 86_400_000));
    expect(await db.registrationInvite.count({ where: { codeHash: hashInviteCode(expired.code) } })).toBe(1);

    const refusals = new Set<string>();
    for (const code of ['wrong', used.code, expired.code, misdirected.code, undefined]) {
      for (const email of [registered, address('stranger')]) {
        const refusal = await register(email, code).then(() => 'accepted', (error) => `${error.code}: ${error.message}`);
        refusals.add(refusal);
      }
      resetRateLimitsForTests();
    }

    expect([...refusals]).toEqual([expect.stringMatching(/^FORBIDDEN: This invite code cannot be used/)]);
    expect(await db.user.count({ where: { email: address('stranger') } })).toBe(0);
  });

  it('keeps a code that was not used up, and accepts it from the person it was made for', async () => {
    const taken = address('taken');
    await register(taken, (await createInvite({ days: 1 })).code);
    const { code } = await createInvite({ email: ` ${address('Guest').toUpperCase()} `, days: 1 });

    const open = await createInvite({ days: 1 });
    await expect(register(taken, open.code)).rejects.toMatchObject({ code: 'CONFLICT', message: 'Email already registered' });
    await expect(register(address('next'), open.code)).resolves.toBeDefined();

    const guest = await register(address('Guest'), code);
    expect(guest.user.email).toBe(address('guest'));
  });

  it('goes away with the organization it created, and unused ones when they expire', async () => {
    const { code } = await createInvite({ email: address('leaving'), days: 1 });
    const { user } = await register(address('leaving'), code);
    await createInvite({ email: address('never-came'), days: 1 }, new Date(Date.now() - 2 * 86_400_000));

    await createInvite({ email: address('current'), days: 1 });
    const addresses = (await db.registrationInvite.findMany({
      where: { email: { endsWith: `${runId}@invites.example` } },
    })).map((invite) => invite.email);
    expect(addresses).toContain(address('leaving'));
    expect(addresses).toContain(address('current'));
    expect(addresses).not.toContain(address('never-came'));

    await db.organization.delete({ where: { id: user.orgId } });
    createdOrganizationIds.delete(user.orgId);
    expect(await db.registrationInvite.count({ where: { codeHash: hashInviteCode(code) } })).toBe(0);
  });
});

describe.skipIf(!databaseAvailable)('the first settings of an organization on PostgreSQL', () => {
  beforeEach(() => resetRateLimitsForTests());

  it.each([
    ['Pacific/Kiritimati', 'Pacific/Kiritimati', '2026-12-20'],
    ['Pacific/Pago_Pago', 'Pacific/Pago_Pago', '2026-12-18'],
    ['Not/A_Zone', 'UTC', '2026-12-19'],
    [undefined, 'UTC', '2026-12-19'],
  ])('with the browser in %s, it works in %s', async (timezone, effective, today) => {
    const { user } = await register(address(`zone-${effective.toLowerCase().replace(/\W/g, '-')}-${timezone ? 1 : 0}`), undefined, timezone);

    expect(await createCaller(requestContext(user)).auth.preferences()).toMatchObject({ timezone: effective, currency: 'USD' });
    // At half past ten in the morning UTC it is already tomorrow on Kiritimati, and still yesterday in Pago Pago.
    const date = await businessDateFor(db, user.orgId, new Date('2026-12-19T10:30:00Z'));
    expect(date.toISOString().slice(0, 10)).toBe(today);
  });
});
