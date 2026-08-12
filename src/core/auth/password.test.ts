import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword } from './password';

describe('password', () => {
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
  });
});
