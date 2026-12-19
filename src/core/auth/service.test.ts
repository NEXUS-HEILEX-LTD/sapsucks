import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/shared/db/client';
import { hashRefreshToken, verifyAccessToken } from './jwt';
import { AuthService } from './service';
import {
  generateOwnerRecoveryCode,
  hashOwnerRecoveryCode,
} from './recovery-code';
import {
  hashPassword,
  passwordStrengthError,
  verifyPassword,
} from './password';
import { hashInviteCode } from './registration-invite';

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn(),
    finAccount: { createMany: vi.fn() },
    organization: {
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    refreshToken: {
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    auditLog: { create: vi.fn() },
    registrationInvite: { findFirst: vi.fn(), updateMany: vi.fn() },
  },
}));

vi.mock('./password', () => ({
  hashPassword: vi.fn(),
  verifyPassword: vi.fn(),
  passwordStrengthError: vi.fn(() => null),
}));

const strongPassword = 'StrongPassword123!';

const user = {
  id: 'user-1',
  orgId: 'org-1',
  email: 'owner@example.com',
  name: 'Owner',
  role: 'OWNER',
  permissions: [],
  passwordHash: 'password-hash',
  isActive: true,
  deletedAt: null,
  mustChangePassword: false,
  org: { closedAt: null },
};

