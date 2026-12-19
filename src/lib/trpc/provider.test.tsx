/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useClearCacheWhenIdentityChanges } from './provider';

/** The signed-in part of the app: it mounts, and starts loading, in the same commit as the identity changes. */
function Workspace({ load }: { load: () => Promise<string> }) {
  const query = useQuery({ queryKey: ['auth.preferences'], queryFn: load, retry: false });
  return <p>{query.data ?? 'Loading'}</p>;
}

function App({ identity, load }: { identity: string | null; load: () => Promise<string> }) {
  return (
    <Cache identity={identity}>{identity ? <Workspace load={load} /> : <p>Signed out</p>}</Cache>
  );
}

const queryClient = new QueryClient();

function Cache({ identity, children }: { identity: string | null; children: React.ReactNode }) {
  useClearCacheWhenIdentityChanges(queryClient, identity);
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe('useClearCacheWhenIdentityChanges', () => {
  it('drops what the previous user loaded when they sign out', () => {
    const client = new QueryClient();
    const { rerender } = renderHook(({ identity }) => useClearCacheWhenIdentityChanges(client, identity), {
      initialProps: { identity: 'org-a:user-1' as string | null },
    });
    client.setQueryData(['customers'], ['Acme']);

    rerender({ identity: 'org-a:user-1' });
    expect(client.getQueryData(['customers'])).toEqual(['Acme']);

    rerender({ identity: null });
    expect(client.getQueryData(['customers'])).toBeUndefined();
  });

  it('lets the first requests of a restored session finish', async () => {
    queryClient.clear();
    const load = vi.fn(async () => 'Settings of A');
    const { rerender } = render(<App identity={null} load={load} />);

    // A reload starts signed out; the session is then restored and the workspace appears.
    rerender(<App identity="org-a:user-1" load={load} />);

    expect(await screen.findByText('Settings of A')).toBeDefined();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('loads everything again when another user takes over without signing out first', async () => {
    queryClient.clear();
    let current = 'Settings of A';
    const load = vi.fn(async () => current);
    const { rerender } = render(<App identity="org-a:user-1" load={load} />);
    expect(await screen.findByText('Settings of A')).toBeDefined();
    queryClient.setQueryData(['customers'], ['Acme']);

    current = 'Settings of B';
    await act(async () => rerender(<App identity="org-b:user-2" load={load} />));

    expect(await screen.findByText('Settings of B')).toBeDefined();
    expect(queryClient.getQueryData(['customers'])).toBeUndefined();
  });
});
