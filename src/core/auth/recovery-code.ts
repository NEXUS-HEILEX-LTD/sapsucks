import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const RECOVERY_CODE_BYTES = 32;
const RECOVERY_HASH_BYTES = 32;
const RECOVERY_HASH_PATTERN = /^[a-f0-9]{64}$/;
const RECOVERY_CODE_DOMAIN = 'sapsucks:owner-recovery:v1\0';

/**
 * Creates a 256-bit bearer secret. The plaintext is intentionally suitable for
 * showing once and must never be persisted by the application.
 */
export function generateOwnerRecoveryCode(): string {
  return randomBytes(RECOVERY_CODE_BYTES).toString('base64url');
}

export function hashOwnerRecoveryCode(code: string): string {
  return createHash('sha256')
    .update(RECOVERY_CODE_DOMAIN)
    .update(code.trim())
    .digest('hex');
}

/**
 * Always compares equal-length digests. The validity check is folded into the
 * result so missing or malformed stored hashes follow the same comparison path.
 */
export function verifyOwnerRecoveryCode(
  code: string,
  expectedHash: string | null | undefined
): boolean {
  const validExpectedHash =
    typeof expectedHash === 'string' && RECOVERY_HASH_PATTERN.test(expectedHash);
  const expectedDigest = validExpectedHash
    ? Buffer.from(expectedHash, 'hex')
    : Buffer.alloc(RECOVERY_HASH_BYTES);
  const candidateDigest = Buffer.from(hashOwnerRecoveryCode(code), 'hex');

  return timingSafeEqual(candidateDigest, expectedDigest) && validExpectedHash;
}