describe('AuthService', () => {
  let service: AuthService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new AuthService();
    vi.mocked(hashPassword).mockResolvedValue('password-hash');
    vi.mocked(verifyPassword).mockResolvedValue(true);
    vi.mocked(passwordStrengthError).mockReturnValue(null);
    vi.mocked(db.$transaction).mockImplementation(async (callback: any) =>
      callback(db)
    );
    vi.mocked(db.refreshToken.create).mockResolvedValue({} as any);
    vi.mocked(db.refreshToken.updateMany).mockResolvedValue({ count: 0 });
    vi.mocked(db.organization.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(db.user.count).mockResolvedValue(1);
    vi.mocked(db.auditLog.create).mockResolvedValue({} as any);
    vi.mocked(db.user.update).mockResolvedValue(user as any);
  });

  it('registers with a normalized globally unique email and hashes the password', async () => {
    vi.mocked(db.user.findUnique).mockResolvedValue(null);
    vi.mocked(db.organization.create).mockResolvedValue({ id: 'org-1' } as any);
    vi.mocked(db.user.create).mockResolvedValue(user as any);

    const result = await service.register({
      email: ' OWNER@Example.com ',
      password: strongPassword,
      name: ' Owner ',
      orgName: ' Example Org ',
    });

    expect(db.user.findUnique).toHaveBeenCalledWith({
      where: { email: 'owner@example.com' },
    });
    expect(hashPassword).toHaveBeenCalledWith(strongPassword);
    expect(db.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        email: 'owner@example.com',
        passwordHash: 'password-hash',
        role: 'OWNER',
        mustChangePassword: false,
      }),
    });
    expect(db.finAccount.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ orgId: 'org-1', code: '1000', isSystem: true }),
        expect.objectContaining({ orgId: 'org-1', code: '1100', isSystem: true }),
        expect.objectContaining({ orgId: 'org-1', code: '1200', isSystem: true }),
        expect.objectContaining({ orgId: 'org-1', code: '2000', isSystem: true }),
        expect.objectContaining({ orgId: 'org-1', code: '2100', isSystem: true }),
        expect.objectContaining({ orgId: 'org-1', code: '2200', isSystem: true }),
        expect.objectContaining({ orgId: 'org-1', code: '4000', isSystem: true }),
        expect.objectContaining({ orgId: 'org-1', code: '5000', isSystem: true }),
      ]),
    });
    expect(result.user.permissions).toEqual(['*']);
    expect(result.user.mustChangePassword).toBe(false);
    expect(result.recoveryCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const organizationInput = vi.mocked(db.organization.create).mock.calls[0][0];
    expect(organizationInput.data).toMatchObject({
      ownerRecoveryCodeHash: hashOwnerRecoveryCode(result.recoveryCode),
      ownerRecoveryCodeVersion: 1,
      ownerRecoveryCodeRotatedAt: expect.any(Date),
    });
    expect(JSON.stringify(organizationInput)).not.toContain(result.recoveryCode);
  });

  it.each([
    ['Pacific/Auckland', { timezone: 'Pacific/Auckland' }],
    ['Mars/Olympus_Mons', undefined],
    ['', undefined],
    [undefined, undefined],
  ])('registers with the time zone %j as the settings %j', async (timezone, settings) => {
    vi.mocked(db.user.findUnique).mockResolvedValue(null);
    vi.mocked(db.organization.create).mockResolvedValue({ id: 'org-1' } as any);
    vi.mocked(db.user.create).mockResolvedValue(user as any);

    await service.register({ email: user.email, password: strongPassword, name: 'Owner', orgName: 'Example Org', timezone });

    expect(vi.mocked(db.organization.create).mock.calls[0][0].data.settings).toEqual(settings);
  });

  it('rejects an email that already belongs to a user', async () => {
    vi.mocked(db.user.findUnique).mockResolvedValue(user as any);

    await expect(
      service.register({
        email: user.email,
        password: strongPassword,
        name: user.name,
        orgName: 'Example Org',
      })
    ).rejects.toMatchObject({ code: 'EMAIL_EXISTS' });
  });

  describe('registration by invitation', () => {
    const registration = {
      email: ' Owner@example.com',
      password: strongPassword,
      name: user.name,
      orgName: 'Example Org',
      inviteCode: 'invite-code',
    };

    beforeEach(() => {
      vi.stubEnv('REGISTRATION_MODE', 'invite');
      vi.mocked(db.user.findUnique).mockResolvedValue(null);
      vi.mocked(db.organization.create).mockResolvedValue({ id: 'org-1' } as any);
      vi.mocked(db.user.create).mockResolvedValue(user as any);
      vi.mocked(db.registrationInvite.findFirst).mockResolvedValue({ id: 'invite-1' } as any);
      vi.mocked(db.registrationInvite.updateMany).mockResolvedValue({ count: 1 });
    });
    afterEach(() => vi.unstubAllEnvs());

    it('uses up the code for the new organization', async () => {
      await service.register(registration);

      expect(db.registrationInvite.updateMany).toHaveBeenCalledWith({
        where: {
          codeHash: hashInviteCode('invite-code'),
          orgId: null,
          expiresAt: { gt: expect.any(Date) },
          OR: [{ email: null }, { email: 'owner@example.com' }],
        },
        data: { orgId: 'org-1' },
      });
    });

    it('answers the same without a valid code whether or not the address is registered', async () => {
      vi.mocked(db.registrationInvite.findFirst).mockResolvedValue(null);
      const refusals: unknown[] = [];
      for (const existing of [null, user]) {
        vi.mocked(db.user.findUnique).mockResolvedValue(existing as any);
        refusals.push(await service.register(registration).catch((error) => [error.code, error.message]));
      }
      refusals.push(await service.register({ ...registration, inviteCode: undefined }).catch((error) => [error.code, error.message]));

      expect(refusals[0]).toEqual(['INVALID_INVITE', expect.stringContaining('This invite code cannot be used')]);
      expect(refusals[1]).toEqual(refusals[0]);
      expect(refusals[2]).toEqual(refusals[0]);
      // The address was not even looked up, so the time taken is the same too.
      expect(db.user.findUnique).not.toHaveBeenCalled();
      expect(hashPassword).not.toHaveBeenCalled();
    });

    it('creates nothing when someone else used the code first', async () => {
      vi.mocked(db.registrationInvite.updateMany).mockResolvedValue({ count: 0 });

      await expect(service.register(registration)).rejects.toMatchObject({ code: 'INVALID_INVITE' });
      expect(db.user.create).not.toHaveBeenCalled();
    });

    it('ignores codes while sign-up is open', async () => {
      vi.stubEnv('REGISTRATION_MODE', 'open');

      await service.register(registration);

      expect(db.registrationInvite.findFirst).not.toHaveBeenCalled();
      expect(db.registrationInvite.updateMany).not.toHaveBeenCalled();
    });

    it('refuses everyone, even with a code, while sign-up is closed', async () => {
      vi.stubEnv('REGISTRATION_MODE', 'closed');

      await expect(service.register(registration)).rejects.toMatchObject({
        code: 'REGISTRATION_CLOSED',
        message: expect.stringContaining('ask its administrator to add you'),
      });
      expect(db.registrationInvite.findFirst).not.toHaveBeenCalled();
      expect(db.user.findUnique).not.toHaveBeenCalled();
    });

    it('fails when the setting is invalid', async () => {
      vi.stubEnv('REGISTRATION_MODE', 'anyone');

      await expect(service.register(registration)).rejects.toThrow('REGISTRATION_MODE must be');
      expect(db.$transaction).not.toHaveBeenCalled();
    });
  });

  it('creates only a refresh-token hash and ties the access token to its family', async () => {
    vi.mocked(db.user.findUnique).mockResolvedValue(user as any);

    const result = await service.login({
      email: user.email,
      password: strongPassword,
    });

    const createInput = vi.mocked(db.refreshToken.create).mock.calls[0][0] as any;
    expect(createInput.data).not.toHaveProperty('token');
    expect(createInput.data.tokenHash).toBe(
      hashRefreshToken(result.refreshToken)
    );
    expect(createInput.data.tokenHash).not.toBe(result.refreshToken);
    expect(verifyAccessToken(result.accessToken)).toEqual({
      sub: user.id,
      sid: createInput.data.family,
    });
    expect(result.user.mustChangePassword).toBe(false);
  });

  it.each([
    { who: 'an unknown address', found: null, storedHash: undefined, matches: false },
    { who: 'a wrong password', found: user, storedHash: user.passwordHash, matches: false },
    { who: 'an inactive user', found: { ...user, isActive: false }, storedHash: user.passwordHash, matches: true },
    { who: 'a deleted user', found: { ...user, deletedAt: new Date() }, storedHash: user.passwordHash, matches: true },
    { who: 'a user without a password', found: { ...user, passwordHash: null }, storedHash: null, matches: false },
  ])('refuses $who with the same answer, after the same password check', async ({ found, storedHash, matches }) => {
    vi.mocked(db.user.findUnique).mockResolvedValue(found as any);
    vi.mocked(verifyPassword).mockResolvedValue(matches);

    await expect(
      service.login({ email: user.email, password: 'guess' })
    ).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password',
    });
    expect(verifyPassword).toHaveBeenCalledTimes(1);
    expect(verifyPassword).toHaveBeenCalledWith('guess', storedHash);
    expect(db.refreshToken.create).not.toHaveBeenCalled();
  });

  it('tells only someone with the right password that their organization is closed', async () => {
    vi.mocked(db.user.findUnique).mockResolvedValue({ ...user, org: { closedAt: new Date() } } as any);
    vi.mocked(verifyPassword).mockResolvedValueOnce(false);
    await expect(service.login({ email: user.email, password: 'guess' })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });

    await expect(service.login({ email: user.email, password: strongPassword })).rejects.toMatchObject({
      code: 'ORGANIZATION_CLOSED',
      message: expect.stringContaining('ask whoever runs this site to reopen it'),
    });
    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.refreshToken.create).not.toHaveBeenCalled();
  });

  it('atomically rotates a live token within the same family', async () => {
    const record = {
      id: 'refresh-1',
      userId: user.id,
      tokenHash: hashRefreshToken('old-refresh-token'),
      family: 'family-1',
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
      user,
    };
    vi.mocked(db.refreshToken.findUnique).mockResolvedValue(record as any);
    vi.mocked(db.refreshToken.updateMany).mockResolvedValue({ count: 1 });

    const result = await service.refreshTokens('old-refresh-token');

    expect(db.refreshToken.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { tokenHash: hashRefreshToken('old-refresh-token') },
    }));
    expect(db.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: record.id, revokedAt: null }),
        data: { revokedAt: expect.any(Date) },
      })
    );
    expect(db.refreshToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        family: record.family,
        userId: user.id,
        tokenHash: hashRefreshToken(result.refreshToken),
      }),
    });
    expect(result.refreshToken).not.toBe('old-refresh-token');
  });

  it.each([
    ['a deactivated user', { isActive: false }],
    ['a closed organization', { org: { closedAt: new Date() } }],
  ])('revokes the family and refuses refresh for %s', async (_who, state) => {
    vi.mocked(db.refreshToken.findUnique).mockResolvedValue({
      id: 'refresh-1',
      userId: user.id,
      family: 'family-1',
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
      user: { ...user, ...state },
    } as any);
    vi.mocked(db.refreshToken.updateMany).mockResolvedValue({ count: 1 });

    await expect(service.refreshTokens('refresh-token')).rejects.toMatchObject({
      code: 'INVALID_REFRESH_TOKEN',
    });
    expect(db.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, family: 'family-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('detects reuse of an already-revoked token and revokes its family', async () => {
    vi.mocked(db.refreshToken.findUnique).mockResolvedValue({
      id: 'refresh-1',
      userId: user.id,
      family: 'family-1',
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: new Date(),
      user,
    } as any);
    vi.mocked(db.refreshToken.updateMany).mockResolvedValue({ count: 1 });

    await expect(service.refreshTokens('replayed-token')).rejects.toMatchObject({
      code: 'INVALID_REFRESH_TOKEN',
    });
    expect(db.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, family: 'family-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('treats a lost compare-and-swap race as invalid and revokes the family', async () => {
    vi.mocked(db.refreshToken.findUnique).mockResolvedValue({
      id: 'refresh-1',
      userId: user.id,
      family: 'family-1',
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
      user,
    } as any);
    vi.mocked(db.refreshToken.updateMany)
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });

    await expect(service.refreshTokens('racing-token')).rejects.toMatchObject({
      code: 'INVALID_REFRESH_TOKEN',
    });
    expect(db.refreshToken.create).not.toHaveBeenCalled();
    expect(db.refreshToken.updateMany).toHaveBeenCalledTimes(2);
  });

  it('changes a verified password, clears the rotation flag, and revokes every session', async () => {
    vi.mocked(db.user.findFirst).mockResolvedValue({
      id: user.id,
      passwordHash: user.passwordHash,
    } as any);
    vi.mocked(verifyPassword)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    vi.mocked(hashPassword).mockResolvedValue('new-password-hash');
    vi.mocked(db.refreshToken.updateMany).mockResolvedValue({ count: 3 });

    await service.changePassword(user.id, {
      currentPassword: 'TemporaryPassword123!',
      newPassword: 'PrivatePassword456!',
    });

    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: user.id },
      data: {
        passwordHash: 'new-password-hash',
        mustChangePassword: false,
      },
    });
    expect(db.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('rejects an incorrect current password without changing state', async () => {
    vi.mocked(db.user.findFirst).mockResolvedValue({
      id: user.id,
      passwordHash: user.passwordHash,
    } as any);
    vi.mocked(verifyPassword).mockResolvedValueOnce(false);

    await expect(
      service.changePassword(user.id, {
        currentPassword: 'IncorrectPassword123!',
        newPassword: 'PrivatePassword456!',
      })
    ).rejects.toMatchObject({ code: 'INVALID_CURRENT_PASSWORD' });
    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('rejects reuse of the current password hash', async () => {
    vi.mocked(db.user.findFirst).mockResolvedValue({
      id: user.id,
      passwordHash: user.passwordHash,
    } as any);
    vi.mocked(verifyPassword)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);

    await expect(
      service.changePassword(user.id, {
        currentPassword: strongPassword,
        newPassword: strongPassword,
      })
    ).rejects.toMatchObject({ code: 'PASSWORD_REUSE' });
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('recovers the sole active owner, rotates the code, revokes sessions, and audits no secrets', async () => {
    const recoveryCode = generateOwnerRecoveryCode();
    const recoveryCodeHash = hashOwnerRecoveryCode(recoveryCode);
    vi.mocked(db.user.findUnique).mockResolvedValue({
      ...user,
      org: { ownerRecoveryCodeHash: recoveryCodeHash },
    } as any);
    vi.mocked(db.user.findFirst).mockResolvedValue({ id: user.id } as any);
    vi.mocked(verifyPassword).mockResolvedValue(false);
    vi.mocked(hashPassword).mockResolvedValue('replacement-password-hash');
    vi.mocked(db.refreshToken.updateMany).mockResolvedValue({ count: 3 });

    const result = await service.recoverOwner({
      email: ' OWNER@example.com ',
      recoveryCode: ` ${recoveryCode} `,
      newPassword: 'ReplacementPassword456!',
      ipAddress: '192.0.2.44',
      userAgent: 'Recovery browser',
    });

    expect(result.recoveryCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.recoveryCode).not.toBe(recoveryCode);
    expect(db.organization.updateMany).toHaveBeenCalledWith({
      where: { id: user.orgId, ownerRecoveryCodeHash: recoveryCodeHash },
      data: {
        ownerRecoveryCodeHash: hashOwnerRecoveryCode(result.recoveryCode),
        ownerRecoveryCodeVersion: { increment: 1 },
        ownerRecoveryCodeRotatedAt: expect.any(Date),
      },
    });
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: user.id },
      data: {
        passwordHash: 'replacement-password-hash',
        mustChangePassword: false,
      },
    });
    expect(db.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    const auditInput = vi.mocked(db.auditLog.create).mock.calls[0][0];
    expect(auditInput).toEqual({
      data: expect.objectContaining({
        orgId: user.orgId,
        userId: null,
        entityType: 'User',
        entityId: user.id,
        action: 'OWNER_CREDENTIAL_RECOVERY',
        ipAddress: '192.0.2.44',
        userAgent: 'Recovery browser',
      }),
    });
    const serializedAudit = JSON.stringify(auditInput);
    expect(serializedAudit).not.toContain(recoveryCode);
    expect(serializedAudit).not.toContain(recoveryCodeHash);
    expect(serializedAudit).not.toContain(result.recoveryCode);
    expect(serializedAudit).not.toContain('replacement-password-hash');
  });

  it('rejects an unknown email or invalid owner recovery code generically', async () => {
    vi.mocked(db.user.findUnique).mockResolvedValue(null);

    await expect(
      service.recoverOwner({
        email: 'missing@example.com',
        recoveryCode: generateOwnerRecoveryCode(),
        newPassword: 'ReplacementPassword456!',
      })
    ).rejects.toMatchObject({
      code: 'INVALID_RECOVERY_CODE',
      message: 'Invalid email or recovery code',
    });
    expect(db.organization.updateMany).not.toHaveBeenCalled();
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('keeps the recovery code of a closed organization for when it is open again', async () => {
    const recoveryCode = generateOwnerRecoveryCode();
    vi.mocked(db.user.findUnique).mockResolvedValue({
      ...user,
      org: { closedAt: new Date(), ownerRecoveryCodeHash: hashOwnerRecoveryCode(recoveryCode) },
    } as any);
    const recover = (code: string) => service.recoverOwner({
      email: user.email, recoveryCode: code, newPassword: 'ReplacementPassword456!',
    });

    await expect(recover(generateOwnerRecoveryCode())).rejects.toMatchObject({ code: 'INVALID_RECOVERY_CODE' });
    await expect(recover(recoveryCode)).rejects.toMatchObject({ code: 'ORGANIZATION_CLOSED' });
    expect(db.organization.updateMany).not.toHaveBeenCalled();
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('permits recovery only when the supplied account is the sole active owner', async () => {
    const recoveryCode = generateOwnerRecoveryCode();
    vi.mocked(db.user.findUnique).mockResolvedValue({
      ...user,
      org: { ownerRecoveryCodeHash: hashOwnerRecoveryCode(recoveryCode) },
    } as any);
    vi.mocked(db.user.findFirst).mockResolvedValue({ id: user.id } as any);
    vi.mocked(db.user.count).mockResolvedValue(2);
    vi.mocked(verifyPassword).mockResolvedValue(false);

    await expect(
      service.recoverOwner({
        email: user.email,
        recoveryCode,
        newPassword: 'ReplacementPassword456!',
      })
    ).rejects.toMatchObject({ code: 'INVALID_RECOVERY_CODE' });
    expect(db.organization.updateMany).not.toHaveBeenCalled();
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('atomically refuses a recovery code that another request already consumed', async () => {
    const recoveryCode = generateOwnerRecoveryCode();
    vi.mocked(db.user.findUnique).mockResolvedValue({
      ...user,
      org: { ownerRecoveryCodeHash: hashOwnerRecoveryCode(recoveryCode) },
    } as any);
    vi.mocked(db.user.findFirst).mockResolvedValue({ id: user.id } as any);
    vi.mocked(db.organization.updateMany).mockResolvedValue({ count: 0 });
    vi.mocked(verifyPassword).mockResolvedValue(false);

    await expect(
      service.recoverOwner({
        email: user.email,
        recoveryCode,
        newPassword: 'ReplacementPassword456!',
      })
    ).rejects.toMatchObject({ code: 'INVALID_RECOVERY_CODE' });
    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  it('lets the authenticated owner establish or rotate recovery without revoking sessions', async () => {
    vi.mocked(db.user.findFirst).mockResolvedValue({
      id: user.id,
      orgId: user.orgId,
      passwordHash: user.passwordHash,
    } as any);
    vi.mocked(db.organization.findUnique).mockResolvedValue({
      ownerRecoveryCodeHash: null,
      ownerRecoveryCodeVersion: 0,
    } as any);
    vi.mocked(verifyPassword).mockResolvedValue(true);

    const result = await service.rotateOwnerRecoveryCode(user.id, {
      currentPassword: strongPassword,
      ipAddress: '192.0.2.45',
      userAgent: 'Owner browser',
    });

    expect(result.recoveryCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(db.organization.updateMany).toHaveBeenCalledWith({
      where: {
        id: user.orgId,
        ownerRecoveryCodeVersion: 0,
        ownerRecoveryCodeHash: null,
      },
      data: {
        ownerRecoveryCodeHash: hashOwnerRecoveryCode(result.recoveryCode),
        ownerRecoveryCodeVersion: { increment: 1 },
        ownerRecoveryCodeRotatedAt: expect.any(Date),
      },
    });
    expect(db.refreshToken.updateMany).not.toHaveBeenCalled();
    const auditInput = vi.mocked(db.auditLog.create).mock.calls[0][0];
    expect(auditInput).toEqual({
      data: expect.objectContaining({
        orgId: user.orgId,
        userId: user.id,
        entityType: 'Organization',
        entityId: user.orgId,
        action: 'OWNER_RECOVERY_CODE_ROTATED',
        oldValues: {
          recoveryConfigured: false,
          recoveryCodeVersion: 0,
        },
        newValues: {
          recoveryConfigured: true,
          recoveryCodeVersion: 1,
        },
      }),
    });
    expect(JSON.stringify(auditInput)).not.toContain(result.recoveryCode);
    expect(JSON.stringify(auditInput)).not.toContain(
      hashOwnerRecoveryCode(result.recoveryCode)
    );
  });

  it('requires the current password before rotating an owner recovery code', async () => {
    vi.mocked(db.user.findFirst).mockResolvedValue({
      id: user.id,
      orgId: user.orgId,
      passwordHash: user.passwordHash,
    } as any);
    vi.mocked(verifyPassword).mockResolvedValue(false);

    await expect(
      service.rotateOwnerRecoveryCode(user.id, {
        currentPassword: 'IncorrectPassword123!',
      })
    ).rejects.toMatchObject({ code: 'INVALID_CURRENT_PASSWORD' });
    expect(db.organization.findUnique).not.toHaveBeenCalled();
    expect(db.organization.updateMany).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  it('rejects a weak replacement before querying credential state', async () => {
    vi.mocked(passwordStrengthError).mockReturnValue(
      'Password must include a symbol'
    );

    await expect(
      service.changePassword(user.id, {
        currentPassword: strongPassword,
        newPassword: 'NoSymbolPassword123',
      })
    ).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
    expect(db.user.findFirst).not.toHaveBeenCalled();
  });

  it('logout revokes only the matching user session family', async () => {
    vi.mocked(db.refreshToken.findUnique).mockResolvedValue({
      userId: user.id,
      family: 'family-1',
    } as any);
    vi.mocked(db.refreshToken.updateMany).mockResolvedValue({ count: 2 });

    await service.logout(user.id, 'refresh-token');

    expect(db.refreshToken.findUnique).toHaveBeenCalledWith({
      where: { tokenHash: hashRefreshToken('refresh-token') },
    });
    expect(db.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, family: 'family-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('logoutAll revokes every live family for the user without deleting evidence', async () => {
    vi.mocked(db.refreshToken.updateMany).mockResolvedValue({ count: 3 });

    await service.logoutAll(user.id);

    expect(db.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });
});
