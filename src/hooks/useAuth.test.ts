/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useAuth, AuthProvider } from './useAuth';
import React from 'react';

// Mock localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] || null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  };
})();

Object.defineProperty(window, 'localStorage', { value: localStorageMock });

describe('useAuth', () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    localStorageMock.clear();
  });

  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(AuthProvider, null, children);

  describe('initial state', () => {
    it('starts with no user when no token in storage', () => {
      const { result } = renderHook(() => useAuth(), { wrapper });

      expect(result.current.user).toBeNull();
      expect(result.current.isAuthenticated).toBe(false);
      expect(result.current.isLoading).toBe(false);
    });
  });

  describe('setAuth', () => {
    it('stores tokens and user', () => {
      const { result } = renderHook(() => useAuth(), { wrapper });

      act(() => {
        result.current.setAuth({
          user: {
            id: 'user-123',
            email: 'test@example.com',
            name: 'Test User',
            orgId: 'org-456',
            role: 'ADMIN',
          },
          accessToken: 'access-token',
          refreshToken: 'refresh-token',
        });
      });

      expect(result.current.user).toEqual({
        id: 'user-123',
        email: 'test@example.com',
        name: 'Test User',
        orgId: 'org-456',
        role: 'ADMIN',
      });
      expect(result.current.isAuthenticated).toBe(true);
      expect(localStorageMock.setItem).toHaveBeenCalledWith(
        'accessToken',
        'access-token'
      );
      expect(localStorageMock.setItem).toHaveBeenCalledWith(
        'refreshToken',
        'refresh-token'
      );
    });
  });

  describe('clearAuth', () => {
    it('clears tokens and user', () => {
      const { result } = renderHook(() => useAuth(), { wrapper });

      act(() => {
        result.current.setAuth({
          user: {
            id: 'user-123',
            email: 'test@example.com',
            name: 'Test User',
            orgId: 'org-456',
            role: 'ADMIN',
          },
          accessToken: 'access-token',
          refreshToken: 'refresh-token',
        });
      });

      act(() => {
        result.current.clearAuth();
      });

      expect(result.current.user).toBeNull();
      expect(result.current.isAuthenticated).toBe(false);
      expect(localStorageMock.removeItem).toHaveBeenCalledWith('accessToken');
      expect(localStorageMock.removeItem).toHaveBeenCalledWith('refreshToken');
    });
  });

  describe('getAccessToken', () => {
    it('returns stored access token', () => {
      localStorageMock.setItem('accessToken', 'stored-token');

      const { result } = renderHook(() => useAuth(), { wrapper });

      expect(result.current.getAccessToken()).toBe('stored-token');
    });

    it('returns null when no token stored', () => {
      const { result } = renderHook(() => useAuth(), { wrapper });

      expect(result.current.getAccessToken()).toBeNull();
    });
  });

  describe('getRefreshToken', () => {
    it('returns stored refresh token', () => {
      localStorageMock.setItem('refreshToken', 'stored-refresh');

      const { result } = renderHook(() => useAuth(), { wrapper });

      expect(result.current.getRefreshToken()).toBe('stored-refresh');
    });
  });
});
