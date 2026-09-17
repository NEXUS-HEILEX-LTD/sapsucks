import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';

const SALT_ROUNDS = 12;
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
const BCRYPT_MAX_BYTES = 72;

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

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, SALT_ROUNDS);
}

export async function verifyPassword(
  password: string,
  hash: string
): Promise<boolean> {
  return bcrypt.compare(password, hash);
}
