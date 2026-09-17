import { Prisma, type UserRole } from '@prisma/client';
import { getEffectivePermissions, hasPermission } from '@/core/permissions';
import {
  generateTemporaryPassword,
  hashPassword,
  passwordStrengthError,
  verifyPassword,
} from '@/core/auth/password';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { writeAudit, type TransactionClient } from '@/shared/db/erp';

const roleTier: Record<UserRole, number> = {
  OWNER: 4,
  ADMIN: 3,
  SALES_MANAGER: 2,
  ACCOUNTANT: 2,
  SALES_REP: 1,
  WAREHOUSE: 1,
  VIEWER: 0,
};

const managedUserSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  permissions: true,
  isActive: true,
  mustChangePassword: true,
} as const;

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

interface ActorReference {
  id: string;
  orgId: string;
}

interface ActorState extends ActorReference {
  role: UserRole;
  permissions: string[];
  isActive: boolean;
  deletedAt: Date | null;
}

interface TargetState {
  id: string;
  role: UserRole;
  permissions: string[];
  isActive: boolean;
}

export interface CreateManagedUserInput {
  email: string;
  name: string;
  password: string;
  role: UserRole;
  permissions: string[];
}

export interface UpdateManagedUserInput {
  id: string;
  name?: string;
  role?: UserRole;
  permissions?: string[];
  isActive?: boolean;
}

export interface ResetManagedUserPasswordInput {
  id: string;
  temporaryPassword?: string;
}

function assertStrongManagedPassword(password: string): void {
  const error = passwordStrengthError(password);
  if (error) throw new DomainError(error, 'BAD_REQUEST');
}

function normalizedPermissions(permissions: string[]): string[] {
  const normalized = [...new Set(permissions.map((permission) => permission.trim()))];
  if (normalized.some((permission) => !isSupportedPermission(permission))) {
    throw new DomainError('One or more permissions are invalid');
  }
  return normalized;
}

function samePermissions(left: string[], right: string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return (
    leftSet.size === rightSet.size &&
    [...leftSet].every((permission) => rightSet.has(permission))
  );
}

export function isSupportedPermission(permission: string): boolean {
  const value = permission.trim();
  if (value === '*') return true;

  const parts = value.split('.');
  const isName = (part: string) => /^[a-z][a-z0-9-]*$/.test(part);

  if (parts.length === 2) {
    if (parts[0] === '*') return parts[1] === 'read';
    return isName(parts[0]) && (parts[1] === '*' || isName(parts[1]));
  }

  if (parts.length === 3) {
    return (
      isName(parts[0]) &&
      isName(parts[1]) &&
      (parts[2] === '*' || isName(parts[2]))
    );
  }

  return false;
}

function containsWildcard(permissions: string[]): boolean {
  return permissions.some((permission) =>
    permission.trim().split('.').some((part) => part === '*')
  );
}

function assertCanGrantPermissions(
  actor: ActorState,
  permissions: string[]
): void {
  if (actor.role !== 'OWNER' && containsWildcard(permissions)) {
    throw new DomainError(
      'Only an owner can grant wildcard permissions',
      'FORBIDDEN'
    );
  }

  const actorPermissions = getEffectivePermissions(
    actor.role,
    actor.permissions
  );
  const unauthorized = permissions.find(
    (permission) => !hasPermission(actorPermissions, permission)
  );
  if (unauthorized) {
    throw new DomainError(
      'You cannot grant a permission you do not possess',
      'FORBIDDEN'
    );
  }
}

function assertCanCreate(
  actor: ActorState,
  role: UserRole,
  permissions: string[]
): void {
  if (actor.role !== 'OWNER') {
    if (role === 'OWNER') {
      throw new DomainError('Only an owner can create another owner', 'FORBIDDEN');
    }
    if (roleTier[role] >= roleTier[actor.role]) {
      throw new DomainError(
        'You can create users only below your role',
        'FORBIDDEN'
      );
    }
  }

  assertCanGrantPermissions(actor, permissions);
}

