import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/shared/db/client';
import {
  generateTemporaryPassword,
  hashPassword,
  passwordStrengthError,
  verifyPassword,
} from '@/core/auth/password';
import { AdminUserService } from './user-service';

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn(),
    user: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
    refreshToken: { updateMany: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));

vi.mock('@/core/auth/password', () => ({
  generateTemporaryPassword: vi.fn(),
  hashPassword: vi.fn(),
  passwordStrengthError: vi.fn(),
  verifyPassword: vi.fn(),
}));

const strongTemporaryPassword = 'TemporaryPassword123!';
const generatedTemporaryPassword = 'GeneratedPassword456!';

const orgId = 'org-1';
const owner = {
  id: 'owner-1',
  orgId,
  email: 'owner@example.com',
  name: 'Owner',
  role: 'OWNER' as const,
  permissions: [],
  isActive: true,
  deletedAt: null,
  mustChangePassword: false,
};
const admin = {
  ...owner,
  id: 'admin-1',
  email: 'admin@example.com',
  name: 'Admin',
  role: 'ADMIN' as const,
};
const viewer = {
  ...owner,
  id: 'viewer-1',
  email: 'viewer@example.com',
  name: 'Viewer',
  role: 'VIEWER' as const,
};

function createdUser(
  role: typeof owner.role | typeof admin.role | typeof viewer.role,
  permissions: string[] = []
) {
  return {
    ...viewer,
    id: 'created-1',
    role,
    permissions,
  };
}

function mockActorAndTarget(actor: object, target: object): void {
  vi.mocked(db.user.findFirst)
    .mockResolvedValueOnce(actor as any)
    .mockResolvedValueOnce(target as any);
}

