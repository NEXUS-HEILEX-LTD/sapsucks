import { serialize } from 'cookie';

function cookieName(name: string): string {
  return process.env.NODE_ENV === 'production' ? `__Host-${name}` : name;
}

export function getRefreshCookieName(): string {
  return cookieName('sapsucks-refresh');
}

export function getDeviceCookieName(): string {
  return cookieName('sapsucks-device');
}

function createCookie(name: string, value: string, expiresAt: Date): string {
  return serialize(name, value, {
    expires: expiresAt,
    httpOnly: true,
    maxAge: Math.max(
      0,
      Math.floor((expiresAt.getTime() - Date.now()) / 1000)
    ),
    path: '/',
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
  });
}

export function createRefreshCookie(token: string, expiresAt: Date): string {
  return createCookie(getRefreshCookieName(), token, expiresAt);
}

export function createDeviceCookie(token: string, expiresAt: Date): string {
  return createCookie(getDeviceCookieName(), token, expiresAt);
}

export function clearRefreshCookie(): string {
  return serialize(getRefreshCookieName(), '', {
    expires: new Date(0),
    httpOnly: true,
    maxAge: 0,
    path: '/',
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
  });
}
