/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearClientAccessToken, setClientAccessToken } from '@/core/auth/client-session';
import { queryResult } from '@/test/trpc-mock';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));

import { OrganizationDataSection } from './organization-data-section';

const organization = queryResult({ name: 'Acme & Söhne' });
let retention = queryResult({ days: 3_653 });
beforeEach(() => {
  retention = queryResult({ days: 3_653 });
  trpcCalls.query.mockReset().mockImplementation((path: string) =>
    (path === 'admin.organization.retention' ? retention : organization));
  trpcCalls.mutate.mockReset().mockResolvedValue({ success: true });
});

describe('exporting the organization', () => {
  const request = vi.fn();
  const { createObjectURL, revokeObjectURL } = URL;
  let saved: Array<{ name: string; bytes: number }>;

  beforeEach(() => {
    saved = [];
    let bytes = 0;
    URL.createObjectURL = (file: Blob) => { bytes = file.size; return 'blob:export'; };
    URL.revokeObjectURL = () => undefined;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) {
      saved.push({ name: this.download, bytes });
    });
    vi.stubGlobal('fetch', request.mockReset());
    setClientAccessToken('access-token');
  });
  afterEach(() => {
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    clearClientAccessToken();
  });

  const exportNow = () => {
    render(<OrganizationDataSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Download export' }));
  };

  it('saves the file the server sends', async () => {
    request.mockResolvedValue(new Response('{"tables":{}}', {
      headers: { 'content-disposition': 'attachment; filename="sapsucks-acme-2026-12-19.json"' },
    }));

    exportNow();

    expect((await screen.findByRole('status')).textContent).toContain('The export is complete');
    expect(request).toHaveBeenCalledWith('/api/organization/export', expect.objectContaining({
      method: 'POST',
      headers: { authorization: 'Bearer access-token' },
    }));
    expect(saved).toEqual([{ name: 'sapsucks-acme-2026-12-19.json', bytes: '{"tables":{}}'.length }]);
  });

  it('shows why the server refused', async () => {
    request.mockResolvedValue(Response.json({ error: 'An export of this organization is already running.' }, { status: 409 }));

    exportNow();

    expect((await screen.findByRole('alert')).textContent).toBe('An export of this organization is already running.');
    expect(saved).toEqual([]);
  });

  it('never saves an export that broke off', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"tables":{'));
        controller.error(new Error('connection reset'));
      },
    });
    request.mockResolvedValue(new Response(body));

    exportNow();

    expect((await screen.findByRole('alert')).textContent).toContain('broke off before it was complete');
    expect(saved).toEqual([]);
    expect(screen.getByRole('button', { name: 'Download export' })).toBeDefined();
  });
});

describe('closing the organization', () => {
  const closingForm = () => {
    render(<OrganizationDataSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Close organization…' }));
    fireEvent.change(screen.getByLabelText('Type “Acme & Söhne” to confirm'), { target: { value: 'Acme & Söhne' } });
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'my password' } });
    return screen.getByRole('button', { name: 'Close it and sign everyone out' });
  };

  it('asks for the name and password before it sends anything', async () => {
    const submit = closingForm();
    expect(trpcCalls.mutate).not.toHaveBeenCalled();

    trpcCalls.mutate.mockRejectedValue(new Error('Current password is incorrect'));
    fireEvent.click(submit);

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith('admin.organization.close', {
      organizationName: 'Acme & Söhne',
      currentPassword: 'my password',
    }));
    expect((await screen.findByRole('alert')).textContent).toBe('Current password is incorrect');
  });

  it.each([
    [3_653, 'after 3,653 days (about 10 years).'],
    [30, 'after 30 days.'],
    [0, 'at any time.'],
  ])('says when the data can be deleted if the retention period is %i days', (days, text) => {
    retention = queryResult({ days });
    render(<OrganizationDataSection />);
    expect(screen.getByText(/They can delete it for good/).textContent).toContain(`They can delete it for good ${text}`);
  });

  it('leaves the workspace once it is closed', async () => {
    const replace = vi.fn();
    vi.stubGlobal('location', { replace });
    try {
      fireEvent.click(closingForm());
      await waitFor(() => expect(replace).toHaveBeenCalledWith('/login?closed=1'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('forgets what was typed when cancelled', () => {
    closingForm();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Your password')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close organization…' }));

    expect((screen.getByLabelText('Your password') as HTMLInputElement).value).toBe('');
    expect(trpcCalls.mutate).not.toHaveBeenCalled();
  });
});
