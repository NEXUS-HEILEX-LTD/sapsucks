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
vi.mock('@/shared/db/client', () => ({
  db: {
    organization: { findUnique: vi.fn() },
    invWarehouse: { findFirst: async () => null },
    salesPriceList: { findFirst: async () => null },
  },
}));

import { authRouter } from '@/server/trpc/routers/auth';
import { createCallerFactory } from '@/server/trpc/trpc';
import { db } from '@/shared/db/client';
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

  function serveSettings(settings: Record<string, unknown> | undefined) {
    const result = queryResult(settings && { name: 'Acme', slug: 'acme', settings });
    trpcCalls.query.mockImplementation((path: string) =>
      path === 'admin.organization.get' ? result : path === 'auth.preferences' ? preferences : emptyPage);
  }

  async function savedSettings(container: HTMLElement) {
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    return (trpcCalls.mutate.mock.calls[0][1] as { settings: Record<string, unknown> }).settings;
  }

  const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement;

  it('numbers credit notes CN unless another prefix is saved', async () => {
    serveSettings({ documentPrefixes: { invoice: 'RE' } });
    const { container } = render(<OrganizationPage />);
    expect([field('Invoice prefix').value, field('Credit note prefix').value]).toEqual(['RE', 'CN']);

    fireEvent.change(field('Credit note prefix'), { target: { value: 'gs' } });

    expect((await savedSettings(container)).documentPrefixes).toEqual({
      quote: 'QT', order: 'SO', invoice: 'RE', creditNote: 'GS', purchaseOrder: 'PO',
    });
  });

  it('shows the saved company details and saves changed and cleared ones', async () => {
    serveSettings({
      address: { street: '1 Main Street', city: 'Springfield', country: 'US' },
      taxId: 'US-123',
      email: 'billing@example.com',
      phone: '+1 555 0100',
      paymentInstructions: 'Example Bank\nAccount 42',
    });
    const { container } = render(<OrganizationPage />);
    expect(['Street', 'City', 'State / region', 'Postal code', 'Country', 'Tax ID', 'Email', 'Phone', 'Payment instructions']
      .map((label) => field(label).value)).toEqual([
      '1 Main Street', 'Springfield', '', '', 'US', 'US-123', 'billing@example.com', '+1 555 0100', 'Example Bank\nAccount 42',
    ]);

    fireEvent.change(field('Postal code'), { target: { value: '62701' } });
    fireEvent.change(field('Phone'), { target: { value: ' ' } });

    expect(await savedSettings(container)).toMatchObject({
      address: { street: '1 Main Street', city: 'Springfield', state: '', zip: '62701', country: 'US' },
      taxId: 'US-123',
      email: 'billing@example.com',
      phone: null,
      paymentInstructions: 'Example Bank\nAccount 42',
    });
  });

  it('clears an address once every part of it is empty', async () => {
    serveSettings({ address: { city: 'Springfield' } });
    const { container } = render(<OrganizationPage />);

    fireEvent.change(field('City'), { target: { value: '' } });

    expect(await savedSettings(container)).toMatchObject({ address: null, taxId: null, email: null, paymentInstructions: null });
  });

  it('refuses a company email address the server would refuse', () => {
    render(<OrganizationPage />);
    const email = field('Email') as HTMLInputElement;
    const accepts = (value: string) => {
      fireEvent.change(email, { target: { value } });
      return email.checkValidity();
    };

    expect(accepts('billing@example.com')).toBe(true);
    expect(accepts('')).toBe(true);
    expect(accepts('billing')).toBe(false);
    expect(accepts('billing@example')).toBe(false);
  });

  // Valid values that the lists do not contain by themselves.
  it.each([
    ['Asia/Kolkata', 'en-IN'],
    ['America/Argentina/Buenos_Aires', 'de-DE-u-co-phonebk'],
    ['Europe/Lisbon', 'fr'],
  ])('shows the saved time zone %s and locale %s and saves them unchanged', async (timezone, locale) => {
    serveSettings({ timezone, locale });
    const { container } = render(<OrganizationPage />);

    expect(field('Time zone *').value).toBe(timezone);
    expect(field('Locale *').value).toBe(locale);
    expect(await savedSettings(container)).toMatchObject({ timezone, locale });
  });

  /** What the server uses for an organization with these stored settings. */
  async function inEffect(settings: Record<string, unknown>) {
    vi.mocked(db.organization.findUnique).mockResolvedValue({ settings } as never);
    const user = { id: 'user-1', email: 'owner@example.com', orgId: 'org-1', role: 'OWNER', permissions: [] };
    const { currency, locale, timezone, fiscalYearStartMonth, taxRate } =
      await createCallerFactory(authRouter)({ user }).preferences();
    return { currency, locale, timezone, fiscalYearStartMonth, taxRate };
  }

  it.each([
    ['no settings, like every new organization', {}],
    ['a time zone that does not exist', { timezone: 'Pacific' }],
    ['a fiscal year start that the server does not read', { fiscalYearStart: 7 }],
    ['settings of its own', { currency: 'EUR', locale: 'de-DE', timezone: 'Asia/Kolkata', fiscalYearStartMonth: 4, taxRate: 8.875 }],
  ])('shows what is in effect for an organization with %s, and saving changes none of it', async (_case, stored) => {
    const effective = await inEffect(stored);
    serveSettings(stored);
    const { container } = render(<OrganizationPage />);

    expect({
      currency: field('Base currency *').value,
      locale: field('Locale *').value,
      timezone: field('Time zone *').value,
      fiscalYearStartMonth: Number(field('Fiscal year starts').value),
      taxRate: Number(field('Default sales tax rate %').value),
    }).toEqual(effective);
    expect(await inEffect({ ...stored, ...(await savedSettings(container)) })).toEqual(effective);
  });

  it('shows the document prefixes that the server uses for a new organization', () => {
    serveSettings({});
    render(<OrganizationPage />);

    // A database test checks the numbers of a new organization against the same prefixes.
    expect(['Quote prefix', 'Sales order prefix', 'Invoice prefix', 'Purchase order prefix'].map((label) => field(label).value))
      .toEqual(['QT', 'SO', 'INV', 'PO']);
  });

  it('accepts no input before the settings have loaded', () => {
    serveSettings(undefined);
    const { container } = render(<OrganizationPage />);

    expect((container.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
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
