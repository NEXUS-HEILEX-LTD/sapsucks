import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRegister, mockRecoverOwner, mockRotateOwnerRecoveryCode, mockLogin, mockRefreshTokens, mockChangePassword, mockLogout, mockLogoutAll } =
  vi.hoisted(() => ({
    mockRegister: vi.fn(),
    mockRecoverOwner: vi.fn(),
    mockRotateOwnerRecoveryCode: vi.fn(),
    mockLogin: vi.fn(),
    mockRefreshTokens: vi.fn(),
    mockChangePassword: vi.fn(),
    mockLogout: vi.fn(),
    mockLogoutAll: vi.fn(),
  }));

vi.mock('@/core/auth/service', () => ({
  AuthService: class MockAuthService {
    register = mockRegister;
    recoverOwner = mockRecoverOwner;
    rotateOwnerRecoveryCode = mockRotateOwnerRecoveryCode;
    login = mockLogin;
    refreshTokens = mockRefreshTokens;
    changePassword = mockChangePassword;
    logoutByRefreshToken = mockLogout;
    logoutAllByRefreshToken = mockLogoutAll;
  },
  AuthError: class AuthError extends Error {
    constructor(
      message: string,
      public code = 'INVALID_CREDENTIALS'
    ) {
      super(message);
      this.name = 'AuthError';
    }
  },
}));

import { isKnownDevice } from '@/core/auth/known-device';
import { resetRateLimitsForTests } from '@/core/security/rate-limit';
import { appRouter } from '../root';
import { createCallerFactory, type Context } from '../trpc';
import { AuthError } from '@/core/auth/service';

const session = {
  user: {
    id: 'user-1',
    email: 'test@example.com',
    name: 'Test User',
    orgId: 'org-1',
    role: 'OWNER',
    permissions: ['*'],
    mustChangePassword: false,
  },
  accessToken: 'access-token',
  refreshToken: 'opaque-refresh-token',
  refreshTokenExpiresAt: new Date(Date.now() + 86_400_000),
};

function context(overrides: Partial<Context> = {}): Context {
  return {
    user: null,
    clientIp: '192.0.2.10',
    refreshToken: null,
    requestId: 'request-12345678',
    responseHeaders: new Headers(),
    ...overrides,
  };
}

