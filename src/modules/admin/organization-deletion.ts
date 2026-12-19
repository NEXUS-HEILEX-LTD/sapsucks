import type { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { ConfigurationError, DomainError } from '@/shared/errors';
import { organizationTables, rowsOf, tableClient } from './organization-data';

const DAY_MS = 86_400_000;
const MAX_RETENTION_DAYS = 36_500;

/**
 * Ten years, because many countries require accounting records to be kept for six to ten years,
 * also after a company stops using the system they are in.
 */
const DEFAULT_RETENTION_DAYS = 3_653;

/** How many days a closed organization is kept before it can be deleted for good. */
export function closedOrganizationRetentionDays(): number {
  const configured = process.env.CLOSED_ORGANIZATION_RETENTION_DAYS?.trim();
  if (!configured) return DEFAULT_RETENTION_DAYS;
  if (!/^\d+$/.test(configured) || Number(configured) > MAX_RETENTION_DAYS) {
    throw new ConfigurationError(
      `CLOSED_ORGANIZATION_RETENTION_DAYS must be a whole number of days from 0 to ${MAX_RETENTION_DAYS}, not "${configured}"`
    );
  }
  return Number(configured);
}

/** The first moment an organization closed at this time can be deleted. */
export function deletableFrom(closedAt: Date, retentionDays: number): Date {
  return new Date(closedAt.getTime() + retentionDays * DAY_MS);
}

export type RowCounts = Array<{ model: Prisma.ModelName; rows: number }>;

/** How many rows deleting the organization would remove from each table that has any. */
export async function countOrganizationRows(orgId: string): Promise<RowCounts> {
  const counts: RowCounts = [];
  for (const entry of organizationTables) {
    const rows = await tableClient(db, entry[0]).count({ where: rowsOf(orgId, entry) });
    if (rows > 0) counts.push({ model: entry[0], rows });
  }
  return counts;
}

/**
 * Deletes a closed organization and everything it stored, or nothing at all. Most foreign keys
 * refuse to delete a row that others still refer to, so the tables are emptied from the last one
 * in the list to the first.
 */
export async function deleteClosedOrganization(
  orgId: string,
  retentionDays: number,
  now = new Date()
): Promise<RowCounts> {
  return db.$transaction(
    async (tx) => {
      // Checked again here, and the row stays locked: someone may have just reopened it.
      const due = await tx.organization.updateMany({
        where: { id: orgId, closedAt: { lte: new Date(now.getTime() - retentionDays * DAY_MS) } },
        data: { updatedAt: now },
      });
      if (due.count !== 1) {
        throw new DomainError('The organization can no longer be deleted: it was reopened or changed. Nothing was deleted.', 'CONFLICT');
      }

      const deleted: RowCounts = [];
      for (const entry of [...organizationTables].reverse()) {
        const { count } = await tableClient(tx, entry[0]).deleteMany({ where: rowsOf(orgId, entry) });
        if (count > 0) deleted.push({ model: entry[0], rows: count });
      }
      return deleted;
    },
    { timeout: DAY_MS }
  );
}
