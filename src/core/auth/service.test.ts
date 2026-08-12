import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { AuthService, AuthError } from './service';
import { db } from '@/shared/db/client';

// Mock the database
vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn(),
    organization: {
      create: vi.fn(),
      findUnique: vi.fn(),
    },
    user: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    refreshToken: {
      create: vi.fn(),
      findUnique: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

describe('AuthService', () => {
  let authService: AuthService;

  beforeEach(() => {
    authService = new AuthService();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('register', () => {
    const registerInput = {
      email: 'test@example.com',
      password: 'SecurePass123!',
      name: 'Test User',
      orgName: 'Test Organization',
    };

    it('creates a new organization and user', async () => {
      const mockOrg = { id: 'org-123', name: 'Test Organization' };
      const mockUser = {
        id: 'user-456',
        email: 'test@example.com',
        name: 'Test User',
        orgId: 'org-123',
        role: 'OWNER',
      };

      vi.mocked(db.user.findFirst).mockResolvedValue(null);
      vi.mocked(db.$transaction).mockImplementation(async (fn) => {
        if (typeof fn === 'function') {
          return fn(db);
        }
        return fn;
      });
      vi.mocked(db.organization.create).mockResolvedValue(mockOrg as any);
      vi.mocked(db.user.create).mockResolvedValue(mockUser as any);
      vi.mocked(db.refreshToken.create).mockResolvedValue({
        id: 'rt-789',
        token: 'refresh-token',
        userId: 'user-456',
        expiresAt: new Date(),
      } as any);

      const result = await authService.register(registerInput);

      expect(result.user.email).toBe(registerInput.email);
      expect(result.user.name).toBe(registerInput.name);
      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).toBeDefined();
    });

    it('throws error if email already exists', async () => {
      vi.mocked(db.user.findFirst).mockResolvedValue({
        id: 'existing-user',
        email: 'test@example.com',
      } as any);

      await expect(authService.register(registerInput)).rejects.toThrow(
        AuthError
      );
      await expect(authService.register(registerInput)).rejects.toThrow(
        'Email already registered'
      );
    });

    it('hashes the password before storing', async () => {
      const mockOrg = { id: 'org-123', name: 'Test Organization' };
      const mockUser = {
        id: 'user-456',
        email: 'test@example.com',
        name: 'Test User',
        orgId: 'org-123',
        role: 'OWNER',
        passwordHash: '',
      };

      vi.mocked(db.user.findFirst).mockResolvedValue(null);
      vi.mocked(db.$transaction).mockImplementation(async (fn) => {
        if (typeof fn === 'function') {
          return fn(db);
        }
        return fn;
      });
      vi.mocked(db.organization.create).mockResolvedValue(mockOrg as any);
      vi.mocked(db.user.create).mockImplementation(async (args: any) => {
        mockUser.passwordHash = args.data.passwordHash;
        return mockUser as any;
      });
      vi.mocked(db.refreshToken.create).mockResolvedValue({
        id: 'rt-789',
        token: 'refresh-token',
        userId: 'user-456',
        expiresAt: new Date(),
      } as any);

      await authService.register(registerInput);

      // Password should be hashed, not plain text
      const createCall = vi.mocked(db.user.create).mock.calls[0][0] as any;
      expect(createCall.data.passwordHash).not.toBe(registerInput.password);
      expect(createCall.data.passwordHash.length).toBeGreaterThan(20);
    });

    it('assigns OWNER role to first user of organization', async () => {
      const mockOrg = { id: 'org-123', name: 'Test Organization' };
      const mockUser = {
        id: 'user-456',
        email: 'test@example.com',
        name: 'Test User',
        orgId: 'org-123',
        role: 'OWNER',
      };

      vi.mocked(db.user.findFirst).mockResolvedValue(null);
      vi.mocked(db.$transaction).mockImplementation(async (fn) => {
        if (typeof fn === 'function') {
          return fn(db);
        }
        return fn;
      });
      vi.mocked(db.organization.create).mockResolvedValue(mockOrg as any);
      vi.mocked(db.user.create).mockResolvedValue(mockUser as any);
      vi.mocked(db.refreshToken.create).mockResolvedValue({
        id: 'rt-789',
        token: 'refresh-token',
        userId: 'user-456',
        expiresAt: new Date(),
      } as any);

      const result = await authService.register(registerInput);

      expect(result.user.role).toBe('OWNER');
    });
  });

  describe('login', () => {
    const loginInput = {
      email: 'test@example.com',
      password: 'SecurePass123!',
    };

    it('returns tokens for valid credentials', async () => {
      // Create a real hash for the password
      const bcrypt = await import('bcryptjs');
      const passwordHash = await bcrypt.hash(loginInput.password, 10);

      const mockUser = {
        id: 'user-456',
        email: 'test@example.com',
        name: 'Test User',
        orgId: 'org-123',
        role: 'ADMIN',
        passwordHash,
        isActive: true,
      };

      vi.mocked(db.user.findFirst).mockResolvedValue(mockUser as any);
      vi.mocked(db.refreshToken.create).mockResolvedValue({
        id: 'rt-789',
        token: 'refresh-token',
        userId: 'user-456',
        expiresAt: new Date(),
      } as any);

      const result = await authService.login(loginInput);

      expect(result.user.email).toBe(loginInput.email);
      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).toBeDefined();
    });

    it('throws error for non-existent user', async () => {
      vi.mocked(db.user.findFirst).mockResolvedValue(null);

      await expect(authService.login(loginInput)).rejects.toThrow(AuthError);
      await expect(authService.login(loginInput)).rejects.toThrow(
        'Invalid email or password'
      );
    });

    it('throws error for incorrect password', async () => {
      const bcrypt = await import('bcryptjs');
      const passwordHash = await bcrypt.hash('differentPassword', 10);

      const mockUser = {
        id: 'user-456',
        email: 'test@example.com',
        passwordHash,
        isActive: true,
      };

      vi.mocked(db.user.findFirst).mockResolvedValue(mockUser as any);

      await expect(authService.login(loginInput)).rejects.toThrow(AuthError);
      await expect(authService.login(loginInput)).rejects.toThrow(
        'Invalid email or password'
      );
    });

    it('throws error for inactive user', async () => {
      const bcrypt = await import('bcryptjs');
      const passwordHash = await bcrypt.hash(loginInput.password, 10);

      const mockUser = {
        id: 'user-456',
        email: 'test@example.com',
        passwordHash,
        isActive: false,
      };

      vi.mocked(db.user.findFirst).mockResolvedValue(mockUser as any);

      await expect(authService.login(loginInput)).rejects.toThrow(AuthError);
      await expect(authService.login(loginInput)).rejects.toThrow(
        'Account is deactivated'
      );
    });
  });

  describe('refreshTokens', () => {
    it('returns new tokens for valid refresh token', async () => {
      const mockRefreshToken = {
        id: 'rt-789',
        token: 'valid-refresh-token',
        userId: 'user-456',
        expiresAt: new Date(Date.now() + 86400000), // 1 day in future
        user: {
          id: 'user-456',
          email: 'test@example.com',
          name: 'Test User',
          orgId: 'org-123',
          role: 'ADMIN',
          isActive: true,
        },
      };

      vi.mocked(db.refreshToken.findUnique).mockResolvedValue(
        mockRefreshToken as any
      );
      vi.mocked(db.refreshToken.delete).mockResolvedValue({} as any);
      vi.mocked(db.refreshToken.create).mockResolvedValue({
        id: 'rt-new',
        token: 'new-refresh-token',
        userId: 'user-456',
        expiresAt: new Date(),
      } as any);

      const result = await authService.refreshTokens('valid-refresh-token');

      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).toBeDefined();
      expect(result.user.id).toBe('user-456');
    });

    it('throws error for invalid refresh token', async () => {
      vi.mocked(db.refreshToken.findUnique).mockResolvedValue(null);

      await expect(
        authService.refreshTokens('invalid-refresh-token')
      ).rejects.toThrow(AuthError);
      await expect(
        authService.refreshTokens('invalid-refresh-token')
      ).rejects.toThrow('Invalid refresh token');
    });

    it('throws error for expired refresh token', async () => {
      const mockRefreshToken = {
        id: 'rt-789',
        token: 'expired-refresh-token',
        userId: 'user-456',
        expiresAt: new Date(Date.now() - 86400000), // 1 day in past
        user: {
          id: 'user-456',
          email: 'test@example.com',
          isActive: true,
        },
      };

      vi.mocked(db.refreshToken.findUnique).mockResolvedValue(
        mockRefreshToken as any
      );
      vi.mocked(db.refreshToken.delete).mockResolvedValue({} as any);

      await expect(
        authService.refreshTokens('expired-refresh-token')
      ).rejects.toThrow(AuthError);
      await expect(
        authService.refreshTokens('expired-refresh-token')
      ).rejects.toThrow('Refresh token expired');
    });

    it('rotates refresh token (deletes old, creates new)', async () => {
      const mockRefreshToken = {
        id: 'rt-789',
        token: 'valid-refresh-token',
        userId: 'user-456',
        expiresAt: new Date(Date.now() + 86400000),
        user: {
          id: 'user-456',
          email: 'test@example.com',
          name: 'Test User',
          orgId: 'org-123',
          role: 'ADMIN',
          isActive: true,
        },
      };

      vi.mocked(db.refreshToken.findUnique).mockResolvedValue(
        mockRefreshToken as any
      );
      vi.mocked(db.refreshToken.delete).mockResolvedValue({} as any);
      vi.mocked(db.refreshToken.create).mockResolvedValue({
        id: 'rt-new',
        token: 'new-refresh-token',
        userId: 'user-456',
        expiresAt: new Date(),
      } as any);

      await authService.refreshTokens('valid-refresh-token');

      // Verify old token was deleted
      expect(db.refreshToken.delete).toHaveBeenCalledWith({
        where: { id: 'rt-789' },
      });

      // Verify new token was created
      expect(db.refreshToken.create).toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('deletes the refresh token', async () => {
      vi.mocked(db.refreshToken.deleteMany).mockResolvedValue({ count: 1 });

      await authService.logout('user-456', 'refresh-token-to-delete');

      expect(db.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-456',
          token: 'refresh-token-to-delete',
        },
      });
    });

    it('succeeds even if token does not exist', async () => {
      vi.mocked(db.refreshToken.deleteMany).mockResolvedValue({ count: 0 });

      // Should not throw
      await expect(
        authService.logout('user-456', 'non-existent-token')
      ).resolves.not.toThrow();
    });
  });

  describe('logoutAll', () => {
    it('deletes all refresh tokens for user', async () => {
      vi.mocked(db.refreshToken.deleteMany).mockResolvedValue({ count: 5 });

      await authService.logoutAll('user-456');

      expect(db.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-456' },
      });
    });
  });
});
