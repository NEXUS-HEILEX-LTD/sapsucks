import { TRPCError } from '@trpc/server';
import { log } from '@/core/logging/logger';
import { consumeRateLimit, type RateLimitPolicy } from '@/core/security/rate-limit';
import type { Context } from './trpc';

/**
 * Counts an attempt by this client address and the given identifiers, and refuses it once the
 * policy's limit is used up.
 */
export function enforceRateLimit(
  ctx: Context,
  scope: string,
  policy: RateLimitPolicy,
  ...identifiers: string[]
): void {
  const result = consumeRateLimit(scope, [ctx.clientIp ?? 'unknown', ...identifiers], policy);
  if (result.allowed) return;

  ctx.responseHeaders?.set('retry-after', String(result.retryAfterSeconds));
  log('warn', 'auth.rate_limited', {
    requestId: ctx.requestId,
    scope,
    retryAfterSeconds: result.retryAfterSeconds,
  });
  const minutes = Math.ceil(result.retryAfterSeconds / 60);
  throw new TRPCError({
    code: 'TOO_MANY_REQUESTS',
    message: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
  });
}
