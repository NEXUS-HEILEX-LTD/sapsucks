import { describe, it, expect, vi, beforeEach } from 'vitest';

// Use vi.hoisted to ensure mock functions exist before vi.mock factory runs
const { mockRegister, mockLogin, mockRefreshTokens, mockLogout, mockLogoutAll } =
  vi.hoisted(() => ({
    mockRegister: vi.fn(),
    mockLogin: vi.fn(),
    mockRefreshTokens: vi.fn(),
    mockLogout: vi.fn(),
    mockLogoutAll: vi.fn(),
  }));

vi.mock('@/core/auth/service', () => ({
  AuthService: class MockAuthService {
    register = mockRegister;
    login = mockLogin;
    refreshTokens = mockRefreshTokens;
    logout = mockLogout;
    logoutAll = mockLogoutAll;
  },
  AuthError: class AuthError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'AuthError';
    }
  },
}));

import { appRouter } from '../root';
import { createCallerFactory } from '../trpc';
import { AuthError } from '@/core/auth/service';

describe('auth router', () => {
  const createCaller = createCallerFactory(appRouter);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('register', () => {
    it('creates a new user and returns tokens', async () => {
      const caller = createCaller({ user: null });

      mockRegister.mockResolvedValue({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          name: 'Test User',
          orgId: 'org-456',
          role: 'OWNER',
        },
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
      });

      const result = await caller.auth.register({
        email: 'test@example.com',
        password: 'SecurePass123!',
        name: 'Test User',
        orgName: 'Test Org',
      });

      expect(result.user.email).toBe('test@example.com');
      expect(result.accessToken).toBe('access-token');
      expect(result.refreshToken).toBe('refresh-token');
    });

    it('validates email format', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.auth.register({
          email: 'invalid-email',
          password: 'SecurePass123!',
          name: 'Test User',
          orgName: 'Test Org',
        })
      ).rejects.toThrow();
    });

    it('validates password minimum length', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.auth.register({
          email: 'test@example.com',
          password: 'short',
          name: 'Test User',
          orgName: 'Test Org',
        })
      ).rejects.toThrow();
    });
  });

  describe('login', () => {
    it('returns tokens for valid credentials', async () => {
      const caller = createCaller({ user: null });

      mockLogin.mockResolvedValue({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          name: 'Test User',
          orgId: 'org-456',
          role: 'ADMIN',
        },
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
      });

      const result = await caller.auth.login({
        email: 'test@example.com',
        password: 'SecurePass123!',
      });

      expect(result.user.email).toBe('test@example.com');
      expect(result.accessToken).toBe('access-token');
    });

    it('throws error for invalid credentials', async () => {
      const caller = createCaller({ user: null });

      mockLogin.mockRejectedValue(new AuthError('Invalid email or password'));

      await expect(
        caller.auth.login({
          email: 'test@example.com',
          password: 'wrongpassword',
        })
      ).rejects.toThrow('Invalid email or password');
    });
  });

  describe('refresh', () => {
    it('returns new tokens for valid refresh token', async () => {
      const caller = createCaller({ user: null });

      mockRefreshTokens.mockResolvedValue({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          name: 'Test User',
          orgId: 'org-456',
          role: 'ADMIN',
        },
        accessToken: 'new-access-token',
        refreshToken: 'new-refresh-token',
      });

      const result = await caller.auth.refresh({
        refreshToken: 'valid-refresh-token',
      });

      expect(result.accessToken).toBe('new-access-token');
      expect(result.refreshToken).toBe('new-refresh-token');
    });

    it('throws error for invalid refresh token', async () => {
      const caller = createCaller({ user: null });

      mockRefreshTokens.mockRejectedValue(
        new AuthError('Invalid refresh token')
      );

      await expect(
        caller.auth.refresh({
          refreshToken: 'invalid-token',
        })
      ).rejects.toThrow('Invalid refresh token');
    });
  });

  describe('logout', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.auth.logout({
          refreshToken: 'some-token',
        })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('logs out authenticated user', async () => {
      const caller = createCaller({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
          role: 'ADMIN',
          permissions: [],
        },
      });

      mockLogout.mockResolvedValue(undefined);

      const result = await caller.auth.logout({
        refreshToken: 'refresh-token',
      });

      expect(result.success).toBe(true);
      expect(mockLogout).toHaveBeenCalledWith('user-123', 'refresh-token');
    });
  });

  describe('logoutAll', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(caller.auth.logoutAll()).rejects.toThrow('UNAUTHORIZED');
    });

    it('logs out all sessions for authenticated user', async () => {
      const caller = createCaller({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
          role: 'ADMIN',
          permissions: [],
        },
      });

      mockLogoutAll.mockResolvedValue(undefined);

      const result = await caller.auth.logoutAll();

      expect(result.success).toBe(true);
      expect(mockLogoutAll).toHaveBeenCalledWith('user-123');
    });
  });

  describe('me', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(caller.auth.me()).rejects.toThrow('UNAUTHORIZED');
    });

    it('returns current user info', async () => {
      const caller = createCaller({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
          role: 'ADMIN',
          permissions: ['sales.*'],
        },
      });

      const result = await caller.auth.me();

      expect(result.id).toBe('user-123');
      expect(result.email).toBe('test@example.com');
      expect(result.role).toBe('ADMIN');
    });
  });
});
