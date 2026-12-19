import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';

const SALT_ROUNDS = 12;
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
const BCRYPT_MAX_BYTES = 72;
/** The hash of a random password nobody kept, with the same cost as the hashes made here. */
const DECOY_HASH = '$2b$12$TYQvgK95l4Dxm59fvUYwFue22hH2qHs8hkiuc8mArLJkiELek6orS';

const TEMPORARY_PASSWORD_GROUPS = [
  'ABCDEFGHJKLMNPQRSTUVWXYZ',
  'abcdefghijkmnopqrstuvwxyz',
  '23456789',
  '!@#$%^&*_-+=',
] as const;

export function passwordStrengthError(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Password must be at most ${PASSWORD_MAX_LENGTH} characters`;
  }
  if (Buffer.byteLength(password, 'utf8') > BCRYPT_MAX_BYTES) {
    return `Password must be at most ${BCRYPT_MAX_BYTES} UTF-8 bytes`;
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must include a lowercase letter';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must include an uppercase letter';
  }
  if (!/[0-9]/.test(password)) {
    return 'Password must include a number';
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return 'Password must include a symbol';
  }
  return null;
}

export function isStrongPassword(password: string): boolean {
  return passwordStrengthError(password) === null;
}

export function generateTemporaryPassword(length = 20): string {
  if (length < PASSWORD_MIN_LENGTH || length > 64) {
    throw new RangeError('Temporary password length must be between 12 and 64');
  }

  const alphabet = TEMPORARY_PASSWORD_GROUPS.join('');
  const characters = TEMPORARY_PASSWORD_GROUPS.map(
    (group) => group[randomInt(group.length)]
  );
  while (characters.length < length) {
    characters.push(alphabet[randomInt(alphabet.length)]);
  }
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [characters[index], characters[swapIndex]] = [
      characters[swapIndex],
      characters[index],
    ];
  }
  return characters.join('');
}

let previousWork: Promise<unknown> = Promise.resolve();

/**
 * Hashing keeps the JavaScript thread busy for a quarter of a second. Run side by side, a burst of
 * sign-in attempts would hold up every other request until all of them are done; one at a time,
 * they finish just as soon and other requests are served in between.
 */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = previousWork.then(work);
  previousWork = result.catch(() => undefined);
  return result;
}

export async function hashPassword(password: string): Promise<string> {
  return inTurn(() => bcrypt.hash(password, SALT_ROUNDS));
}

/**
 * Without a stored hash (an unknown email address, or an account that has no password) this does
 * the same work and fails, so the time it takes does not tell the two apart.
 */
export async function verifyPassword(
  password: string,
  hash: string | null | undefined
): Promise<boolean> {
  const matches = await inTurn(() => bcrypt.compare(password, hash ?? DECOY_HASH));
  return matches && typeof hash === 'string';
}
