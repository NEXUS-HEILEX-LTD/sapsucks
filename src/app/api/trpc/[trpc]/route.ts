import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { type NextRequest, NextResponse } from 'next/server';
import { log } from '@/core/logging/logger';
import { appRouter } from '@/server/trpc/root';
import { createContext } from '@/server/trpc/context';

export const dynamic = 'force-dynamic';

async function handler(req: NextRequest): Promise<Response> {
  const startedAt = performance.now();

  try {
    const ctx = await createContext(req);
    const response = await fetchRequestHandler({
      endpoint: '/api/trpc',
      req,
      router: appRouter,
      createContext: () => ctx,
      onError: ({ path, error }) => {
        log('error', 'trpc.request_failed', {
          requestId: ctx.requestId,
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
    if (ctx.requestId) response.headers.set('x-request-id', ctx.requestId);

    log('info', 'http.request_completed', {
      requestId: ctx.requestId,
      method: req.method,
      path: req.nextUrl.pathname,
      status: response.status,
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      userId: ctx.user?.id,
    });

    return response;
  } catch (error) {
    const requestId = req.headers.get('x-request-id') ?? undefined;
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
        headers: { 'cache-control': 'no-store' },
      }
    );
  }
}

export { handler as GET, handler as POST };
