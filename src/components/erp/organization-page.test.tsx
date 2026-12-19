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

import { OrganizationPage } from './organization-page';

// React Query hands out the same data object until it refetches; so do these stand-ins.
const organization = queryResult({
  name: 'Acme',
  slug: 'acme',
  settings: {
    currency: 'USD', locale: 'en-US', timezone: 'UTC', taxRate: 8, fiscalYearStartMonth: 1,
    defaultWarehouseId: 'wh-1', defaultPriceListId: 'list-p',
  },
});
// The configured price list is inactive, so no default list is in effect right now.
const preferences = queryResult({
  currency: 'USD', locale: 'en-US', timezone: 'UTC', defaultWarehouseId: 'wh-1', defaultPriceListId: null,
});
const emptyPage = queryResult(pageOf([]));

describe('OrganizationPage', () => {
  beforeEach(() => {
    trpcCalls.mutate.mockReset().mockResolvedValue({});
    trpcCalls.query.mockReset().mockImplementation((path: string) => {
      if (path === 'admin.organization.get') return organization;
      if (path === 'auth.preferences') return preferences;
      return emptyPage;
    });
  });

  it('resends the configured defaults, not the ones in effect, when other settings are saved', async () => {
    const { container } = render(<OrganizationPage />);
    await waitFor(() => expect((screen.getByLabelText(/Organization name/i) as HTMLInputElement).value).toBe('Acme'));

    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('admin.organization.update', expect.objectContaining({
      settings: expect.objectContaining({ defaultWarehouseId: 'wh-1', defaultPriceListId: 'list-p', taxRate: 8 }),
    }));
  });

  it('drops unsaved edits when reset, even when the saved settings have not changed', async () => {
    render(<OrganizationPage />);
    const name = () => screen.getByLabelText(/Organization name/i) as HTMLInputElement;
    await waitFor(() => expect(name().value).toBe('Acme'));
    fireEvent.change(name(), { target: { value: 'Typo' } });
    expect(name().value).toBe('Typo');

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));

    expect(name().value).toBe('Acme');
  });
});
