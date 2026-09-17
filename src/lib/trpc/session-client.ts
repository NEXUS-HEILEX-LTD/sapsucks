'use client';

import { createTRPCClient, httpLink, type TRPCClient } from '@trpc/client';
import superjson from 'superjson';
import type { AppRouter } from '@/server/trpc/root';

let sessionClient: TRPCClient<AppRouter> | null = null;

export function getSessionClient() {
  if (!sessionClient) {
    sessionClient = createTRPCClient<AppRouter>({
      links: [
        httpLink({
          url: '/api/trpc',
          transformer: superjson,
          fetch(url, options) {
            return fetch(url, { ...options, credentials: 'same-origin' });
          },
        }),
      ],
    });
  }

  return sessionClient;
}