function assertCanUpdate(
  actor: ActorState,
  target: TargetState,
  input: UpdateManagedUserInput,
  permissions: string[] | undefined
): void {
  const roleChanged = input.role !== undefined && input.role !== target.role;
  const permissionsChanged =
    permissions !== undefined &&
    !samePermissions(permissions, target.permissions);
  const activeChanged =
    input.isActive !== undefined && input.isActive !== target.isActive;

  if (
    actor.id === target.id &&
    (roleChanged || permissionsChanged || activeChanged)
  ) {
    throw new DomainError(
      'You cannot change your own role, permissions, or active status',
      'FORBIDDEN'
    );
  }

  // A user may still edit non-sensitive profile fields (for example, their
  // display name). The hierarchy rules below govern management of other users.
  if (actor.id === target.id) return;

  if (actor.role !== 'OWNER') {
    if (target.role === 'OWNER') {
      throw new DomainError('Only an owner can manage an owner', 'FORBIDDEN');
    }
    if (containsWildcard(target.permissions)) {
      throw new DomainError(
        'Only an owner can manage a user with wildcard permissions',
        'FORBIDDEN'
      );
    }
    if (roleTier[target.role] >= roleTier[actor.role]) {
      throw new DomainError(
        'You can manage users only below your role',
        'FORBIDDEN'
      );
    }
    if (input.role === 'OWNER') {
      throw new DomainError('Only an owner can promote an owner', 'FORBIDDEN');
    }
    if (input.role !== undefined && roleTier[input.role] >= roleTier[actor.role]) {
      throw new DomainError(
        'You can assign roles only below your role',
        'FORBIDDEN'
      );
    }
  }

  if (permissions !== undefined) {
    assertCanGrantPermissions(actor, permissions);
  }
}

async function loadActor(
  tx: TransactionClient,
  actor: ActorReference
): Promise<ActorState> {
  const current = await tx.user.findFirst({
    where: {
      id: actor.id,
      orgId: actor.orgId,
      isActive: true,
      deletedAt: null,
    },
    select: {
      id: true,
      orgId: true,
      role: true,
      permissions: true,
      isActive: true,
      deletedAt: true,
    },
  });
  if (!current) {
    throw new DomainError('The acting user is not active', 'FORBIDDEN');
  }
  return current;
}

export class AdminUserService {
  async create(actorRef: ActorReference, input: CreateManagedUserInput) {
    return db.$transaction(async (tx) => {
      const actor = await loadActor(tx, actorRef);
      const permissions = normalizedPermissions(input.permissions);
      assertCanCreate(actor, input.role, permissions);
      assertStrongManagedPassword(input.password);

      const user = await tx.user.create({
        data: {
          orgId: actor.orgId,
          email: input.email.trim().toLowerCase(),
          name: input.name.trim(),
          passwordHash: await hashPassword(input.password),
          role: input.role,
          permissions,
          mustChangePassword: true,
        },
        select: managedUserSelect,
      });
      await writeAudit(tx, {
        orgId: actor.orgId,
        userId: actor.id,
        entityType: 'User',
        entityId: user.id,
        action: 'CREATE',
        newValues: {
          email: user.email,
          role: user.role,
          permissions: user.permissions,
        },
      });
      return user;
    }, transactionOptions);
  }

