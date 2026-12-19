import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: { registrationInvite: { create: vi.fn(), deleteMany: vi.fn() } },
}));

import { hashInviteCode } from '@/core/auth/registration-invite';
import { db } from '@/shared/db/client';
import { createInviteCommand } from './invite-create';
import { UsageError } from './terminal';

const DAY = 86_400_000;

describe('pnpm invite:create', () => {
  let output: string[];
  const run = (...args: string[]) => createInviteCommand(args, { print: (line) => output.push(line) });
  const stored = () => vi.mocked(db.registrationInvite.create).mock.calls[0][0].data;

  beforeEach(() => {
    output = [];
    vi.mocked(db.registrationInvite.create).mockReset();
    vi.mocked(db.registrationInvite.deleteMany).mockReset();
    vi.useFakeTimers({ now: new Date('2026-12-19T18:30:00Z') });
    vi.stubEnv('REGISTRATION_MODE', 'invite');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('prints a code and link once and stores only the digest', async () => {
    vi.stubEnv('APP_URL', 'https://erp.example.com/');

    await run('--email', ' Jordan@Example.com', '--days', '30');

    const code = /Invite code: +(\S+)/.exec(output.join('\n'))![1];
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(output).toContain(`Invite link:  https://erp.example.com/register#invite=${code}`);
    expect(output).toContain('Who can use:  only someone registering as jordan@example.com, once');
    expect(output).toContain('Works until:  2027-01-18 18:30 UTC');
    expect(stored()).toEqual({
      codeHash: hashInviteCode(code),
      email: 'jordan@example.com',
      expiresAt: new Date(Date.now() + 30 * DAY),
    });
    expect(JSON.stringify(stored())).not.toContain(code);
  });

  it('makes a code for anyone that works for 14 days unless told otherwise', async () => {
    await run();

    expect(stored()).toMatchObject({ email: null, expiresAt: new Date(Date.now() + 14 * DAY) });
    expect(output.join('\n')).toContain('/register on this site (set APP_URL');
    expect(output.join('\n')).not.toContain('REGISTRATION_MODE');
  });

  it('forgets codes that expired unused, and only those', async () => {
    await run();

    expect(db.registrationInvite.deleteMany).toHaveBeenCalledWith({
      where: { orgId: null, expiresAt: { lte: new Date() } },
    });
  });

  it.each([
    ['open', 'is not needed'],
    ['closed', 'does not work'],
  ])('warns that the code %s while sign-up is not by invitation', async (mode, warning) => {
    vi.stubEnv('REGISTRATION_MODE', mode);
    await run();
    expect(output.at(-1)).toContain(`REGISTRATION_MODE is "${mode}" here, so the code ${warning}`);
  });

  it.each([
    [['--days', '0'], '--days must be a whole number from 1 to 365'],
    [['--days', '1.5'], '--days must be a whole number from 1 to 365'],
    [['--days', '366'], '--days must be a whole number from 1 to 365'],
    [['--email', 'nobody'], '--email needs an email address, not "nobody"'],
    [['--mail', 'a@example.com'], "Unknown option '--mail'"],
    [['a@example.com'], "Unexpected argument 'a@example.com'"],
  ])('explains the mistake in %j and creates nothing', async (args, message) => {
    await expect(run(...args)).rejects.toThrow(UsageError);
    await expect(run(...args)).rejects.toThrow(message);
    expect(db.registrationInvite.create).not.toHaveBeenCalled();
  });

  it.each(['erp.example.com', 'ftp://erp.example.com'])('refuses APP_URL=%s before creating a code', async (address) => {
    vi.stubEnv('APP_URL', address);
    await expect(run()).rejects.toThrow(`APP_URL must be the address of this site, such as https://erp.example.com, not "${address}"`);
    expect(db.registrationInvite.create).not.toHaveBeenCalled();
  });
});
