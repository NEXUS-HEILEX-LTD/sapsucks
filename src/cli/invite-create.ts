import { parseArgs } from 'node:util';
import { z } from 'zod';
import { createInvite } from '@/core/auth/registration-invite';
import { registrationMode } from '@/core/auth/registration-mode';
import { UsageError, type Terminal } from './terminal';

const DEFAULT_DAYS = 14;
const MAX_DAYS = 365;

const USAGE = `Usage: pnpm invite:create [--email person@example.com] [--days ${DEFAULT_DAYS}]

Creates an invite code, which lets one person create an organization.
  --email  only someone who registers with this address can use the code
  --days   how long the code works: 1 to ${MAX_DAYS} days, ${DEFAULT_DAYS} unless you say otherwise`;

function parseArguments(args: string[]): { email?: string; days: number } {
  let values: { email?: string; days?: string };
  try {
    ({ values } = parseArgs({ args, options: { email: { type: 'string' }, days: { type: 'string' } } }));
  } catch (error) {
    throw new UsageError(`${(error as Error).message}\n\n${USAGE}`);
  }

  const days = values.days === undefined ? DEFAULT_DAYS : Number(values.days);
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
    throw new UsageError(`--days must be a whole number from 1 to ${MAX_DAYS}\n\n${USAGE}`);
  }
  if (values.email !== undefined && !z.string().trim().email().max(254).safeParse(values.email).success) {
    throw new UsageError(`--email needs an email address, not "${values.email}"\n\n${USAGE}`);
  }
  return { email: values.email, days };
}

/** The site's address from APP_URL, or null when it is not set. */
function siteAddress(): URL | null {
  const address = process.env.APP_URL?.trim();
  if (!address) return null;
  if (!URL.canParse(address) || !/^https?:$/.test(new URL(address).protocol)) {
    throw new UsageError(`APP_URL must be the address of this site, such as https://erp.example.com, not "${address}"`);
  }
  return new URL(address);
}

export async function createInviteCommand(args: string[], terminal: Pick<Terminal, 'print'>): Promise<void> {
  const input = parseArguments(args);
  const site = siteAddress();
  const mode = registrationMode();

  const invite = await createInvite(input);

  terminal.print(`Invite code:  ${invite.code}`);
  // The code goes after the "#", which browsers do not send, so it stays out of server logs.
  terminal.print(site
    ? `Invite link:  ${new URL(`/register#invite=${invite.code}`, site).href}`
    : 'Where to use: /register on this site (set APP_URL to get a complete link here)');
  terminal.print(`Who can use:  ${invite.email ? `only someone registering as ${invite.email}` : 'anyone who has the code'}, once`);
  terminal.print(`Works until:  ${invite.expiresAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  terminal.print('');
  terminal.print('Only a digest is stored, so this is the only time the code is shown.');
  if (mode !== 'invite') {
    terminal.print(`REGISTRATION_MODE is "${mode}" here, so the code ${mode === 'open' ? 'is not needed' : 'does not work'} until you change it to "invite".`);
  }
}
