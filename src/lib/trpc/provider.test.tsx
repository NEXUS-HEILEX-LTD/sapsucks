/**
 * @vitest-environment jsdom
 */
import { renderHook } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { useClearCacheWhenIdentityChanges } from './provider';

describe('useClearCacheWhenIdentityChanges', () => {
  it("drops one user's cached data when they sign out, so the next user never sees it", () => {
    const queryClient = new QueryClient();
    const { rerender } = renderHook(
      ({ identity }: { identity: string | null }) => useClearCacheWhenIdentityChanges(queryClient, identity),
      { initialProps: { identity: 'org-a:user-a' as string | null } }
    );
    queryClient.setQueryData(['auth', 'preferences'], { currency: 'EUR', timezone: 'Europe/Berlin' });

    rerender({ identity: 'org-a:user-a' });
    expect(queryClient.getQueryData(['auth', 'preferences'])).toBeDefined();

    rerender({ identity: null });
    expect(queryClient.getQueryData(['auth', 'preferences'])).toBeUndefined();

    queryClient.setQueryData(['auth', 'preferences'], { currency: 'EUR' });
    rerender({ identity: 'org-b:user-b' });
    expect(queryClient.getQueryData(['auth', 'preferences'])).toBeUndefined();
  });
});
