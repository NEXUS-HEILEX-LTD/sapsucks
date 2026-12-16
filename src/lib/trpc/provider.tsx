'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { httpBatchLink } from '@trpc/client';
import superjson from 'superjson';
import { useEffect, useRef, useState } from 'react';
import { trpc } from './client';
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
    if (previous.current === identity) return;
    previous.current = identity;
    queryClient.clear();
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
          fetch(url, options) {
            return fetch(url, { ...options, credentials: 'same-origin' });
          },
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
