import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearRefreshCookie,
  createDeviceCookie,
  createRefreshCookie,
  getDeviceCookieName,
  getRefreshCookieName,
} from './cookies';

describe('authentication cookies', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is HttpOnly and same-site in development', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const cookie = createRefreshCookie(
      'opaque-token',
      new Date(Date.now() + 60_000)
    );

    expect(getRefreshCookieName()).toBe('sapsucks-refresh');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Secure');
  });

  it('uses Secure __Host semantics in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const cookie = createRefreshCookie(
      'opaque-token',
      new Date(Date.now() + 60_000)
    );

    expect(getRefreshCookieName()).toBe('__Host-sapsucks-refresh');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Domain=');
  });

  it('gives the known-device cookie the same protection', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const cookie = createDeviceCookie('a.b~c.d', new Date(Date.now() + 60_000));

    expect(getDeviceCookieName()).toBe('__Host-sapsucks-device');
    expect(cookie).toMatch(/^__Host-sapsucks-device=a\.b~c\.d; /);
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) {
      expect(cookie).toContain(attribute);
    }
  });

  it('clears the cookie without retaining the previous secret', () => {
    const cookie = clearRefreshCookie();
    expect(cookie).toContain('Max-Age=0');
    expect(cookie).not.toContain('opaque-token');
  });
});
