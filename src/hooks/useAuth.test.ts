/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const refreshMutation = vi.hoisted(() => vi.fn());
vi.mock('@/lib/trpc/session-client', () => ({
  getSessionClient: () => ({
    auth: { refresh: { mutate: refreshMutation } },
  }),
}));

import { AuthProvider, useAuth } from './useAuth';

const session = {
  user: {
    id: 'user-1',
    email: 'test@example.com',
    name: 'Test User',
    orgId: 'org-1',
    role: 'ADMIN',
    permissions: ['sales.*'],
    mustChangePassword: false,
  },
  accessToken:
    'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjQxMDI0NDQ4MDB9.signature-placeholder',
};

const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(AuthProvider, null, children);

describe('useAuth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('starts loading, then remains anonymous when no cookie session exists', async () => {
    refreshMutation.mockRejectedValue(new Error('UNAUTHORIZED'));
    const { result } = renderHook(() => useAuth(), { wrapper });

    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.user).toBeNull();
    expect(result.current.isAuthenticated).toBe(false);
  });

  it('restores a cookie-backed session without writing either token to localStorage', async () => {
    localStorage.setItem('accessToken', 'legacy-access-token');
    localStorage.setItem('refreshToken', 'legacy-refresh-token');
    refreshMutation.mockResolvedValue(session);

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));

    expect(result.current.user).toEqual(session.user);
    expect(result.current.getAccessToken()).toBe(session.accessToken);
    expect(localStorage.getItem('accessToken')).toBeNull();
    expect(localStorage.getItem('refreshToken')).toBeNull();
  });

  it('keeps a newly issued access token in memory only', async () => {
    refreshMutation.mockRejectedValue(new Error('UNAUTHORIZED'));
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => result.current.setAuth(session));

    expect(result.current.user).toEqual(session.user);
    expect(result.current.getAccessToken()).toBe(session.accessToken);
    expect(localStorage.length).toBe(0);
  });

  it('clears in-memory authority without needing access to the HttpOnly cookie', async () => {
    refreshMutation.mockResolvedValue(session);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));

    act(() => result.current.clearAuth());

    expect(result.current.user).toBeNull();
    expect(result.current.getAccessToken()).toBeNull();
  });

  it('exposes an explicit refresh operation for a live cookie session', async () => {
    refreshMutation.mockRejectedValueOnce(new Error('UNAUTHORIZED'));
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    refreshMutation.mockResolvedValueOnce(session);

    await expect(result.current.refreshAuth()).resolves.toBe(true);
    await waitFor(() => expect(result.current.user).toEqual(session.user));
  });

  it('never lets two tabs refresh at the same time', async () => {
    // Tabs share the refresh cookie, and the server revokes the whole session when a rotated
    // token is presented again, so concurrent refreshes from two tabs would log both out.
    // A FIFO lock manager standing in for the browser's Web Locks API, shared by both "tabs".
    let tail: Promise<unknown> = Promise.resolve();
    const request = vi.fn((_name: string, callback: () => Promise<unknown>) => {
      const run = tail.then(() => callback());
      tail = run.catch(() => undefined);
      return run;
    });
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });

    let active = 0;
    let maxActive = 0;
    refreshMutation.mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return session;
    });

    try {
      // Each tab has its own copy of the module (its own in-flight refresh and access token).
      vi.resetModules();
      const tabA = await import('./useAuth');
      vi.resetModules();
      const tabB = await import('./useAuth');
      const tab = (module: typeof tabA) =>
        renderHook(() => module.useAuth(), {
          wrapper: ({ children }: { children: React.ReactNode }) =>
            React.createElement(module.AuthProvider, null, children),
        });

      const [a, b] = [tab(tabA), tab(tabB)];
      await waitFor(() => {
        expect(a.result.current.isAuthenticated).toBe(true);
        expect(b.result.current.isAuthenticated).toBe(true);
      });

      expect(refreshMutation).toHaveBeenCalledTimes(2);
      expect(maxActive).toBe(1);
      expect(request).toHaveBeenCalledWith('sapsucks-session-refresh', expect.any(Function));
    } finally {
      Reflect.deleteProperty(navigator, 'locks');
    }
  });
});
