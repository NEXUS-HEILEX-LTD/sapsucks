import { afterEach, describe, expect, it, vi } from 'vitest';
import { isKnownDevice, rememberDevice } from './known-device';

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 19);

describe('known devices', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('recognises a browser for the accounts that signed in there, and no others', () => {
    const first = rememberDevice(null, 'a@example.com', now);
    const second = rememberDevice(first.token, 'b@example.com', now + DAY);

    expect(isKnownDevice(second.token, 'a@example.com', now + DAY)).toBe(true);
    expect(isKnownDevice(second.token, 'b@example.com', now + DAY)).toBe(true);
    expect(isKnownDevice(second.token, 'c@example.com', now + DAY)).toBe(false);
    expect(isKnownDevice(null, 'a@example.com', now)).toBe(false);
    expect(second.token).not.toContain('example');
  });

  it('cannot be forged, altered or extended by the browser', () => {
    const { token } = rememberDevice(null, 'a@example.com', now);
    const digest = token.slice(token.indexOf('.') + 1);
    const later = (now + 1_000 * DAY).toString(36);

    expect(isKnownDevice(`${later}.${digest}`, 'a@example.com', now)).toBe(false);
    expect(isKnownDevice(`${later}.${'A'.repeat(43)}`, 'a@example.com', now)).toBe(false);
    expect(isKnownDevice('not a token~~.', 'a@example.com', now)).toBe(false);

    vi.stubEnv('JWT_SECRET', 'another-secret-with-at-least-32-characters');
    expect(isKnownDevice(token, 'a@example.com', now)).toBe(false);
  });

  it('expires, and every sign-in extends it', () => {
    const first = rememberDevice(null, 'a@example.com', now);
    expect(first.expiresAt).toEqual(new Date(now + 180 * DAY));
    expect(isKnownDevice(first.token, 'a@example.com', now + 179 * DAY)).toBe(true);
    expect(isKnownDevice(first.token, 'a@example.com', now + 180 * DAY)).toBe(false);

    const again = rememberDevice(first.token, 'a@example.com', now + 100 * DAY);
    expect(again.token).not.toContain('~');
    expect(isKnownDevice(again.token, 'a@example.com', now + 200 * DAY)).toBe(true);
  });

  it('remembers the five accounts used last and drops what it did not write', () => {
    let token: string | null = 'garbage~<script>';
    for (let index = 1; index <= 6; index += 1) {
      token = rememberDevice(token, `user${index}@example.com`, now).token;
    }

    expect(token!.split('~')).toHaveLength(5);
    expect(token).not.toContain('garbage');
    expect(isKnownDevice(token, 'user1@example.com', now)).toBe(false);
    expect(isKnownDevice(token, 'user2@example.com', now)).toBe(true);
    expect(isKnownDevice(token, 'user6@example.com', now)).toBe(true);
  });
});
