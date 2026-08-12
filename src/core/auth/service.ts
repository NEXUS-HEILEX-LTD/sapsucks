import { db } from '@/shared/db/client';
import { hashPassword, verifyPassword } from './password';
import { signAccessToken, generateRefreshToken, JwtPayload } from './jwt';
import { ROLE_PERMISSIONS } from '@/core/permissions';

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

interface RegisterInput {
  email: string;
  password: string;
  name: string;
  orgName: string;
}

interface LoginInput {
  email: string;
  password: string;
}

interface AuthResult {
  user: {
    id: string;
    email: string;
    name: string;
    orgId: string;
    role: string;
  };
  accessToken: string;
  refreshToken: string;
}

const REFRESH_TOKEN_EXPIRY_DAYS = 7;

function generateSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') +
    '-' +
    Math.random().toString(36).substring(2, 8)
  );
}

export class AuthService {
  async register(input: RegisterInput): Promise<AuthResult> {
    const { email, password, name, orgName } = input;

    // Check if email already exists
    const existingUser = await db.user.findFirst({
      where: { email: email.toLowerCase() },
    });

    if (existingUser) {
      throw new AuthError('Email already registered');
    }

    // Hash password
    const passwordHash = await hashPassword(password);

    // Create org and user in transaction
    const result = await db.$transaction(async (tx) => {
      // Create organization
      const org = await tx.organization.create({
        data: {
          name: orgName,
          slug: generateSlug(orgName),
        },
      });

      // Create user as OWNER
      const user = await tx.user.create({
        data: {
          email: email.toLowerCase(),
          passwordHash,
          name,
          orgId: org.id,
          role: 'OWNER',
        },
      });

      return { org, user };
    });

    // Generate tokens
    const { accessToken, refreshToken } = await this.generateTokens(
      result.user
    );

    return {
      user: {
        id: result.user.id,
        email: result.user.email,
        name: result.user.name,
        orgId: result.user.orgId,
        role: result.user.role,
      },
      accessToken,
      refreshToken,
    };
  }

  async login(input: LoginInput): Promise<AuthResult> {
    const { email, password } = input;

    // Find user by email
    const user = await db.user.findFirst({
      where: { email: email.toLowerCase() },
    });

    if (!user) {
      throw new AuthError('Invalid email or password');
    }

    // Check if account is active
    if (!user.isActive) {
      throw new AuthError('Account is deactivated');
    }

    // Check if user has a password set (might be OAuth-only user)
    if (!user.passwordHash) {
      throw new AuthError('Invalid email or password');
    }

    // Verify password
    const isValid = await verifyPassword(password, user.passwordHash);
    if (!isValid) {
      throw new AuthError('Invalid email or password');
    }

    // Generate tokens
    const { accessToken, refreshToken } = await this.generateTokens(user);

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        orgId: user.orgId,
        role: user.role,
      },
      accessToken,
      refreshToken,
    };
  }

  async refreshTokens(token: string): Promise<AuthResult> {
    // Find refresh token with user
    const refreshTokenRecord = await db.refreshToken.findUnique({
      where: { token },
      include: { user: true },
    });

    if (!refreshTokenRecord) {
      throw new AuthError('Invalid refresh token');
    }

    // Check if expired
    if (refreshTokenRecord.expiresAt < new Date()) {
      // Delete expired token
      await db.refreshToken.delete({
        where: { id: refreshTokenRecord.id },
      });
      throw new AuthError('Refresh token expired');
    }

    const user = refreshTokenRecord.user;

    // Delete old token (rotation)
    await db.refreshToken.delete({
      where: { id: refreshTokenRecord.id },
    });

    // Generate new tokens
    const { accessToken, refreshToken } = await this.generateTokens(user);

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        orgId: user.orgId,
        role: user.role,
      },
      accessToken,
      refreshToken,
    };
  }

  async logout(userId: string, refreshToken: string): Promise<void> {
    await db.refreshToken.deleteMany({
      where: {
        userId,
        token: refreshToken,
      },
    });
  }

  async logoutAll(userId: string): Promise<void> {
    await db.refreshToken.deleteMany({
      where: { userId },
    });
  }

  private async generateTokens(user: {
    id: string;
    email: string;
    orgId: string;
    role: string;
  }): Promise<{ accessToken: string; refreshToken: string }> {
    // Get permissions for role
    const permissions = ROLE_PERMISSIONS[user.role] || [];

    // Create JWT payload
    const payload: JwtPayload = {
      sub: user.id,
      orgId: user.orgId,
      email: user.email,
      role: user.role,
      permissions,
    };

    // Sign access token
    const accessToken = signAccessToken(payload);

    // Generate refresh token
    const refreshToken = generateRefreshToken();

    // Store refresh token in database
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + REFRESH_TOKEN_EXPIRY_DAYS);

    await db.refreshToken.create({
      data: {
        token: refreshToken,
        userId: user.id,
        expiresAt,
      },
    });

    return { accessToken, refreshToken };
  }
}
