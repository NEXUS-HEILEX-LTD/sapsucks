import { TRPCError } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { type NextRequest, NextResponse } from 'next/server';
import { log } from '@/core/logging/logger';
import { REQUEST_ID_HEADER, requestIdFor } from '@/core/logging/request-id';
import { MAX_BATCH_SIZE } from '@/lib/trpc/batch-size';
import { appRouter } from '@/server/trpc/root';
import { createContext } from '@/server/trpc/context';

export const dynamic = 'force-dynamic';

/**
 * Calls that check a password or code for someone who is not signed in. Each needs a request of its
 * own; otherwise one request could carry thousands of attempts past a proxy that limits requests.
 */
const UNBATCHED_CALLS = new Set(['auth.login', 'auth.register', 'auth.recoverOwner']);

async function handler(req: NextRequest): Promise<Response> {
  const startedAt = performance.now();
  const requestId = requestIdFor(req);

  try {
    const ctx = await createContext(req, requestId);
    const response = await fetchRequestHandler({
      endpoint: '/api/trpc',
      req,
      router: appRouter,
      maxBatchSize: MAX_BATCH_SIZE,
      createContext: ({ info }) => {
        if (info.calls.length > 1 && info.calls.some(({ path }) => UNBATCHED_CALLS.has(path))) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Signing in, signing up and recovering an account each need their own request',
          });
        }
        return ctx;
      },
      onError: ({ path, error }) => {
        log('error', 'trpc.request_failed', {
          requestId,
          path: path ?? '<unknown>',
          code: error.code,
          error,
        });
      },
    });

    ctx.responseHeaders?.forEach((value, key) => {
      if (key.toLowerCase() === 'set-cookie') response.headers.append(key, value);
      else response.headers.set(key, value);
    });
    response.headers.set('cache-control', 'no-store');
    response.headers.set(REQUEST_ID_HEADER, requestId);

    log('info', 'http.request_completed', {
      requestId,
      method: req.method,
      path: req.nextUrl.pathname,
      status: response.status,
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      userId: ctx.user?.id,
    });

    return response;
  } catch (error) {
    log('error', 'http.request_crashed', {
      requestId,
      method: req.method,
      path: req.nextUrl.pathname,
      error,
    });

    return NextResponse.json(
      { error: 'Internal server error', requestId },
      {
        status: 500,
        headers: { 'cache-control': 'no-store', [REQUEST_ID_HEADER]: requestId },
      }
    );
  }
}

export { handler as GET, handler as POST };
