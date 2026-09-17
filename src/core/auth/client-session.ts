'use client';

let accessToken: string | null = null;

export function getClientAccessToken(): string | null {
  return accessToken;
}

export function setClientAccessToken(token: string): void {
  accessToken = token;
}

export function clearClientAccessToken(): void {
  accessToken = null;
}

export function getAccessTokenExpiry(token: string): number | null {
  try {
    const payloadPart = token.split('.')[1];
    if (!payloadPart) return null;
    const payload = JSON.parse(atob(payloadPart.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}
