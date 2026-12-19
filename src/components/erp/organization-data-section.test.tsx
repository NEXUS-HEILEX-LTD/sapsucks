/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearClientAccessToken, setClientAccessToken } from '@/core/auth/client-session';
import { OrganizationDataSection } from './organization-data-section';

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
