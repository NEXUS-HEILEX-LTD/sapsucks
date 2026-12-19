import { randomBytes } from 'node:crypto';
import { Prisma, type AccountType } from '@prisma/client';
import { db } from '@/shared/db/client';
import { isValidTimeZone } from '@/shared/business-date';
import { getEffectivePermissions } from '@/core/permissions';
import { normalizeEmail } from './email';
import {
  hashPassword,
  passwordStrengthError,
  verifyPassword,
} from './password';
import {
  generateRefreshToken,
  generateTokenFamily,
  hashRefreshToken,
  signAccessToken,
  validateAuthConfiguration,
} from './jwt';
import {
  generateOwnerRecoveryCode,
  hashOwnerRecoveryCode,
  verifyOwnerRecoveryCode,
} from './recovery-code';
import { usableInvite } from './registration-invite';
import { registrationMode } from './registration-mode';

export type AuthErrorCode =
  | 'EMAIL_EXISTS'
  | 'INVALID_CREDENTIALS'
  | 'INVALID_INVITE'
  | 'INVALID_REFRESH_TOKEN'
  | 'INVALID_RECOVERY_CODE'
  | 'INVALID_CURRENT_PASSWORD'
  | 'ORGANIZATION_CLOSED'
  | 'OWNER_RECOVERY_UNAVAILABLE'
  | 'PASSWORD_REUSE'
  | 'REGISTRATION_CLOSED'
  | 'WEAK_PASSWORD';

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly code: AuthErrorCode = 'INVALID_CREDENTIALS'
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

interface RegisterInput {
  email: string;
  password: string;
  name: string;
  orgName: string;
  /** Required while sign-up is by invitation, ignored while it is open. */
  inviteCode?: string;
  /** Where the organization's days begin and end; UTC when missing or unknown. */
  timezone?: string;
}

interface LoginInput {
  email: string;
  password: string;
}

interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

interface RecoverOwnerInput {
  email: string;
  recoveryCode: string;
  newPassword: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

interface RotateOwnerRecoveryCodeInput {
  currentPassword: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  orgId: string;
  role: string;
  permissions: string[];
  mustChangePassword: boolean;
}

export interface AuthSessionResult {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

export interface AuthRegistrationResult extends AuthSessionResult {
  /** Plaintext bearer secret returned exactly once to the registering owner. */
  recoveryCode: string;
}

export interface OwnerRecoveryResult {
  /** Replacement bearer secret; the consumed code can never be used again. */
  recoveryCode: string;
}

const DEFAULT_REFRESH_TOKEN_EXPIRY_DAYS = 7;
const SYSTEM_ACCOUNTS: ReadonlyArray<{
  code: string;
  name: string;
  type: AccountType;
}> = [
  { code: '1000', name: 'Cash and Cash Equivalents', type: 'ASSET' },
  { code: '1100', name: 'Accounts Receivable', type: 'ASSET' },
  { code: '1200', name: 'Inventory', type: 'ASSET' },
  { code: '1300', name: 'Recoverable Purchase Tax', type: 'ASSET' },
  { code: '2000', name: 'Accounts Payable', type: 'LIABILITY' },
  { code: '2100', name: 'Sales Tax Payable', type: 'LIABILITY' },
  { code: '2200', name: 'Goods Received Not Invoiced', type: 'LIABILITY' },
  { code: '3000', name: 'Owner Equity', type: 'EQUITY' },
  { code: '3900', name: 'Opening Balances', type: 'EQUITY' },
  { code: '4000', name: 'Sales Revenue', type: 'REVENUE' },
  { code: '5000', name: 'Cost of Goods Sold', type: 'EXPENSE' },
  { code: '5100', name: 'Purchases and Operating Expense', type: 'EXPENSE' },
];

function getRefreshTokenExpiryDays(): number {
  const configured = Number.parseInt(
    process.env.REFRESH_TOKEN_EXPIRY_DAYS ?? '',
    10
  );

  if (Number.isInteger(configured) && configured >= 1 && configured <= 90) {
    return configured;
  }

  return DEFAULT_REFRESH_TOKEN_EXPIRY_DAYS;
}

function refreshTokenExpiresAt(now = new Date()): Date {
  const expiresAt = new Date(now);
  expiresAt.setUTCDate(expiresAt.getUTCDate() + getRefreshTokenExpiryDays());
  return expiresAt;
}

function generateSlug(name: string): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'organization';

