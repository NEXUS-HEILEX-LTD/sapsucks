/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const trpcCalls = vi.hoisted(() => ({
  query: vi.fn(),
  mutate: vi.fn(),
}));

// A tRPC proxy: any path resolves, and useQuery/useMutation delegate to the spies above.
vi.mock('@/lib/trpc/client', () => {
  const make = (path: string[]): unknown => new Proxy(() => undefined, {
    get(_target, property: string) {
      if (property === 'useQuery') {
        return (input: unknown, options?: { enabled?: boolean }) => trpcCalls.query(path.join('.'), input, options);
      }
      if (property === 'useMutation') {
        return () => ({
          mutateAsync: (input: unknown) => trpcCalls.mutate(path.join('.'), input),
          mutate: (input: unknown) => trpcCalls.mutate(path.join('.'), input),
          isPending: false,
          error: null,
          reset: () => undefined,
        });
      }
      if (property === 'useUtils') return () => ({ invalidate: async () => undefined });
      return make([...path, property]);
    },
  });
  return { trpc: make([]) };
});

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', role: 'OWNER', permissions: ['*'] } }),
}));

import { resourceConfigs } from './configs';
import { ResourcePage } from './resource-page';

const purchaseOrder = {
  id: 'po-1',
  orderNumber: 'PO-000001',
  vendorId: 'vendor-1',
  warehouseId: 'wh-1',
  taxRate: '8',
  vendor: { name: 'Acme Supply' },
  lines: [
    { id: 'line-2', lineNumber: 2, quantity: '3', quantityReceived: '3', quantityBilled: '3', unitCost: '4.5', product: { name: 'Bracket', sku: 'BR-2' } },
    { id: 'line-1', lineNumber: 1, quantity: '5', quantityReceived: '2', quantityBilled: '0', unitCost: '8', product: { name: 'Widget', sku: 'W-1' } },
  ],
};

function result(data: unknown) {
  return { data, error: null, isLoading: false, isFetching: false, refetch: async () => undefined };
}

function page(rows: unknown[]) {
  return { data: rows, total: rows.length, page: 1, pageSize: 20, totalPages: 1 };
}

function respond(path: string, input: Record<string, unknown> | undefined, options?: { enabled?: boolean }) {
  if (options?.enabled === false) return result(undefined);
  switch (path) {
    case 'auth.preferences':
      return result({ currency: 'USD', locale: 'en-US', timezone: 'UTC' });
    case 'purchasing.purchaseOrders.list':
      return result(page([purchaseOrder]));
    case 'purchasing.purchaseOrders.getById':
      return result(input?.id === 'po-1' ? purchaseOrder : undefined);
    case 'inventory.warehouses.list':
      return result(page([{ id: 'wh-1', name: 'Main', code: 'MAIN' }]));
    case 'purchasing.vendors.list':
      return result(page([{ id: 'vendor-1', name: 'Acme Supply', code: 'ACME' }]));
    default:
      return result(page([]));
  }
}

function pick(container: HTMLElement, selector: string, value: string) {
  const element = container.querySelector(selector) as HTMLSelectElement | HTMLInputElement | null;
  expect(element, selector).not.toBeNull();
  fireEvent.change(element!, { target: { value } });
  return element!;
}

describe('receipt and bill forms', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  it('receives against lines picked from the chosen purchase order', async () => {
    const { container } = render(<ResourcePage config={resourceConfigs.receipts} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New goods receipt' })[0]);

    const lineSelect = container.querySelector('#line-0-orderLineId') as HTMLSelectElement;
    expect(lineSelect.disabled).toBe(true);

    pick(container, '#resource-orderId', 'po-1');
    expect((container.querySelector('#resource-warehouseId') as HTMLSelectElement).value).toBe('wh-1');
    const options = [...(container.querySelector('#line-0-orderLineId') as HTMLSelectElement).options];
    expect(options.map((option) => [option.textContent, option.disabled])).toEqual([
      ['Select purchase order line', false],
      ['#1 · Widget (W-1) · 3 to receive', false],
      ['#2 · Bracket (BR-2) · 0 to receive', true],
    ]);

    pick(container, '#line-0-orderLineId', 'line-1');
    expect((container.querySelector('#line-0-quantity') as HTMLInputElement).value).toBe('3');
    pick(container, '#line-0-quantity', '2');

    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('purchasing.receipts.create', {
      orderId: 'po-1',
      warehouseId: 'wh-1',
      lines: [{ orderLineId: 'line-1', quantity: 2 }],
    });
  });

  it('bills every open line of a purchase order and fills its vendor and tax rate', async () => {
    const { container } = render(<ResourcePage config={resourceConfigs.bills} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New vendor bill' })[0]);

    pick(container, '#resource-orderId', 'po-1');
    expect((container.querySelector('#resource-vendorId') as HTMLSelectElement).value).toBe('vendor-1');
    expect((container.querySelector('#resource-taxRate') as HTMLInputElement).value).toBe('8');

    fireEvent.click(screen.getByRole('button', { name: 'Use all 1 open line' }));
    expect((container.querySelector('#line-0-orderLineId') as HTMLSelectElement).value).toBe('line-1');
    expect((container.querySelector('#line-0-quantity') as HTMLInputElement).value).toBe('2');
    expect((container.querySelector('#line-0-unitCost') as HTMLInputElement).value).toBe('8');
    expect(container.querySelector('#line-1-orderLineId')).toBeNull();
  });

  it('clears picked lines when the purchase order changes', () => {
    const { container } = render(<ResourcePage config={resourceConfigs.receipts} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New goods receipt' })[0]);

    pick(container, '#resource-orderId', 'po-1');
    pick(container, '#line-0-orderLineId', 'line-1');
    pick(container, '#resource-orderId', '');

    expect((container.querySelector('#line-0-orderLineId') as HTMLSelectElement).value).toBe('');
    expect((container.querySelector('#line-0-quantity') as HTMLInputElement).value).toBe('');
  });
});
