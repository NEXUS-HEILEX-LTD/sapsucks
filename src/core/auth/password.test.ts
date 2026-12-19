import bcrypt from 'bcryptjs';
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  generateTemporaryPassword,
  hashPassword,
  isStrongPassword,
  passwordStrengthError,
  verifyPassword,
} from './password';

describe('password', () => {
  afterEach(() => vi.restoreAllMocks());

  describe('hashPassword', () => {
    it('returns a hash different from the original password', async () => {
      const password = 'mySecurePassword123';
      const hash = await hashPassword(password);

      expect(hash).not.toBe(password);
      expect(hash.length).toBeGreaterThan(0);
    });

    it('returns different hashes for the same password (salted)', async () => {
      const password = 'mySecurePassword123';
      const hash1 = await hashPassword(password);
      const hash2 = await hashPassword(password);

      expect(hash1).not.toBe(hash2);
    });
  });

  describe('verifyPassword', () => {
    it('returns true for correct password', async () => {
      const password = 'mySecurePassword123';
      const hash = await hashPassword(password);

      const result = await verifyPassword(password, hash);

      expect(result).toBe(true);
    });

    it('returns false for incorrect password', async () => {
      const password = 'mySecurePassword123';
      const hash = await hashPassword(password);

      const result = await verifyPassword('wrongPassword', hash);

      expect(result).toBe(false);
    });

    it('returns false for empty password', async () => {
      const hash = await hashPassword('somePassword');

      const result = await verifyPassword('', hash);

      expect(result).toBe(false);
    });

    it.each([null, undefined])('does the same work and fails when the stored hash is %s', async (hash) => {
      const compare = vi.spyOn(bcrypt, 'compare');

      expect(await verifyPassword('mySecurePassword123', hash)).toBe(false);

      expect(compare).toHaveBeenCalledTimes(1);
      const comparedWith = String(compare.mock.calls[0][1]);
      expect(comparedWith).toHaveLength(60);
      expect(bcrypt.getRounds(comparedWith)).toBe(bcrypt.getRounds(await hashPassword('another')));
    });

    it('checks one password at a time, so a burst does not stall other requests', async () => {
      const finish: Array<(matches: boolean) => void> = [];
      const fail: Array<(error: Error) => void> = [];
      const compare = vi.spyOn(bcrypt, 'compare').mockImplementation((() =>
        new Promise<boolean>((resolve, reject) => {
          finish.push(resolve);
          fail.push(reject);
        })) as never);

      const checks = [verifyPassword('a', 'hash'), verifyPassword('b', 'hash'), verifyPassword('c', 'hash')];
      const outcomes = Promise.allSettled(checks);
      await vi.waitFor(() => expect(compare).toHaveBeenCalledTimes(1));

      // A check that fails lets the next one run.
      fail[0](new Error('broken hash'));
      await vi.waitFor(() => expect(compare).toHaveBeenCalledTimes(2));
      finish[1](true);
      await vi.waitFor(() => expect(compare).toHaveBeenCalledTimes(3));
      finish[2](false);

      expect((await outcomes).map((outcome) => (outcome.status === 'fulfilled' ? outcome.value : 'failed')))
        .toEqual(['failed', true, false]);
    });
  });

  describe('password policy', () => {
    it.each([
      'Short1!',
      'alllowercase123!',
      'ALLUPPERCASE123!',
      'NoNumberSymbols!',
      'NoSymbolPassword123',
    ])('rejects a weak password variant', (password) => {
      expect(passwordStrengthError(password)).toBeTruthy();
      expect(isStrongPassword(password)).toBe(false);
    });

    it('accepts a strong password and generates policy-compliant temporary passwords', () => {
      expect(isStrongPassword('A-DifferentPassword123!')).toBe(true);
      for (let sample = 0; sample < 20; sample += 1) {
        expect(isStrongPassword(generateTemporaryPassword())).toBe(true);
      }
    });

    it('rejects values exceeding the bcrypt byte boundary', () => {
      expect(passwordStrengthError(`Aa1!${'é'.repeat(35)}`)).toContain(
        'UTF-8 bytes'
      );
    });
  });
});
