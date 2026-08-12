import { describe, it, expect, beforeEach, vi } from 'vitest';
import { signAccessToken, verifyAccessToken, generateRefreshToken } from './jwt';

describe('jwt', () => {
  const mockPayload = {
    sub: 'user-123',
    orgId: 'org-456',
    email: 'test@example.com',
    role: 'ADMIN' as const,
    permissions: ['sales.*', 'inventory.read'],
  };

  describe('signAccessToken', () => {
    it('returns a JWT string', () => {
      const token = signAccessToken(mockPayload);

      expect(typeof token).toBe('string');
      expect(token.split('.')).toHaveLength(3); // JWT has 3 parts
    });

    it('encodes the payload data', () => {
      const token = signAccessToken(mockPayload);
      const [, payloadPart] = token.split('.');
      const decoded = JSON.parse(Buffer.from(payloadPart, 'base64url').toString());

      expect(decoded.sub).toBe(mockPayload.sub);
      expect(decoded.orgId).toBe(mockPayload.orgId);
      expect(decoded.email).toBe(mockPayload.email);
    });
  });

  describe('verifyAccessToken', () => {
    it('returns payload for valid token', () => {
      const token = signAccessToken(mockPayload);

      const result = verifyAccessToken(token);

      expect(result).not.toBeNull();
      expect(result?.sub).toBe(mockPayload.sub);
      expect(result?.orgId).toBe(mockPayload.orgId);
      expect(result?.email).toBe(mockPayload.email);
      expect(result?.role).toBe(mockPayload.role);
      expect(result?.permissions).toEqual(mockPayload.permissions);
    });

    it('returns null for invalid token', () => {
      const result = verifyAccessToken('invalid.token.here');

      expect(result).toBeNull();
    });

    it('returns null for tampered token', () => {
      const token = signAccessToken(mockPayload);
      const tamperedToken = token.slice(0, -5) + 'XXXXX';

      const result = verifyAccessToken(tamperedToken);

      expect(result).toBeNull();
    });

    it('returns null for empty token', () => {
      const result = verifyAccessToken('');

      expect(result).toBeNull();
    });
  });

  describe('generateRefreshToken', () => {
    it('returns a string', () => {
      const token = generateRefreshToken();

      expect(typeof token).toBe('string');
    });

    it('returns a 64-character hex string', () => {
      const token = generateRefreshToken();

      expect(token).toMatch(/^[a-f0-9]{64}$/);
    });

    it('generates unique tokens each time', () => {
      const token1 = generateRefreshToken();
      const token2 = generateRefreshToken();

      expect(token1).not.toBe(token2);
    });
  });
});