describe('auth router', () => {
  const createCaller = createCallerFactory(appRouter);

  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitsForTests();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('returns only the public login result and writes the refresh token to an HttpOnly cookie', async () => {
    mockLogin.mockResolvedValue(session);
    const ctx = context();

    const result = await createCaller(ctx).auth.login({
      email: 'test@example.com',
      password: 'a long secure password',
    });

    expect(result).toEqual({ user: session.user, accessToken: 'access-token' });
    expect(result).not.toHaveProperty('refreshToken');
    expect(ctx.responseHeaders?.get('set-cookie')).toContain(
      'sapsucks-refresh=opaque-refresh-token'
    );
    expect(ctx.responseHeaders?.get('set-cookie')).toContain('HttpOnly');
    expect(ctx.responseHeaders?.get('set-cookie')).toContain('SameSite=Strict');
  });

  it('validates production-length registration passwords', async () => {
    await expect(
      createCaller(context()).auth.register({
        email: 'test@example.com',
        password: 'too-short',
        name: 'Test User',
        orgName: 'Test Org',
      })
    ).rejects.toThrow('Password must be at least 12 characters');
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('returns the initial recovery code once with the registration session', async () => {
    mockRegister.mockResolvedValue({
      ...session,
      recoveryCode: 'registration-recovery-code-1234567890',
    });
    const ctx = context();

    const result = await createCaller(ctx).auth.register({
      email: 'test@example.com',
      password: 'StrongPassword123!',
      name: 'Test User',
      orgName: 'Test Org',
    });

    expect(result).toEqual({
      user: session.user,
      accessToken: session.accessToken,
      recoveryCode: 'registration-recovery-code-1234567890',
    });
    expect(result).not.toHaveProperty('refreshToken');
    expect(ctx.responseHeaders?.get('set-cookie')).toContain(
      'sapsucks-refresh=opaque-refresh-token'
    );
  });

  it.each([['Asia/Tokyo', 'Asia/Tokyo'], [42, undefined], [null, undefined]])(
    'lets nobody fail to sign up over the time zone %j',
    async (timezone, passedOn) => {
      mockRegister.mockResolvedValue({ ...session, recoveryCode: 'recovery-code' });

      await createCaller(context()).auth.register({
        email: 'test@example.com', password: 'StrongPassword123!', name: 'Test User', orgName: 'Test Org', timezone: timezone as any,
      });

      expect(mockRegister.mock.calls[0][0].timezone).toBe(passedOn);
    }
  );

  it('limits wrong invite codes per client, which never hold up a valid one', async () => {
    vi.stubEnv('REGISTRATION_MODE', 'invite');
    const attempt = (email: string, inviteCode = 'guess') => createCaller(context()).auth.register({
      email,
      password: 'StrongPassword123!',
      name: 'Test User',
      orgName: 'Test Org',
      inviteCode,
    });
    mockRegister.mockRejectedValue(new AuthError('This invite code cannot be used.', 'INVALID_INVITE'));
    for (let failure = 0; failure < 10; failure += 1) {
      await expect(attempt(`guess-${failure}@example.com`)).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: 'This invite code cannot be used.',
      });
    }
    // A new address for every guess does not help.
    await expect(attempt('another@example.com')).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });

    mockRegister.mockResolvedValue({ ...session, recoveryCode: 'recovery-code' });
    await expect(attempt('test@example.com', ' valid-code ')).resolves.toMatchObject({ recoveryCode: 'recovery-code' });
    expect(mockRegister).toHaveBeenLastCalledWith(expect.objectContaining({ inviteCode: 'valid-code' }));
  });

  it('limits sign-ups per address while anyone can sign up', async () => {
    mockRegister.mockRejectedValue(new AuthError('Email already registered', 'EMAIL_EXISTS'));
    const attempt = () => createCaller(context()).auth.register({
      email: 'test@example.com', password: 'StrongPassword123!', name: 'Test User', orgName: 'Test Org',
    });
    for (let failure = 0; failure < 5; failure += 1) {
      await expect(attempt()).rejects.toMatchObject({ code: 'CONFLICT' });
    }
    await expect(attempt()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });

  it('rejects a long password that lacks the required character classes', async () => {
    await expect(
      createCaller(context()).auth.register({
        email: 'test@example.com',
        password: 'alllowercasepassword',
        name: 'Test User',
        orgName: 'Test Org',
      })
    ).rejects.toThrow('uppercase letter');
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('recovers an owner without creating a session and returns the rotated code once', async () => {
    mockRecoverOwner.mockResolvedValue({
      recoveryCode: 'replacement-recovery-code-123456789',
    });
    const ctx = context({
      clientIp: '192.0.2.80',
      userAgent: 'Recovery browser',
      refreshToken: 'stale-session',
    });

    const result = await createCaller(ctx).auth.recoverOwner({
      email: ' OWNER@example.com ',
      recoveryCode: 'original-recovery-code-12345678901',
      newPassword: 'ReplacementPassword456!',
    });

    expect(mockRecoverOwner).toHaveBeenCalledWith({
      email: 'OWNER@example.com',
      recoveryCode: 'original-recovery-code-12345678901',
      newPassword: 'ReplacementPassword456!',
      ipAddress: '192.0.2.80',
      userAgent: 'Recovery browser',
    });
    expect(result).toEqual({
      success: true,
      requiresLogin: true,
      recoveryCode: 'replacement-recovery-code-123456789',
    });
    expect(ctx.responseHeaders?.get('set-cookie')).toContain('Max-Age=0');
  });

  it('maps owner recovery failures to a non-enumerating public error', async () => {
    mockRecoverOwner.mockRejectedValue(
      new AuthError('The owner was deactivated', 'INVALID_RECOVERY_CODE')
    );

    await expect(
      createCaller(context()).auth.recoverOwner({
        email: 'missing@example.com',
        recoveryCode: 'incorrect-recovery-code-12345678901',
        newPassword: 'ReplacementPassword456!',
      })
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'Invalid email or recovery code',
    });
  });

  it('limits wrong recovery codes, which never hold up the right one', async () => {
    mockRecoverOwner.mockRejectedValue(
      new AuthError('Invalid email or recovery code', 'INVALID_RECOVERY_CODE')
    );
    const attempt = (ctx: Context) => createCaller(ctx).auth.recoverOwner({
      email: 'owner@example.com',
      recoveryCode: 'guessed-recovery-code-1234567890123',
      newPassword: 'ReplacementPassword456!',
    });
    for (let failure = 0; failure < 5; failure += 1) {
      await expect(attempt(context())).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    const blockedContext = context();
    await expect(attempt(blockedContext)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(blockedContext.responseHeaders?.get('retry-after')).toBeTruthy();

    mockRecoverOwner.mockResolvedValue({ recoveryCode: 'replacement-code' });
    await expect(attempt(context())).resolves.toMatchObject({ success: true });
  });

  it('lets nobody lock a browser that signed in before out of its account', async () => {
    const attempt = (ctx: Context, email = 'test@example.com') =>
      createCaller(ctx).auth.login({ email, password: 'a long secure password' });
    // Without a trusted proxy every client has the same address.
    const client = (deviceToken: string | null = null) => context({ clientIp: 'unknown', deviceToken });
    mockLogin.mockResolvedValue(session);
    const signedIn = client();
    await attempt(signedIn);
    const deviceToken = /sapsucks-device=([^;]+)/.exec(signedIn.responseHeaders!.get('set-cookie')!)![1];

    mockLogin.mockRejectedValue(new AuthError('Invalid email or password'));
    for (let failure = 0; failure < 9; failure += 1) {
      await expect(attempt(client())).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    await expect(attempt(client())).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    await expect(attempt(client(`${deviceToken}x`))).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });

    // The known browser has its own ten attempts, and no more than those.
    mockLogin.mockResolvedValue(session);
    await expect(attempt(client(deviceToken), ' TEST@example.com ')).resolves.toMatchObject({ accessToken: 'access-token' });
    mockLogin.mockRejectedValue(new AuthError('Invalid email or password'));
    for (let failure = 0; failure < 9; failure += 1) {
      await expect(attempt(client(deviceToken))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    await expect(attempt(client(deviceToken))).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });

  it.each([
    ['registration', mockRegister, (ctx: Context) => createCallerFactory(appRouter)(ctx).auth.register({
      email: 'test@example.com', password: 'StrongPassword123!', name: 'Test User', orgName: 'Test Org',
    })],
    ['a session refresh', mockRefreshTokens, (ctx: Context) => createCallerFactory(appRouter)(ctx).auth.refresh()],
    ['owner recovery', mockRecoverOwner, (ctx: Context) => createCallerFactory(appRouter)(ctx).auth.recoverOwner({
      email: ' Test@example.com', recoveryCode: 'original-recovery-code-12345678901', newPassword: 'ReplacementPassword456!',
    })],
  ] as const)('remembers the browser after %s', async (_label, mock, act) => {
    mock.mockResolvedValue({ ...session, recoveryCode: 'code' });
    const ctx = context({ refreshToken: 'current-token' });

    await act(ctx);

    const cookie = /sapsucks-device=([^;]+)/.exec(ctx.responseHeaders!.get('set-cookie')!)![1];
    expect(isKnownDevice(cookie, 'test@example.com')).toBe(true);
  });

  it('rotates from the request cookie without accepting a body token', async () => {
    mockRefreshTokens.mockResolvedValue({
      ...session,
      accessToken: 'new-access-token',
      refreshToken: 'new-refresh-token',
    });
    const ctx = context({ refreshToken: 'old-cookie-token' });

    const result = await createCaller(ctx).auth.refresh();

    expect(mockRefreshTokens).toHaveBeenCalledWith('old-cookie-token');
    expect(result.accessToken).toBe('new-access-token');
    expect(result).not.toHaveProperty('refreshToken');
    expect(ctx.responseHeaders?.get('set-cookie')).toContain(
      'sapsucks-refresh=new-refresh-token'
    );
  });

  it('clears a missing or invalid refresh cookie', async () => {
    const ctx = context();

    await expect(createCaller(ctx).auth.refresh()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(ctx.responseHeaders?.get('set-cookie')).toContain('Max-Age=0');
  });

  it('does not expose authentication error details', async () => {
    mockLogin.mockRejectedValue(
      new AuthError('Account is deactivated', 'INVALID_CREDENTIALS')
    );

    await expect(
      createCaller(context()).auth.login({
        email: 'test@example.com',
        password: 'a long secure password',
      })
    ).rejects.toThrow('Invalid email or password');
  });

  it('passes on that the organization is closed', async () => {
    mockLogin.mockRejectedValue(new AuthError('This organization is closed.', 'ORGANIZATION_CLOSED'));

    await expect(
      createCaller(context()).auth.login({ email: 'test@example.com', password: 'a long secure password' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'This organization is closed.' });
  });

  it('logs out the cookie session family and clears the cookie', async () => {
    mockLogout.mockResolvedValue(undefined);
    const ctx = context({
      refreshToken: 'current-refresh-token',
    });

    await expect(createCaller(ctx).auth.logout()).resolves.toEqual({
      success: true,
    });
    expect(mockLogout).toHaveBeenCalledWith('current-refresh-token');
    expect(ctx.responseHeaders?.get('set-cookie')).toContain('Max-Age=0');
  });

  it('revokes all sessions from the refresh cookie even without an access token', async () => {
    mockLogoutAll.mockResolvedValue(undefined);
    const ctx = context({ refreshToken: 'current-refresh-token' });

    await createCaller(ctx).auth.logoutAll();

    expect(mockLogoutAll).toHaveBeenCalledWith('current-refresh-token');
  });

  it('allows a forced-rotation user to change the password and clears the session cookie', async () => {
    mockChangePassword.mockResolvedValue(undefined);
    const forcedUser = { ...session.user, mustChangePassword: true };
    const ctx = context({ user: forcedUser, refreshToken: 'current-token' });

    await expect(
      createCaller(ctx).auth.changePassword({
        currentPassword: 'TemporaryPassword123!',
        newPassword: 'PrivatePassword456!',
      })
    ).resolves.toEqual({ success: true, requiresLogin: true });
    expect(mockChangePassword).toHaveBeenCalledWith(forcedUser.id, {
      currentPassword: 'TemporaryPassword123!',
      newPassword: 'PrivatePassword456!',
    });
    expect(ctx.responseHeaders?.get('set-cookie')).toContain('Max-Age=0');
  });

  it('maps an incorrect current password without discarding the live session', async () => {
    mockChangePassword.mockRejectedValue(
      new AuthError('Current password is incorrect', 'INVALID_CURRENT_PASSWORD')
    );
    const ctx = context({ user: { ...session.user, mustChangePassword: true } });

    await expect(
      createCaller(ctx).auth.changePassword({
        currentPassword: 'IncorrectPassword123!',
        newPassword: 'PrivatePassword456!',
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(ctx.responseHeaders?.get('set-cookie')).toBeNull();
  });

  it('lets an authenticated owner rotate the recovery code without ending the session', async () => {
    mockRotateOwnerRecoveryCode.mockResolvedValue({
      recoveryCode: 'new-owner-recovery-code-12345678901',
    });
    const ctx = context({
      user: session.user,
      refreshToken: 'current-token',
      userAgent: 'Owner browser',
    });

    const result = await createCaller(ctx).auth.rotateOwnerRecoveryCode({
      currentPassword: 'StrongPassword123!',
    });

    expect(mockRotateOwnerRecoveryCode).toHaveBeenCalledWith(session.user.id, {
      currentPassword: 'StrongPassword123!',
      ipAddress: '192.0.2.10',
      userAgent: 'Owner browser',
    });
    expect(result).toEqual({
      recoveryCode: 'new-owner-recovery-code-12345678901',
    });
    expect(ctx.responseHeaders?.get('set-cookie')).toBeNull();
  });

  it('does not let a non-owner rotate the organization recovery code', async () => {
    const nonOwner = { ...session.user, role: 'ADMIN' };

    await expect(
      createCaller(context({ user: nonOwner })).auth.rotateOwnerRecoveryCode({
        currentPassword: 'StrongPassword123!',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockRotateOwnerRecoveryCode).not.toHaveBeenCalled();
  });

  it('rate limits repeated login attempts for the same client and account', async () => {
    mockLogin.mockResolvedValue(session);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await createCaller(context()).auth.login({
        email: 'test@example.com',
        password: 'a long secure password',
      });
    }

    const blockedContext = context();
    await expect(
      createCaller(blockedContext).auth.login({
        email: 'test@example.com',
        password: 'a long secure password',
      })
    ).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many attempts. Try again in 15 minutes.',
    });
    expect(blockedContext.responseHeaders?.get('retry-after')).toBeTruthy();
  });

  it('returns current database-derived user information', async () => {
    const result = await createCaller(context({ user: session.user })).auth.me();
    expect(result).toEqual(session.user);
  });

  it('allows a forced-rotation user to inspect only their auth identity', async () => {
    const forcedUser = { ...session.user, mustChangePassword: true };
    await expect(
      createCaller(context({ user: forcedUser })).auth.me()
    ).resolves.toEqual(forcedUser);
  });
});
