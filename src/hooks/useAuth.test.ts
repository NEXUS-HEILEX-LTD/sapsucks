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
});
