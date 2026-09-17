import { serialize } from 'cookie';

const DEVELOPMENT_COOKIE_NAME = 'sapsucks-refresh';
const PRODUCTION_COOKIE_NAME = '__Host-sapsucks-refresh';

export function getRefreshCookieName(): string {
  return process.env.NODE_ENV === 'production'
    ? PRODUCTION_COOKIE_NAME
    : DEVELOPMENT_COOKIE_NAME;
}

export function createRefreshCookie(
  token: string,
  expiresAt: Date
): string {
  return serialize(getRefreshCookieName(), token, {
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