  async resetPassword(
    actorRef: ActorReference,
    input: ResetManagedUserPasswordInput
  ) {
    const temporaryPassword =
      input.temporaryPassword ?? generateTemporaryPassword();
    assertStrongManagedPassword(temporaryPassword);

    return db.$transaction(async (tx) => {
      const [actor, target] = await Promise.all([
        loadActor(tx, actorRef),
        tx.user.findFirst({
          where: { id: input.id, orgId: actorRef.orgId, deletedAt: null },
          select: {
            id: true,
            email: true,
            role: true,
            passwordHash: true,
          },
        }),
      ]);
      if (actor.role !== 'OWNER') {
        throw new DomainError(
          'Only an owner can reset user passwords',
          'FORBIDDEN'
        );
      }
      if (!target) throw new DomainError('User not found', 'NOT_FOUND');
      if (target.id === actor.id) {
        throw new DomainError(
          'Use the change-password flow for your own account',
          'FORBIDDEN'
        );
      }
      if (
        target.passwordHash &&
        (await verifyPassword(temporaryPassword, target.passwordHash))
      ) {
        throw new DomainError(
          'Temporary password must differ from the current password',
          'BAD_REQUEST'
        );
      }

      const user = await tx.user.update({
        where: { id: target.id },
        data: {
          passwordHash: await hashPassword(temporaryPassword),
          mustChangePassword: true,
        },
        select: managedUserSelect,
      });
      await tx.refreshToken.updateMany({
        where: { userId: target.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await writeAudit(tx, {
        orgId: actor.orgId,
        userId: actor.id,
        entityType: 'User',
        entityId: target.id,
        action: 'PASSWORD_RESET',
        newValues: {
          mustChangePassword: true,
          role: target.role,
        },
      });

      return { user, temporaryPassword };
    }, transactionOptions);
  }

  async update(actorRef: ActorReference, input: UpdateManagedUserInput) {
    return this.mutate(actorRef, input, 'UPDATE');
  }

  async deactivate(actorRef: ActorReference, id: string): Promise<void> {
    await this.mutate(actorRef, { id, isActive: false }, 'DEACTIVATE');
  }

  private async mutate(
    actorRef: ActorReference,
    input: UpdateManagedUserInput,
    action: 'UPDATE' | 'DEACTIVATE'
  ) {
    return db.$transaction(async (tx) => {
      const [actor, target] = await Promise.all([
        loadActor(tx, actorRef),
        tx.user.findFirst({
          where: { id: input.id, orgId: actorRef.orgId, deletedAt: null },
          select: {
            id: true,
            role: true,
            permissions: true,
            isActive: true,
          },
        }),
      ]);
      if (!target) throw new DomainError('User not found', 'NOT_FOUND');

      const permissions =
        input.permissions === undefined
          ? undefined
          : normalizedPermissions(input.permissions);
      assertCanUpdate(actor, target, input, permissions);

      const roleChanged = input.role !== undefined && input.role !== target.role;
      const permissionsChanged =
        permissions !== undefined &&
        !samePermissions(permissions, target.permissions);
      const activeChanged =
        input.isActive !== undefined && input.isActive !== target.isActive;

      if (
        target.role === 'OWNER' &&
        target.isActive &&
        ((input.role !== undefined && input.role !== 'OWNER') ||
          input.isActive === false)
      ) {
        const activeOwnerCount = await tx.user.count({
          where: {
            orgId: actor.orgId,
            role: 'OWNER',
            isActive: true,
            deletedAt: null,
          },
        });
        if (activeOwnerCount <= 1) {
          throw new DomainError(
            'The organization must retain an active owner',
            'CONFLICT'
          );
        }
      }

      const user = await tx.user.update({
        where: { id: target.id },
        data: {
          name: input.name?.trim(),
          role: input.role,
          permissions,
          isActive: input.isActive,
        },
        select: managedUserSelect,
      });

      if (roleChanged || permissionsChanged || activeChanged) {
        await tx.refreshToken.updateMany({
          where: { userId: target.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      await writeAudit(tx, {
        orgId: actor.orgId,
        userId: actor.id,
        entityType: 'User',
        entityId: target.id,
        action,
        oldValues: {
          role: target.role,
          permissions: target.permissions,
          isActive: target.isActive,
        },
        newValues: {
          role: user.role,
          permissions: user.permissions,
          isActive: user.isActive,
        },
      });
      return user;
    }, transactionOptions);
  }
}
