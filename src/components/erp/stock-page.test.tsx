/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageOf, queryResult } from '@/test/trpc-mock';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));

vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', role: 'OWNER', permissions: ['*'] } }),
}));

import { StockPage } from './stock-page';

function respond(path: string, _input: unknown, options?: { enabled?: boolean }) {
  if (options?.enabled === false) return queryResult(undefined);
  switch (path) {
    case 'auth.preferences':
      return queryResult({ currency: 'USD', locale: 'en-US', timezone: 'UTC', defaultWarehouseId: 'wh-1' });
    case 'inventory.warehouses.list':
      return queryResult(pageOf([{ id: 'wh-1', name: 'Main', code: 'MAIN' }, { id: 'wh-2', name: 'Overflow', code: 'OVF' }]));
    case 'inventory.products.list':
      return queryResult(pageOf([{ id: 'product-1', name: 'Widget', sku: 'W-1' }]));
    default:
      return queryResult(pageOf([]));
  }
}

describe('StockPage transfers', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  it('transfers a quantity with four decimals', async () => {
    render(<StockPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Transfer stock' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(dialog.querySelector('#transfer-to')!, { target: { value: 'wh-2' } });
    fireEvent.change(dialog.querySelector('#transfer-product')!, { target: { value: 'product-1' } });
    const quantity = within(dialog).getByLabelText('Quantity *') as HTMLInputElement;
    fireEvent.change(quantity, { target: { value: '2.3333' } });

    expect(quantity.checkValidity()).toBe(true);
    fireEvent.submit(quantity.form!);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith('inventory.stock.transfer', {
      fromWarehouseId: 'wh-1', toWarehouseId: 'wh-2', productId: 'product-1', quantity: 2.3333, reason: undefined,
    }));
  });
});