  return `${base}-${randomBytes(5).toString('hex')}`;
}

function assertStrongPassword(password: string): void {
  const error = passwordStrengthError(password);
  if (error) throw new AuthError(error, 'WEAK_PASSWORD');
}

function toAuthUser(user: {
  id: string;
  email: string;
  name: string;
  orgId: string;
  role: string;
  permissions?: string[];
  mustChangePassword?: boolean;
}): AuthUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    orgId: user.orgId,
    role: user.role,
    permissions: getEffectivePermissions(user.role, user.permissions ?? []),
    mustChangePassword: user.mustChangePassword === true,
  };
}

/** One answer for a wrong, used or expired code and for one meant for another address. */
function invalidInvite(): AuthError {
  return new AuthError(
    'This invite code cannot be used. It may be mistyped, already used, expired, or meant for another email address. Ask the person who gave it to you for a new one.',
    'INVALID_INVITE'
  );
}

/** Only for someone who has proved who they are: strangers must not learn this. */
function organizationClosed(): AuthError {
  return new AuthError(
    'This organization is closed, so nobody can sign in to it. Its data is kept. To use it again, ask whoever runs this site to reopen it.',
    'ORGANIZATION_CLOSED'
  );
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2002'
  );
}

export class AuthService {
  async register(input: RegisterInput): Promise<AuthRegistrationResult> {
    validateAuthConfiguration();
    const mode = registrationMode();
    if (mode === 'closed') {
      throw new AuthError(
        'New organizations cannot be created here. If yours already uses this site, ask its administrator to add you as a user.',
        'REGISTRATION_CLOSED'
      );
    }
    assertStrongPassword(input.password);
    const email = normalizeEmail(input.email);

    // Checked before the address, so that only someone with a valid code can learn whether it is
    // registered.
    const invite = mode === 'invite' ? usableInvite(input.inviteCode ?? '', email) : null;
    if (invite && !(await db.registrationInvite.findFirst({ where: invite, select: { id: true } }))) {
      throw invalidInvite();
    }

    const existingUser = await db.user.findUnique({ where: { email } });

    if (existingUser) {
      throw new AuthError('Email already registered', 'EMAIL_EXISTS');
    }

    const passwordHash = await hashPassword(input.password);
    const recoveryCode = generateOwnerRecoveryCode();
    const recoveryCodeHash = hashOwnerRecoveryCode(recoveryCode);
    const recoveryCodeCreatedAt = new Date();

    try {
      const result = await db.$transaction(async (tx) => {
        const org = await tx.organization.create({
          data: {
            name: input.orgName.trim(),
            slug: generateSlug(input.orgName),
            ...(isValidTimeZone(input.timezone) && { settings: { timezone: input.timezone } }),
            ownerRecoveryCodeHash: recoveryCodeHash,
            ownerRecoveryCodeVersion: 1,
            ownerRecoveryCodeRotatedAt: recoveryCodeCreatedAt,
          },
        });

        // Two people may have passed the check above with the same code. The second one waits here
        // for the first, then finds the code used, and nothing of theirs is saved.
        if (invite) {
          const used = await tx.registrationInvite.updateMany({
            where: invite,
            data: { orgId: org.id },
          });
          if (used.count !== 1) throw invalidInvite();
        }

        await tx.finAccount.createMany({
          data: SYSTEM_ACCOUNTS.map((account) => ({
            ...account,
            orgId: org.id,
            isSystem: true,
          })),
        });

        const user = await tx.user.create({
          data: {
            email,
            passwordHash,
            name: input.name.trim(),
            orgId: org.id,
            role: 'OWNER',
            mustChangePassword: false,
          },
        });

        const family = generateTokenFamily();
        const refreshToken = generateRefreshToken();
        const expiresAt = refreshTokenExpiresAt();
        const accessToken = signAccessToken({ sub: user.id, sid: family });

        await tx.refreshToken.create({
          data: {
            tokenHash: hashRefreshToken(refreshToken),
            family,
            userId: user.id,
            expiresAt,
          },
        });

        return { user, accessToken, refreshToken, expiresAt };
      });

      return {
        user: toAuthUser(result.user),
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        refreshTokenExpiresAt: result.expiresAt,
        recoveryCode,
      };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AuthError('Email already registered', 'EMAIL_EXISTS');
      }
      throw error;
    }
  }

  async recoverOwner(input: RecoverOwnerInput): Promise<OwnerRecoveryResult> {
    assertStrongPassword(input.newPassword);
    const email = normalizeEmail(input.email);
    const suppliedCode = input.recoveryCode.trim();
    const candidate = await db.user.findUnique({
      where: { email },
      select: {
        id: true,
        orgId: true,
        role: true,
        passwordHash: true,
        isActive: true,
        deletedAt: true,
        org: {
          select: {
            closedAt: true,
            ownerRecoveryCodeHash: true,
          },
        },
      },
    });

    // Always digest and compare, including for an unknown email or missing hash.
    // This keeps lookup failures on the same secret-verification path.
    const expectedHash = candidate?.org.ownerRecoveryCodeHash ?? null;
    const validCode = verifyOwnerRecoveryCode(suppliedCode, expectedHash);
    if (
      !validCode ||
      !candidate ||
      candidate.role !== 'OWNER' ||
      !candidate.isActive ||
      candidate.deletedAt !== null
    ) {
      throw new AuthError(
        'Invalid email or recovery code',
        'INVALID_RECOVERY_CODE'
      );
    }
    if (candidate.org.closedAt) throw organizationClosed();

    if (
      candidate.passwordHash &&
      (await verifyPassword(input.newPassword, candidate.passwordHash))
    ) {
      throw new AuthError(
        'New password must be different from the current password',
        'PASSWORD_REUSE'
      );
    }

    const passwordHash = await hashPassword(input.newPassword);
    const replacementCode = generateOwnerRecoveryCode();
    const replacementHash = hashOwnerRecoveryCode(replacementCode);
    const recoveredAt = new Date();

    await db.$transaction(async (tx) => {
      const [currentOwner, activeOwnerCount] = await Promise.all([
        tx.user.findFirst({
          where: {
            id: candidate.id,
            orgId: candidate.orgId,
            role: 'OWNER',
            isActive: true,
            deletedAt: null,
          },
          select: { id: true },
        }),
        tx.user.count({
          where: {
            orgId: candidate.orgId,
            role: 'OWNER',
            isActive: true,
            deletedAt: null,
          },
        }),
      ]);

      if (!currentOwner || activeOwnerCount !== 1) {
        throw new AuthError(
          'Invalid email or recovery code',
          'INVALID_RECOVERY_CODE'
        );
      }

      // Claiming the current digest makes the bearer secret single-use even
      // when two valid requests arrive concurrently.
      const claimed = await tx.organization.updateMany({
        where: {
          id: candidate.orgId,
          ownerRecoveryCodeHash: expectedHash,
        },
        data: {
          ownerRecoveryCodeHash: replacementHash,
          ownerRecoveryCodeVersion: { increment: 1 },
          ownerRecoveryCodeRotatedAt: recoveredAt,
        },
      });
      if (claimed.count !== 1) {
        throw new AuthError(
          'Invalid email or recovery code',
          'INVALID_RECOVERY_CODE'
        );
      }

      await tx.user.update({
        where: { id: candidate.id },
        data: {
          passwordHash,
          mustChangePassword: false,
        },
      });
      const revoked = await tx.refreshToken.updateMany({
        where: { userId: candidate.id, revokedAt: null },
        data: { revokedAt: recoveredAt },
      });
      await tx.auditLog.create({
        data: {
          orgId: candidate.orgId,
          userId: null,
          entityType: 'User',
          entityId: candidate.id,
          action: 'OWNER_CREDENTIAL_RECOVERY',
          newValues: {
            credentialsRecovered: true,
            recoveryCodeRotated: true,
            sessionsRevoked: revoked.count,
          },
          ipAddress:
            input.ipAddress && input.ipAddress !== 'unknown'
              ? input.ipAddress
              : null,
          userAgent: input.userAgent?.slice(0, 512) ?? null,
        },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return { recoveryCode: replacementCode };
  }

  async rotateOwnerRecoveryCode(
    userId: string,
    input: RotateOwnerRecoveryCodeInput
  ): Promise<OwnerRecoveryResult> {
    const replacementCode = generateOwnerRecoveryCode();
    const replacementHash = hashOwnerRecoveryCode(replacementCode);
    const rotatedAt = new Date();

    await db.$transaction(async (tx) => {
      const owner = await tx.user.findFirst({
        where: {
          id: userId,
          role: 'OWNER',
          isActive: true,
          deletedAt: null,
        },
        select: {
          id: true,
          orgId: true,
          passwordHash: true,
        },
      });
      if (!owner) {
        throw new AuthError(
          'Owner recovery is unavailable for this account',
          'OWNER_RECOVERY_UNAVAILABLE'
        );
      }
      if (
        !owner.passwordHash ||
        !(await verifyPassword(input.currentPassword, owner.passwordHash))
      ) {
        throw new AuthError(
          'Current password is incorrect',
          'INVALID_CURRENT_PASSWORD'
        );
      }

      const organization = await tx.organization.findUnique({
        where: { id: owner.orgId },
        select: {
          ownerRecoveryCodeHash: true,
          ownerRecoveryCodeVersion: true,
        },
      });
      if (!organization) {
        throw new AuthError(
          'Owner recovery is unavailable for this account',
          'OWNER_RECOVERY_UNAVAILABLE'
        );
      }

      const rotated = await tx.organization.updateMany({
        where: {
          id: owner.orgId,
          ownerRecoveryCodeVersion: organization.ownerRecoveryCodeVersion,
          ownerRecoveryCodeHash: organization.ownerRecoveryCodeHash,
        },
        data: {
          ownerRecoveryCodeHash: replacementHash,
          ownerRecoveryCodeVersion: { increment: 1 },
          ownerRecoveryCodeRotatedAt: rotatedAt,
        },
      });
      if (rotated.count !== 1) {
        throw new AuthError(
          'Recovery code changed in another request; try again',
          'OWNER_RECOVERY_UNAVAILABLE'
        );
      }

      await tx.auditLog.create({
        data: {
          orgId: owner.orgId,
          userId: owner.id,
          entityType: 'Organization',
          entityId: owner.orgId,
          action: 'OWNER_RECOVERY_CODE_ROTATED',
          oldValues: {
            recoveryConfigured: organization.ownerRecoveryCodeHash !== null,
            recoveryCodeVersion: organization.ownerRecoveryCodeVersion,
          },
          newValues: {
            recoveryConfigured: true,
            recoveryCodeVersion: organization.ownerRecoveryCodeVersion + 1,
          },
          ipAddress:
            input.ipAddress && input.ipAddress !== 'unknown'
              ? input.ipAddress
              : null,
          userAgent: input.userAgent?.slice(0, 512) ?? null,
        },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return { recoveryCode: replacementCode };
  }

  async login(input: LoginInput): Promise<AuthSessionResult> {
    validateAuthConfiguration();
    const user = await db.user.findUnique({
      where: { email: normalizeEmail(input.email) },
      include: { org: { select: { closedAt: true } } },
    });

    // Always check a password, so that the time taken does not reveal whether the address has an
    // account.
    const validPassword = await verifyPassword(input.password, user?.passwordHash);
    if (!user || !user.isActive || user.deletedAt !== null || !validPassword) {
      throw new AuthError(
        'Invalid email or password',
        'INVALID_CREDENTIALS'
      );
    }

    if (user.org.closedAt) throw organizationClosed();

    await db.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    return this.issueSession(user);
  }

  async refreshTokens(token: string): Promise<AuthSessionResult> {
    const now = new Date();
    const tokenHash = hashRefreshToken(token);
    const record = await db.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: { include: { org: { select: { closedAt: true } } } } },
    });

    if (!record) {
      throw new AuthError(
        'Invalid refresh token',
        'INVALID_REFRESH_TOKEN'
      );
    }

    if (record.revokedAt) {
      await this.revokeFamily(record.userId, record.family, now);
      throw new AuthError(
        'Invalid refresh token',
        'INVALID_REFRESH_TOKEN'
      );
    }

    if (
      record.expiresAt <= now ||
      !record.user.isActive ||
      record.user.deletedAt !== null ||
      record.user.org.closedAt !== null
    ) {
      await this.revokeFamily(record.userId, record.family, now);
      throw new AuthError(
        'Invalid refresh token',
        'INVALID_REFRESH_TOKEN'
      );
    }

    const refreshToken = generateRefreshToken();
    const expiresAt = refreshTokenExpiresAt(now);
    const accessToken = signAccessToken({
      sub: record.user.id,
      sid: record.family,
    });

    const rotated = await db.$transaction(async (tx) => {
      const claimed = await tx.refreshToken.updateMany({
        where: {
          id: record.id,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        data: { revokedAt: now },
      });

      if (claimed.count !== 1) return false;

      await tx.refreshToken.create({
        data: {
          userId: record.userId,
          tokenHash: hashRefreshToken(refreshToken),
          family: record.family,
          expiresAt,
        },
      });

      return true;
    });

    if (!rotated) {
      await this.revokeFamily(record.userId, record.family, now);
      throw new AuthError(
        'Invalid refresh token',
        'INVALID_REFRESH_TOKEN'
      );
    }

    return {
      user: toAuthUser(record.user),
      accessToken,
      refreshToken,
      refreshTokenExpiresAt: expiresAt,
    };
  }

  async changePassword(
    userId: string,
    input: ChangePasswordInput
  ): Promise<void> {
    assertStrongPassword(input.newPassword);
    const revokedAt = new Date();

    await db.$transaction(async (tx) => {
      const user = await tx.user.findFirst({
        where: {
          id: userId,
          isActive: true,
          deletedAt: null,
        },
        select: { id: true, passwordHash: true },
      });
      if (
        !user?.passwordHash ||
        !(await verifyPassword(input.currentPassword, user.passwordHash))
      ) {
        throw new AuthError(
          'Current password is incorrect',
          'INVALID_CURRENT_PASSWORD'
        );
      }
      if (await verifyPassword(input.newPassword, user.passwordHash)) {
        throw new AuthError(
          'New password must be different from the current password',
          'PASSWORD_REUSE'
        );
      }

      const passwordHash = await hashPassword(input.newPassword);
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash, mustChangePassword: false },
      });
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async logout(userId: string, refreshToken: string | null): Promise<void> {
    if (!refreshToken) return;

    const record = await db.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(refreshToken) },
    });

    if (!record || record.userId !== userId) return;
    await this.revokeFamily(userId, record.family);
  }

  async logoutByRefreshToken(refreshToken: string | null): Promise<void> {
    if (!refreshToken) return;
    const record = await db.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(refreshToken) },
      select: { userId: true, family: true },
    });
    if (!record) return;
    await this.revokeFamily(record.userId, record.family);
  }

  async logoutAllByRefreshToken(refreshToken: string | null): Promise<void> {
    if (!refreshToken) return;
    const record = await db.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(refreshToken) },
      select: { userId: true },
    });
    if (!record) return;
    await this.logoutAll(record.userId);
  }

  async logoutAll(userId: string): Promise<void> {
    await db.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueSession(user: {
    id: string;
    email: string;
    name: string;
    orgId: string;
    role: string;
    permissions?: string[];
    mustChangePassword?: boolean;
  }): Promise<AuthSessionResult> {
    const family = generateTokenFamily();
    const refreshToken = generateRefreshToken();
    const expiresAt = refreshTokenExpiresAt();
    const accessToken = signAccessToken({ sub: user.id, sid: family });

    await db.refreshToken.create({
      data: {
        tokenHash: hashRefreshToken(refreshToken),
        family,
        userId: user.id,
        expiresAt,
      },
    });

    return {
      user: toAuthUser(user),
      accessToken,
      refreshToken,
      refreshTokenExpiresAt: expiresAt,
    };
  }

  private async revokeFamily(
    userId: string,
    family: string,
    revokedAt = new Date()
  ): Promise<void> {
    await db.refreshToken.updateMany({
      where: { userId, family, revokedAt: null },
      data: { revokedAt },
    });
  }
}
