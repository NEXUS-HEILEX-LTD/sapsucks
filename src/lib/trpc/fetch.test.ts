import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchFromApi } from './fetch';

function answer(body: string, status: number, contentType: string) {
  const fetchMock = vi.fn(async () => new Response(body, { status, headers: { 'content-type': contentType } }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('fetchFromApi', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [429, 'Too Many Requests', /wait a minute/],
    [413, 'Request Entity Too Large', /too large/],
    [502, 'Bad Gateway', /cannot be reached/],
  ])('explains a %i from the proxy', async (status, body, message) => {
    answer(body, status, 'text/plain; charset=utf-8');
    await expect(fetchFromApi('/api/trpc/auth.login')).rejects.toThrow(message);
  });

  it('leaves the errors of the API to its client', async () => {
    const fetchMock = answer('{"error":{}}', 429, 'application/json');
    const response = await fetchFromApi('/api/trpc/auth.login', { method: 'POST' });
    expect(response.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledWith('/api/trpc/auth.login', { method: 'POST', credentials: 'same-origin' });
  });
});
