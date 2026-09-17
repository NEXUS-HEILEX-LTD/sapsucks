import { beforeEach, describe, expect, it } from 'vitest';
import {
  consumeRateLimit,
  createRateLimitKey,
  resetRateLimitsForTests,
} from './rate-limit';

describe('rate limiter', () => {
  beforeEach(() => resetRateLimitsForTests());

  it('allows requests up to the policy limit and then blocks', () => {
    const policy = { limit: 2, windowMs: 1_000 };
    expect(consumeRateLimit('key', policy, 1_000).allowed).toBe(true);
    expect(consumeRateLimit('key', policy, 1_100).allowed).toBe(true);
    const blocked = consumeRateLimit('key', policy, 1_200);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBe(1);
  });

  it('starts a fresh window after reset time', () => {
    const policy = { limit: 1, windowMs: 100 };
    expect(consumeRateLimit('key', policy, 1_000).allowed).toBe(true);
    expect(consumeRateLimit('key', policy, 1_050).allowed).toBe(false);
    expect(consumeRateLimit('key', policy, 1_101).allowed).toBe(true);
  });

  it('hashes identifying rate-limit inputs', () => {
    const key = createRateLimitKey('login', '192.0.2.1', 'user@example.com');
    expect(key).toMatch(/^login:[a-f0-9]{64}$/);
    expect(key).not.toContain('user@example.com');
  });

  it('rejects invalid policies', () => {
    expect(() =>
      consumeRateLimit('key', { limit: 0, windowMs: 1_000 })
    ).toThrow('positive values');
  });
});
