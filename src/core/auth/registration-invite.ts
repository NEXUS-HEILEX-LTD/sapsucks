import { createHash, randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { normalizeEmail } from './email';

const INVITE_CODE_BYTES = 32;
const INVITE_CODE_DOMAIN = 'sapsucks:registration-invite:v1\0';
const DAY_MS = 86_400_000;

export interface NewInvite {
  /** Plaintext, returned exactly once. */
  code: string;
  email: string | null;
  expiresAt: Date;
}

export function hashInviteCode(code: string): string {
  return createHash('sha256')
    .update(INVITE_CODE_DOMAIN)
    .update(code.trim())
    .digest('hex');
}

/** Creates a code for one organization, for anyone or only for one email address. */
export async function createInvite(
  input: { email?: string; days: number },
  now = new Date()
): Promise<NewInvite> {
  const code = randomBytes(INVITE_CODE_BYTES).toString('base64url');
  const email = input.email ? normalizeEmail(input.email) : null;
  const expiresAt = new Date(now.getTime() + input.days * DAY_MS);

  // Codes that expired unused hold the addresses of people who never signed up.
  await db.registrationInvite.deleteMany({
    where: { orgId: null, expiresAt: { lte: now } },
  });
  await db.registrationInvite.create({
    data: { codeHash: hashInviteCode(code), email, expiresAt },
  });

  return { code, email, expiresAt };
}

/** Selects the invite that this person can register with now, if there is one. */
export function usableInvite(
  code: string,
  email: string,
  now = new Date()
): Prisma.RegistrationInviteWhereInput {
  return {
    codeHash: hashInviteCode(code),
    orgId: null,
    expiresAt: { gt: now },
    OR: [{ email: null }, { email }],
  };
}
