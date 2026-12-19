/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageOf, queryResult } from '@/test/trpc-mock';

/*
 * The warehouse and price-list forms together with the services that save them. Organization
 * settings name the default; it can change there, or through another record, while a form is open.
 */
const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
const stored = vi.hoisted(() => ({ record: {} as Record<string, unknown>, settings: {} as Record<string, unknown> }));

vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', role: 'OWNER', permissions: ['*'] } }),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('@/shared/db/client', () => {
  const records = {
    findFirst: async () => stored.record,
    findUniqueOrThrow: async () => stored.record,
    update: async () => stored.record,
    updateMany: async () => ({ count: 0 }),
  };
  const db = {
    $transaction: (callback: (tx: unknown) => unknown) => callback(db),
    invWarehouse: records,
    salesPriceList: records,
    organization: {
      findUnique: async () => ({ settings: stored.settings }),
      update: async ({ data }: { data: { settings: Record<string, unknown> } }) => { stored.settings = data.settings; },
    },
    auditLog: { create: async () => undefined },
  };
  return { db };
});

import { WarehouseService } from '@/modules/inventory/warehouses/service';
import { PricingService } from '@/modules/sales/pricing/service';
import { resourceConfigs } from './configs';
import { ResourcePage } from './resource-page';

const record = { id: 'record-1', code: 'EAST', name: 'East', currency: 'USD', isActive: true, address: null, validFrom: null, validTo: null };

describe.each([
  ['warehouse', resourceConfigs.warehouses, 'defaultWarehouseId'],
  ['price list', resourceConfigs.pricing, 'defaultPriceListId'],
] as const)('default checkbox of a %s', (noun, config, key) => {
  beforeEach(() => {
    trpcCalls.query.mockReset();
    trpcCalls.mutate.mockReset().mockImplementation((_path: string, { id, ...input }: { id: string }) =>
      key === 'defaultWarehouseId'
        ? new WarehouseService().update('org-1', id, input)
        : new PricingService().updatePriceList('org-1', id, input));
  });

  /** Opens the form of the record, which is the default or not at that moment. */
  function openForm(isDefault: boolean) {
    stored.record = { ...record, isDefault };
    stored.settings = { [key]: isDefault ? record.id : 'record-2' };
    const opened = stored.record;
    trpcCalls.query.mockImplementation((path: string) =>
      queryResult(path === config.listProcedure ? pageOf([opened]) : path === config.detailProcedure ? opened : undefined));
    const { container } = render(<ResourcePage config={config} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: `Edit ${noun}` }));
    return container;
  }

  /** Somebody else makes the record the default, or makes another one the default instead. */
  function changeDefaultElsewhere(isDefault: boolean) {
    stored.record = { ...stored.record, isDefault };
    stored.settings = { [key]: isDefault ? record.id : 'record-2' };
  }

  async function save(container: HTMLElement) {
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }

  const rename = (container: HTMLElement) =>
    fireEvent.change(container.querySelector('#resource-name')!, { target: { value: 'East Side' } });
  const checkbox = (container: HTMLElement) => container.querySelector('#resource-isDefault') as HTMLInputElement;

  it('keeps the record the default when it became that while the form was open', async () => {
    const form = openForm(false);
    changeDefaultElsewhere(true);
    rename(form);
    await save(form);

    expect(stored.settings).toEqual({ [key]: record.id });
  });

  it('keeps another record the default when it became that while the form was open', async () => {
    const form = openForm(true);
    changeDefaultElsewhere(false);
    rename(form);
    await save(form);

    expect(stored.settings).toEqual({ [key]: 'record-2' });
  });

  it('makes the record the default when its checkbox is ticked', async () => {
    const form = openForm(false);
    fireEvent.click(checkbox(form));
    await save(form);

    expect(stored.settings).toEqual({ [key]: record.id });
  });

  it('clears the default when its checkbox is unticked', async () => {
    const form = openForm(true);
    fireEvent.click(checkbox(form));
    await save(form);

    expect(stored.settings).toEqual({ [key]: null });
  });
});
