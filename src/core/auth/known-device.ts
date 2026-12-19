import { timingSafeEqual } from 'node:crypto';
import { keyedDigest } from './jwt';

/*
 * A browser that has signed in to an account carries a cookie saying so. Its later sign-in
 * attempts are then rate-limited apart from everyone else's, so a stranger who fails on purpose
 * cannot lock the account's user out. Guessing gets no easier: only a successful sign-in sets the
 * cookie, strangers still share one limit, and the password is always required.
 *
 * The cookie holds one entry per account, "<expiry>.<digest of the email and expiry>", joined by
 * "~". Only the server can make the digest, and it does not reveal the address.
 */

const LIFETIME_MS = 180 * 86_400_000;
const MAX_ACCOUNTS = 5;
const ENTRY = /^([0-9a-z]{1,11})\.[A-Za-z0-9_-]{43}$/;

function entryFor(email: string, expiry: string): string {
  return `${expiry}.${keyedDigest('known-device:v1', `${expiry}\0${email}`)}`;
}

function currentEntries(cookie: string | null | undefined, now: number): string[] {
  return (cookie ?? '').split('~', MAX_ACCOUNTS).filter((entry) => {
    const expiry = ENTRY.exec(entry)?.[1];
    return expiry !== undefined && Number.parseInt(expiry, 36) > now;
  });
}

function isFor(entry: string, email: string): boolean {
  const expected = entryFor(email, entry.slice(0, entry.indexOf('.')));
  return timingSafeEqual(Buffer.from(entry), Buffer.from(expected));
}

/** Whether the browser with this cookie has signed in to the account before. */
export function isKnownDevice(
  cookie: string | null | undefined,
  email: string,
  now = Date.now()
): boolean {
  return currentEntries(cookie, now).some((entry) => isFor(entry, email));
}

/** The cookie after a sign-in to the account. It keeps the browser's other recent accounts. */
export function rememberDevice(
  cookie: string | null | undefined,
  email: string,
  now = Date.now()
): { token: string; expiresAt: Date } {
  const expiresAt = now + LIFETIME_MS;
  const others = currentEntries(cookie, now).filter((entry) => !isFor(entry, email));
  return {
    token: [entryFor(email, expiresAt.toString(36)), ...others].slice(0, MAX_ACCOUNTS).join('~'),
    expiresAt: new Date(expiresAt),
  };
}
