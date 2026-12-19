import { verifyPassword } from '@/core/auth/password';
import { db } from '@/shared/db/client';
import { writeAudit } from '@/shared/db/erp';
import { DomainError } from '@/shared/errors';

/** Accented letters can be typed in two ways that look the same. */
function asTyped(name: string): string {
  return name.trim().normalize('NFC');
}

/**
 * Closes the organization for its owner, who confirms with the password and the name. Everyone is
 * signed out at once and nobody can sign in. The data stays as it is, so an operator can reopen
 * the organization.
 */
export async function closeOrganization(
  actor: { id: string; orgId: string },
  confirmation: { currentPassword: string; organizationName: string },
  origin?: { clientIp?: string; userAgent?: string | null }
): Promise<void> {
  const { id: userId, orgId } = actor;
  const owner = await db.user.findFirst({
    where: { id: userId, orgId, role: 'OWNER', isActive: true, deletedAt: null },
    select: { passwordHash: true, org: { select: { name: true } } },
  });
  if (!owner) throw new DomainError('Only an owner can close the organization', 'FORBIDDEN');
  if (asTyped(confirmation.organizationName) !== asTyped(owner.org.name)) {
    throw new DomainError(`To confirm, type the name exactly like this: ${owner.org.name}`);
  }
  if (!(await verifyPassword(confirmation.currentPassword, owner.passwordHash))) {
    throw new DomainError('Current password is incorrect');
  }

  const closedAt = new Date();
  await db.$transaction(async (tx) => {
    const closed = await tx.organization.updateMany({
      where: { id: orgId, closedAt: null },
      data: { closedAt },
    });
    if (closed.count !== 1) throw new DomainError('The organization is already closed', 'CONFLICT');

    const sessions = await tx.refreshToken.updateMany({
      where: { user: { orgId }, revokedAt: null },
      data: { revokedAt: closedAt },
    });
    await writeAudit(tx, {
      orgId,
      userId,
      entityType: 'Organization',
      entityId: orgId,
      action: 'CLOSE',
      newValues: { closedAt: closedAt.toISOString(), sessionsRevoked: sessions.count },
      origin,
    });
  });
}

export interface ClosedOrganization {
  id: string;
  slug: string;
  name: string;
  closedAt: Date;
}

/** The closed organizations, the longest closed first. */
export async function closedOrganizations(): Promise<ClosedOrganization[]> {
  const organizations = await db.organization.findMany({
    where: { closedAt: { not: null } },
    select: { id: true, slug: true, name: true, closedAt: true },
    orderBy: { closedAt: 'asc' },
  });
  return organizations.map(({ closedAt, ...organization }) => ({ ...organization, closedAt: closedAt! }));
}

/** Lets people sign in to a closed organization again, with the passwords they had. */
export async function reopenOrganization(slug: string): Promise<{ name: string }> {
  return db.$transaction(async (tx) => {
    const organization = await tx.organization.findUnique({
      where: { slug },
      select: { id: true, name: true, closedAt: true },
    });
    if (!organization) throw new DomainError(`No organization has the slug "${slug}"`, 'NOT_FOUND');

    const reopened = await tx.organization.updateMany({
      where: { id: organization.id, closedAt: { not: null } },
      data: { closedAt: null },
    });
    if (reopened.count !== 1) throw new DomainError(`The organization "${slug}" is not closed`, 'CONFLICT');

    await writeAudit(tx, {
      orgId: organization.id,
      entityType: 'Organization',
      entityId: organization.id,
      action: 'REOPEN',
      oldValues: { closedAt: organization.closedAt?.toISOString() ?? null },
    });
    return { name: organization.name };
  });
}
