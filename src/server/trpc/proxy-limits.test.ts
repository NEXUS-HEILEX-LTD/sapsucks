import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_PACKED_LENGTH } from '@/modules/imports/kinds';
import { appRouter } from './root';

// Calls that neither check a secret nor create an account. Anything else in the auth router must be in
// the stricter limits of deploy/proxy/routes.yml, which knows the calls by name.
const NORMAL_USE = ['auth.logout', 'auth.logoutAll', 'auth.me', 'auth.preferences'];

describe('production proxy', () => {
  const routes = readFileSync(join(process.cwd(), 'deploy/proxy/routes.yml'), 'utf8');

  it('accepts the largest file that can be imported', () => {
    const limit = Number(/maxRequestBodyBytes: (\d+)/.exec(routes)?.[1]);
    // Besides the file, the request has a few names and the key of the check.
    expect(MAX_PACKED_LENGTH + 1_000).toBeLessThan(limit);
  });

  it('limits every call that checks a secret or creates an account', () => {
    const signIn = /\$signIn := `([^`]+)`/.exec(routes)?.[1];
    const refresh = /PathRegexp\(`(auth\\\.refresh)`\)/.exec(routes)?.[1];
    expect(signIn).toBeTruthy();
    expect(refresh).toBeTruthy();
    const limited = new RegExp(`${signIn}|${refresh}`);

    const calls = Object.keys(appRouter._def.procedures);
    const authCalls = calls.filter((path) => path.startsWith('auth.'));
    expect(authCalls).toContain('auth.login');
    expect(authCalls.filter((path) => !limited.test(`/api/trpc/${path}`)).sort()).toEqual(NORMAL_USE);
    expect(calls.filter((path) => !path.startsWith('auth.') && limited.test(`/api/trpc/${path}`))).toEqual([
      'admin.organization.close',
    ]);
  });
});
