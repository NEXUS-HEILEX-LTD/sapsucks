import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthConfigurationError } from './jwt';
import { registrationMode } from './registration-mode';

describe('registrationMode', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['production', 'invite'],
    ['development', 'open'],
    ['test', 'open'],
  ])('without a setting, %s is %s', (environment, mode) => {
    vi.stubEnv('NODE_ENV', environment);
    expect(registrationMode()).toBe(mode);
    // Compose passes an empty value when the variable is not set.
    vi.stubEnv('REGISTRATION_MODE', ' ');
    expect(registrationMode()).toBe(mode);
  });

  it.each(['open', 'invite', 'closed'])('follows REGISTRATION_MODE=%s everywhere', (mode) => {
    vi.stubEnv('REGISTRATION_MODE', mode);
    expect(registrationMode()).toBe(mode);
    vi.stubEnv('NODE_ENV', 'production');
    expect(registrationMode()).toBe(mode);
  });

  it.each(['Open', 'invites', 'false'])('refuses the invalid value %s instead of guessing', (value) => {
    vi.stubEnv('REGISTRATION_MODE', value);
    expect(() => registrationMode()).toThrow(AuthConfigurationError);
    expect(() => registrationMode()).toThrow(`REGISTRATION_MODE must be open, invite or closed, not "${value}"`);
  });
});
