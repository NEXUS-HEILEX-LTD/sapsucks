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
    taxRate: query.data?.taxRate ?? 0,
    defaultWarehouseId: query.data?.defaultWarehouseId ?? null,
    defaultPriceListId: query.data?.defaultPriceListId ?? null,
    isLoading: query.isLoading,
    // With an error, the values above are only defaults.
    error: query.error,
    refetch: query.refetch,
  };
}