describe('AdminUserService anti-escalation', () => {
  let service: AdminUserService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new AdminUserService();
    vi.mocked(db.$transaction).mockImplementation(async (callback: any) =>
      callback(db)
    );
    vi.mocked(hashPassword).mockResolvedValue('password-hash');
    vi.mocked(passwordStrengthError).mockReturnValue(null);
    vi.mocked(generateTemporaryPassword).mockReturnValue(
      generatedTemporaryPassword
    );
    vi.mocked(verifyPassword).mockResolvedValue(false);
    vi.mocked(db.auditLog.create).mockResolvedValue({} as any);
    vi.mocked(db.refreshToken.updateMany).mockResolvedValue({ count: 1 });
  });

  it.each([
    { role: 'OWNER', permissions: [], description: 'owner role' },
    { role: 'ADMIN', permissions: [], description: 'equal role' },
    { role: 'VIEWER', permissions: ['*'], description: 'full wildcard' },
    { role: 'VIEWER', permissions: ['sales.*'], description: 'module wildcard' },
    {
      role: 'VIEWER',
      permissions: ['audit.delete'],
      description: 'permission the actor lacks',
    },
  ] as const)(
    'blocks an admin from creating a user with $description',
    async ({ role, permissions }) => {
      vi.mocked(db.user.findFirst).mockResolvedValue(admin as any);

      await expect(
        service.create(
          { id: admin.id, orgId },
          {
            email: 'new@example.com',
            name: 'New User',
            password: strongTemporaryPassword,
            role,
            permissions: [...permissions],
          }
        )
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(db.user.create).not.toHaveBeenCalled();
    }
  );

  it('allows an admin to create a lower-role user with a permission the admin possesses', async () => {
    vi.mocked(db.user.findFirst).mockResolvedValue(admin as any);
    vi.mocked(db.user.create).mockResolvedValue(
      createdUser('VIEWER', ['sales.orders.read']) as any
    );

    await expect(
      service.create(
        { id: admin.id, orgId },
        {
          email: ' New@Example.com ',
          name: ' New User ',
          password: strongTemporaryPassword,
          role: 'VIEWER',
          permissions: [' sales.orders.read ', 'sales.orders.read'],
        }
      )
    ).resolves.toMatchObject({ role: 'VIEWER' });

    expect(db.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        email: 'new@example.com',
        name: 'New User',
        role: 'VIEWER',
        permissions: ['sales.orders.read'],
        mustChangePassword: true,
      }),
      select: expect.any(Object),
    });
  });

  it.each([
    { target: owner, update: { name: 'Renamed Owner' }, description: 'owner' },
    {
      target: { ...admin, id: 'admin-2' },
      update: { name: 'Renamed Admin' },
      description: 'equal-role user',
    },
    {
      target: { ...viewer, permissions: ['sales.*'] },
      update: { name: 'Renamed' },
      description: 'wildcard user',
    },
  ] as const)(
    'blocks a non-owner from modifying a $description',
    async ({ target, update }) => {
      mockActorAndTarget(admin, target);

      await expect(
        service.update(
          { id: admin.id, orgId },
          { id: target.id, ...update }
        )
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(db.user.update).not.toHaveBeenCalled();
    }
  );

  it('blocks self role, permission, and active-state changes', async () => {
    for (const update of [
      { role: 'OWNER' as const },
      { permissions: ['finance.accounts.read'] },
      { isActive: false },
    ]) {
      vi.mocked(db.user.findFirst).mockReset();
      mockActorAndTarget(admin, admin);
      await expect(
        service.update(
          { id: admin.id, orgId },
          { id: admin.id, ...update }
        )
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('blocks a non-owner from promoting a lower-role user to owner', async () => {
    mockActorAndTarget(admin, viewer);

    await expect(
      service.update(
        { id: admin.id, orgId },
        { id: viewer.id, role: 'OWNER' }
      )
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('preserves self profile edits when sensitive fields are unchanged', async () => {
    mockActorAndTarget(admin, admin);
    vi.mocked(db.user.update).mockResolvedValue({
      ...admin,
      name: 'Updated Admin',
    } as any);

    await expect(
      service.update(
        { id: admin.id, orgId },
        {
          id: admin.id,
          name: ' Updated Admin ',
          role: 'ADMIN',
          permissions: [],
          isActive: true,
        }
      )
    ).resolves.toMatchObject({ name: 'Updated Admin' });
    expect(db.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('protects the last active owner from demotion', async () => {
    const otherOwner = { ...owner, id: 'owner-2' };
    mockActorAndTarget(owner, otherOwner);
    vi.mocked(db.user.count).mockResolvedValue(1);

    await expect(
      service.update(
        { id: owner.id, orgId },
        { id: otherOwner.id, role: 'ADMIN' }
      )
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('lets an owner create another owner with wildcard permissions', async () => {
    vi.mocked(db.user.findFirst).mockResolvedValue(owner as any);
    vi.mocked(db.user.create).mockResolvedValue(
      createdUser('OWNER', ['*']) as any
    );

    await expect(
      service.create(
        { id: owner.id, orgId },
        {
          email: 'second-owner@example.com',
          name: 'Second Owner',
          password: strongTemporaryPassword,
          role: 'OWNER',
          permissions: ['*'],
        }
      )
    ).resolves.toMatchObject({ role: 'OWNER', permissions: ['*'] });
  });

  it('lets an owner demote or deactivate another owner when an active owner remains', async () => {
    const otherOwner = { ...owner, id: 'owner-2' };
    mockActorAndTarget(owner, otherOwner);
    vi.mocked(db.user.count).mockResolvedValue(2);
    vi.mocked(db.user.update).mockResolvedValue({
      ...otherOwner,
      role: 'ADMIN',
    } as any);

    await expect(
      service.update(
        { id: owner.id, orgId },
        { id: otherOwner.id, role: 'ADMIN' }
      )
    ).resolves.toMatchObject({ role: 'ADMIN' });

    vi.mocked(db.user.findFirst).mockReset();
    mockActorAndTarget(owner, otherOwner);
    vi.mocked(db.user.count).mockResolvedValue(2);
    vi.mocked(db.user.update).mockResolvedValue({
      ...otherOwner,
      isActive: false,
    } as any);
    await expect(
      service.deactivate({ id: owner.id, orgId }, otherOwner.id)
    ).resolves.toBeUndefined();
  });

  it('lets an owner grant wildcard permissions to another user', async () => {
    mockActorAndTarget(owner, viewer);
    vi.mocked(db.user.update).mockResolvedValue({
      ...viewer,
      permissions: ['sales.*'],
    } as any);

    await expect(
      service.update(
        { id: owner.id, orgId },
        { id: viewer.id, permissions: ['sales.*'] }
      )
    ).resolves.toMatchObject({ permissions: ['sales.*'] });
  });

  it('lets an owner generate a one-time password without auditing the secret', async () => {
    mockActorAndTarget(owner, {
      ...viewer,
      passwordHash: 'old-password-hash',
    });
    vi.mocked(db.user.update).mockResolvedValue({
      ...viewer,
      mustChangePassword: true,
    } as any);

    const result = await service.resetPassword(
      { id: owner.id, orgId },
      { id: viewer.id }
    );

    expect(result.temporaryPassword).toBe(generatedTemporaryPassword);
    expect(hashPassword).toHaveBeenCalledWith(generatedTemporaryPassword);
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: viewer.id },
      data: {
        passwordHash: 'password-hash',
        mustChangePassword: true,
      },
      select: expect.any(Object),
    });
    expect(db.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: viewer.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    const auditInput = vi.mocked(db.auditLog.create).mock.calls.at(-1)?.[0];
    expect(JSON.stringify(auditInput)).not.toContain(generatedTemporaryPassword);
    expect(JSON.stringify(auditInput)).not.toContain('password-hash');
  });

  it('accepts an owner-supplied strong temporary password', async () => {
    mockActorAndTarget(owner, {
      ...viewer,
      passwordHash: 'old-password-hash',
    });
    vi.mocked(db.user.update).mockResolvedValue({
      ...viewer,
      mustChangePassword: true,
    } as any);

    await expect(
      service.resetPassword(
        { id: owner.id, orgId },
        { id: viewer.id, temporaryPassword: strongTemporaryPassword }
      )
    ).resolves.toMatchObject({ temporaryPassword: strongTemporaryPassword });
    expect(hashPassword).toHaveBeenCalledWith(strongTemporaryPassword);
  });

  it('blocks non-owners and self-reset through the administrative path', async () => {
    mockActorAndTarget(admin, {
      ...viewer,
      passwordHash: 'old-password-hash',
    });
    await expect(
      service.resetPassword(
        { id: admin.id, orgId },
        { id: viewer.id, temporaryPassword: strongTemporaryPassword }
      )
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    vi.mocked(db.user.findFirst).mockReset();
    mockActorAndTarget(owner, {
      ...owner,
      passwordHash: 'old-password-hash',
    });
    await expect(
      service.resetPassword(
        { id: owner.id, orgId },
        { id: owner.id, temporaryPassword: strongTemporaryPassword }
      )
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('revokes sessions after a legitimate lower-user privilege change', async () => {
    mockActorAndTarget(admin, viewer);
    vi.mocked(db.user.update).mockResolvedValue({
      ...viewer,
      permissions: ['sales.orders.read'],
    } as any);

    await service.update(
      { id: admin.id, orgId },
      { id: viewer.id, permissions: ['sales.orders.read'] }
    );

    expect(db.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: viewer.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });
});
