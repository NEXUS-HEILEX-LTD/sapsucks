'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { httpBatchLink } from '@trpc/client';
import superjson from 'superjson';
import { useEffect, useRef, useState } from 'react';
import { trpc } from './client';
import { MAX_BATCH_SIZE } from './batch-size';
import { fetchFromApi } from './fetch';
import { getClientAccessToken } from '@/core/auth/client-session';
import { useAuth } from '@/hooks/useAuth';

function getBaseUrl() {
  if (typeof window !== 'undefined') return '';
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return `http://localhost:${process.env.PORT ?? 8877}`;
}

/**
 * Cached queries are keyed by procedure and input only, not by who asked. Signing out and in
 * again happens without a page load, so without this the next user (possibly of another
 * organization) would be served the previous user's lists and organization settings.
 */
export function useClearCacheWhenIdentityChanges(queryClient: QueryClient, identity: string | null) {
  const previous = useRef(identity);
  useEffect(() => {
    const before = previous.current;
    previous.current = identity;
    // Nothing private is cached while signed out, and by now the new user's first requests have
    // started (on every page load, when the session is restored). Clearing the cache here would
    // cancel them and leave the page loading forever.
    if (before === null || before === identity) return;
    queryClient.removeQueries({ type: 'inactive' });
    // What is still on screen is loaded again, as the new user.
    void queryClient.resetQueries({ type: 'active' });
  }, [identity, queryClient]);
}

export function TRPCProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  const [trpcClient] = useState(() =>
    trpc.createClient({
      links: [
        httpBatchLink({
          url: `${getBaseUrl()}/api/trpc`,
          transformer: superjson,
          maxItems: MAX_BATCH_SIZE,
          fetch: fetchFromApi,
          headers() {
            const token = getClientAccessToken();
            return token ? { authorization: `Bearer ${token}` } : {};
          },
        }),
      ],
    })
  );
  const { user } = useAuth();
  useClearCacheWhenIdentityChanges(queryClient, user ? `${user.orgId}:${user.id}` : null);

  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </trpc.Provider>
  );
}
