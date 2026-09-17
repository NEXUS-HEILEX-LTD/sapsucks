import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AuthConfigurationError,
  generateRefreshToken,
  generateTokenFamily,
  hashRefreshToken,
  signAccessToken,
  validateAuthConfiguration,
  verifyAccessToken,
} from './jwt';

const TEST_SECRET = 'vitest-only-secret-with-at-least-32-characters';

describe('JWT and refresh-token primitives', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('signs and verifies only the user and session-family identity', () => {
    vi.stubEnv('JWT_SECRET', TEST_SECRET);
    const token = signAccessToken({ sub: 'user-123', sid: 'family-456' });

    expect(verifyAccessToken(token)).toEqual({
      sub: 'user-123',
      sid: 'family-456',
    });
  });

  it('rejects a token signed with a non-allowlisted algorithm', () => {
    vi.stubEnv('JWT_SECRET', TEST_SECRET);
    const token = jwt.sign({ sub: 'user-123', sid: 'family-456' }, TEST_SECRET, {
      algorithm: 'HS384',
      audience: 'sapsucks-web',
      issuer: 'sapsucks',
    });

    expect(verifyAccessToken(token)).toBeNull();
  });

  it('rejects malformed, empty, and incomplete tokens', () => {
    vi.stubEnv('JWT_SECRET', TEST_SECRET);
    expect(verifyAccessToken('')).toBeNull();
    expect(verifyAccessToken('invalid.token.here')).toBeNull();

    const token = jwt.sign({ sub: 'user-123' }, TEST_SECRET, {
      algorithm: 'HS256',
      audience: 'sapsucks-web',
      issuer: 'sapsucks',
    });
    expect(verifyAccessToken(token)).toBeNull();
  });

  it('fails closed when JWT_SECRET is missing', () => {
    vi.stubEnv('JWT_SECRET', '');
    expect(() => validateAuthConfiguration()).toThrow(AuthConfigurationError);
    expect(() => signAccessToken({ sub: 'user', sid: 'family' })).toThrow(
      'JWT_SECRET is required'
    );
  });

  it('rejects short and known example secrets', () => {
    vi.stubEnv('JWT_SECRET', 'too-short');
    expect(() => validateAuthConfiguration()).toThrow(AuthConfigurationError);

    vi.stubEnv('JWT_SECRET', 'development-secret-change-in-production');
    expect(() => validateAuthConfiguration()).toThrow(AuthConfigurationError);
  });

  it('generates high-entropy opaque refresh tokens and families', () => {
    const token1 = generateRefreshToken();
    const token2 = generateRefreshToken();
    const family1 = generateTokenFamily();
    const family2 = generateTokenFamily();

    expect(token1).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(token1).not.toBe(token2);
    expect(family1).not.toBe(family2);
  });

  it('stores a deterministic one-way representation of refresh tokens', () => {
    const token = 'refresh-secret';
    const hash = hashRefreshToken(token);

    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).not.toContain(token);
    expect(hashRefreshToken(token)).toBe(hash);
  });
});
