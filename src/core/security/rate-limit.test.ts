import { beforeEach, describe, expect, it } from 'vitest';
import { consumeRateLimit, resetRateLimitsForTests } from './rate-limit';

describe('rate limiter', () => {
  beforeEach(() => resetRateLimitsForTests());

  it('allows requests up to the policy limit and then blocks', () => {
    const policy = { limit: 2, windowMs: 1_000 };
    expect(consumeRateLimit('test', ['key'], policy, 1_000).allowed).toBe(true);
    expect(consumeRateLimit('test', ['key'], policy, 1_100).allowed).toBe(true);
    const blocked = consumeRateLimit('test', ['key'], policy, 1_200);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBe(1);
  });

  it('starts a fresh window after reset time', () => {
    const policy = { limit: 1, windowMs: 100 };
    expect(consumeRateLimit('test', ['key'], policy, 1_000).allowed).toBe(true);
    expect(consumeRateLimit('test', ['key'], policy, 1_050).allowed).toBe(false);
    expect(consumeRateLimit('test', ['key'], policy, 1_101).allowed).toBe(true);
  });

  it('counts each scope and each set of identifiers on its own', () => {
    const policy = { limit: 1, windowMs: 1_000 };
    expect(consumeRateLimit('login', ['192.0.2.1', 'a@example.com'], policy, 0).allowed).toBe(true);
    expect(consumeRateLimit('login', ['192.0.2.1', 'b@example.com'], policy, 0).allowed).toBe(true);
    expect(consumeRateLimit('login', ['192.0.2.1a@example.com'], policy, 0).allowed).toBe(true);
    expect(consumeRateLimit('recovery', ['192.0.2.1', 'a@example.com'], policy, 0).allowed).toBe(true);
    expect(consumeRateLimit('login', ['192.0.2.1', 'a@example.com'], policy, 0).allowed).toBe(false);
  });

  it('keeps an active count through a flood of new keys, without blocking others', () => {
    const policy = { limit: 10, windowMs: 60_000 };
    const victim = ['unknown', 'victim@example.com'];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(consumeRateLimit('login', victim, policy, 1_000).allowed).toBe(true);
    }

    for (let index = 0; index < 30_000; index += 1) {
      consumeRateLimit('login', ['unknown', `flood-${index}@example.com`], policy, 2_000);
    }

    expect(consumeRateLimit('login', victim, policy, 3_000).allowed).toBe(false);
    expect(consumeRateLimit('login', ['unknown', 'bystander@example.com'], policy, 3_000).allowed).toBe(true);
  });

  it('rejects invalid policies', () => {
    expect(() =>
      consumeRateLimit('test', ['key'], { limit: 0, windowMs: 1_000 })
    ).toThrow('positive values');
  });
});
