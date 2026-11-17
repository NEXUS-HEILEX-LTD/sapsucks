'use client';

import { trpc } from '@/lib/trpc/client';

export function useOrganizationPreferences() {
  const query = trpc.auth.preferences.useQuery(undefined, {
    retry: false,
    staleTime: 5 * 60_000,
  });
  return {
    currency: query.data?.currency ?? 'USD',
    locale: query.data?.locale ?? 'en-US',
    timezone: query.data?.timezone ?? 'UTC',
    fiscalYearStartMonth: query.data?.fiscalYearStartMonth ?? 1,
    isLoading: query.isLoading,
  };
}
