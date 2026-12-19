import { createHmac, randomBytes } from 'node:crypto';

export interface RateLimitPolicy {
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/** Per scope: 65,536 slots are 12 bytes each, so a scope takes less than 1 MB. */
const SLOTS = 65_536;

interface Counters {
  counts: Uint32Array;
  resetAt: Float64Array;
}

interface RateLimitState {
  slotKey: Buffer;
  scopes: Map<string, Counters>;
}

const globalRateLimits = globalThis as typeof globalThis & {
  __sapsucksRateLimits?: RateLimitState;
};

const state: RateLimitState = globalRateLimits.__sapsucksRateLimits ?? {
  slotKey: randomBytes(32),
  scopes: new Map(),
};

if (process.env.NODE_ENV !== 'production') {
  globalRateLimits.__sapsucksRateLimits = state;
}

function countersFor(scope: string): Counters {
  let counters = state.scopes.get(scope);
  if (!counters) {
    counters = { counts: new Uint32Array(SLOTS), resetAt: new Float64Array(SLOTS) };
    state.scopes.set(scope, counters);
  }
  return counters;
}

/** A secret key decides the slot, so nobody can work out which other attempts share theirs. */
function slotFor(scope: string, identifiers: readonly string[]): number {
  return createHmac('sha256', state.slotKey)
    .update(JSON.stringify([scope, ...identifiers]))
    .digest()
    .readUInt16BE(0);
}

/**
 * Counts an attempt by whoever the identifiers name and says whether it is within the policy.
 *
 * Each scope has a fixed number of counters, and the same identifiers always use the same one.
 * Nothing is ever evicted to make room, so a flood of new identifiers cannot make the limiter
 * forget an active count. Two identifiers may share a counter, which can only refuse an attempt
 * too early, never allow one too many.
 */
export function consumeRateLimit(
  scope: string,
  identifiers: readonly string[],
  policy: RateLimitPolicy,
  now = Date.now()
): RateLimitResult {
  if (policy.limit < 1 || policy.windowMs < 1) {
    throw new Error('Rate-limit policy must have positive values');
  }

  const { counts, resetAt } = countersFor(scope);
  const slot = slotFor(scope, identifiers);
  if (resetAt[slot] <= now) {
    counts[slot] = 0;
    resetAt[slot] = now + policy.windowMs;
  }
  counts[slot] += 1;

  return {
    allowed: counts[slot] <= policy.limit,
    remaining: Math.max(0, policy.limit - counts[slot]),
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt[slot] - now) / 1000)),
  };
}

export function resetRateLimitsForTests(): void {
  if (process.env.NODE_ENV === 'test') state.scopes.clear();
}
