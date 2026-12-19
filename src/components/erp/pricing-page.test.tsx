/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageOf, queryResult } from '@/test/trpc-mock';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));

vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', role: 'OWNER', permissions: ['*'] } }),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

import { PricingPage } from './pricing-page';

function respond(path: string, _input: unknown, options?: { enabled?: boolean }) {
  if (options?.enabled === false) return queryResult(undefined);
  switch (path) {
    case 'auth.preferences':
      return queryResult({ currency: 'USD', locale: 'en-US', timezone: 'UTC', defaultPriceListId: 'list-1' });
    case 'sales.pricing.priceLists.list':
      return queryResult(pageOf([{ id: 'list-1', name: 'Wholesale', currency: 'USD', isActive: true }]));
    case 'inventory.products.list':
      return queryResult(pageOf([{ id: 'product-1', name: 'Widget', sku: 'W-1' }]));
    default:
      return queryResult(pageOf([]));
  }
}

describe('PricingPage', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  it('sets a unit price with four decimals', async () => {
    const { container } = render(<PricingPage />);
    fireEvent.change(container.querySelector('#pricing-product')!, { target: { value: 'product-1' } });
    const unitPrice = screen.getByLabelText('Unit price *') as HTMLInputElement;
    fireEvent.change(unitPrice, { target: { value: '10.3333' } });

    expect(unitPrice.checkValidity()).toBe(true);
    fireEvent.submit(unitPrice.form!);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith('sales.pricing.prices.set', {
      priceListId: 'list-1', productId: 'product-1', unitPrice: 10.3333, minQuantity: 1,
    }));
  });
});
