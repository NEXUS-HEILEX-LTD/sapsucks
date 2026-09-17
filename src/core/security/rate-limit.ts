import { createHash } from 'node:crypto';

export interface RateLimitPolicy {
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const MAX_TRACKED_KEYS = 10_000;

const globalRateLimits = globalThis as typeof globalThis & {
  __sapsucksRateLimits?: Map<string, RateLimitEntry>;
};

const entries =
  globalRateLimits.__sapsucksRateLimits ?? new Map<string, RateLimitEntry>();

if (process.env.NODE_ENV !== 'production') {
  globalRateLimits.__sapsucksRateLimits = entries;
}

function pruneExpired(now: number): void {
  for (const [key, entry] of entries) {
    if (entry.resetAt <= now) entries.delete(key);
  }

  while (entries.size >= MAX_TRACKED_KEYS) {
    const oldestKey = entries.keys().next().value as string | undefined;
    if (!oldestKey) break;
    entries.delete(oldestKey);
  }
}

export function createRateLimitKey(
  scope: string,
  ...identifiers: Array<string | null | undefined>
): string {
  const digest = createHash('sha256')
    .update(identifiers.map((value) => value ?? '').join('\u0000'))
    .digest('hex');
  return `${scope}:${digest}`;
}

export function consumeRateLimit(
  key: string,
  policy: RateLimitPolicy,
  now = Date.now()
): RateLimitResult {
  if (policy.limit < 1 || policy.windowMs < 1) {
    throw new Error('Rate-limit policy must have positive values');
  }

  let entry = entries.get(key);
  if (!entry || entry.resetAt <= now) {
    if (entries.size >= MAX_TRACKED_KEYS) pruneExpired(now);
    entry = { count: 0, resetAt: now + policy.windowMs };
  }

  entry.count += 1;
  entries.delete(key);
  entries.set(key, entry);

  return {
    allowed: entry.count <= policy.limit,
    remaining: Math.max(0, policy.limit - entry.count),
    retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
  };
}

export function resetRateLimitsForTests(): void {
  if (process.env.NODE_ENV === 'test') entries.clear();
}
