'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import {
  clearClientAccessToken,
  getAccessTokenExpiry,
  getClientAccessToken,
  setClientAccessToken,
} from '@/core/auth/client-session';
import { getSessionClient } from '@/lib/trpc/session-client';

interface User {
  id: string;
  email: string;
  name: string;
  orgId: string;
  role: string;
  permissions: string[];
  mustChangePassword: boolean;
}

interface AuthResult {
  user: User;
  accessToken: string;
}

interface AuthContextValue {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  setAuth: (auth: AuthResult) => void;
  clearAuth: () => void;
  getAccessToken: () => string | null;
  refreshAuth: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
let refreshInFlight: Promise<AuthResult> | null = null;

function requestSessionRefresh(): Promise<AuthResult> {
  if (!refreshInFlight) {
    refreshInFlight = getSessionClient()
      .auth.refresh.mutate()
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

function removeLegacyStoredTokens(): void {
  // Remove tokens written by versions prior to the HttpOnly-cookie migration.
  localStorage.removeItem('accessToken');
  localStorage.removeItem('refreshToken');
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [accessTokenExpiresAt, setAccessTokenExpiresAt] = useState<number | null>(
    null
  );

  const setAuth = useCallback((auth: AuthResult) => {
    setUser(auth.user);
    setClientAccessToken(auth.accessToken);
    setAccessTokenExpiresAt(getAccessTokenExpiry(auth.accessToken));
    if (typeof window !== 'undefined') removeLegacyStoredTokens();
  }, []);

  const clearAuth = useCallback(() => {
    setUser(null);
    clearClientAccessToken();
    setAccessTokenExpiresAt(null);
    if (typeof window !== 'undefined') removeLegacyStoredTokens();
  }, []);

  const refreshAuth = useCallback(async () => {
    try {
      const session = await requestSessionRefresh();
      setAuth(session);
      return true;
    } catch {
      clearAuth();
      return false;
    }
  }, [clearAuth, setAuth]);

  useEffect(() => {
    let active = true;
    removeLegacyStoredTokens();

    void requestSessionRefresh()
      .then((session) => {
        if (active) setAuth(session);
      })
      .catch(() => {
        if (active) clearAuth();
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [clearAuth, setAuth]);

  useEffect(() => {
    if (!user) return;
    const refreshAt = (accessTokenExpiresAt ?? Date.now() + 10 * 60_000) - 60_000;
    const delay = Math.min(
      2_147_000_000,
      Math.max(5_000, refreshAt - Date.now())
    );
    const timeout = window.setTimeout(() => void refreshAuth(), delay);
    return () => window.clearTimeout(timeout);
  }, [accessTokenExpiresAt, refreshAuth, user]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        user &&
        (!accessTokenExpiresAt || accessTokenExpiresAt - Date.now() < 120_000)
      ) {
        void refreshAuth();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () =>
      document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [accessTokenExpiresAt, refreshAuth, user]);

  const value: AuthContextValue = {
    user,
    isAuthenticated: !!user,
    isLoading,
    setAuth,
    clearAuth,
    getAccessToken: getClientAccessToken,
    refreshAuth,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
