'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from './useAuth';

/**
 * Keeps pages to signed-in people: everyone else is sent to sign in, or to replace a temporary
 * password first. Returns whether the page may be shown.
 */
export function useRequireSession(): boolean {
  const router = useRouter();
  const { user, isAuthenticated, isLoading } = useAuth();
  const mustChangePassword = user?.mustChangePassword === true;

  useEffect(() => {
    if (isLoading) return;
    if (!isAuthenticated) router.replace('/login');
    else if (mustChangePassword) router.replace('/change-password');
  }, [isAuthenticated, isLoading, mustChangePassword, router]);

  return !isLoading && isAuthenticated && !mustChangePassword;
}
