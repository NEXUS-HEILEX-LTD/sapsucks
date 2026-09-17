import { describe, expect, it } from 'vitest';
import {
  generateOwnerRecoveryCode,
  hashOwnerRecoveryCode,
  verifyOwnerRecoveryCode,
} from './recovery-code';

describe('owner recovery codes', () => {
  it('generates independent 256-bit base64url bearer secrets', () => {
    const first = generateOwnerRecoveryCode();
    const second = generateOwnerRecoveryCode();

    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
  });

  it('stores a domain-separated digest rather than the plaintext code', () => {
    const code = generateOwnerRecoveryCode();
    const digest = hashOwnerRecoveryCode(code);

    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).not.toContain(code);
    expect(verifyOwnerRecoveryCode(code, digest)).toBe(true);
    expect(verifyOwnerRecoveryCode(` ${code} `, digest)).toBe(true);
  });

  it('uses the same comparison path for incorrect and malformed stored values', () => {
    const code = generateOwnerRecoveryCode();

    expect(verifyOwnerRecoveryCode(`${code}x`, hashOwnerRecoveryCode(code))).toBe(
      false
    );
    expect(verifyOwnerRecoveryCode(code, null)).toBe(false);
    expect(verifyOwnerRecoveryCode(code, 'not-a-digest')).toBe(false);
  });
});
