import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { businessDate, organizationTimeZone } from '@/shared/business-date';

export interface AutomaticStatusChange {
  entityType: 'SalesQuote' | 'SalesInvoice' | 'PurBill';
  id: string;
  oldStatus: string;
  newStatus: string;
}

const auditAction: Record<AutomaticStatusChange['entityType'], { action: string; reason: string }> = {
  SalesQuote: { action: 'EXPIRE', reason: 'Valid-until date passed' },
  SalesInvoice: { action: 'MARK_OVERDUE', reason: 'Due date passed' },
  PurBill: { action: 'MARK_OVERDUE', reason: 'Due date passed' },
};

/**
 * Applies the date-driven statuses of one organization, so no scheduler is needed: services call
 * this before they list or read quotes, invoices and bills.
 *
 * - Draft and sent quotes whose valid-until date has passed become EXPIRED.
 * - Sent and partially paid invoices, and received and partially paid bills, whose due date has
 *   passed become OVERDUE. (Payments and reversals set PARTIAL/SENT/RECEIVED again; the next
 *   refresh re-applies OVERDUE while the document is still past due and open.)
 *
 * "Passed" means before today's calendar date in the organization time zone, so a document due
 * today is not overdue yet. The work is one settings read and one UPDATE ... RETURNING statement;
 * rows another request already changed are skipped, so each change is audited exactly once.
 */
export async function refreshAutomaticStatuses(
  orgId: string,
  now: Date = new Date()
): Promise<AutomaticStatusChange[]> {
  const organization = await db.organization.findUnique({
    where: { id: orgId },
    select: { settings: true },
  });
  if (!organization) return [];
  // A date literal compares with the timestamp columns (which hold UTC) independently of the
  // database session time zone.
  const today = businessDate(now, organizationTimeZone(organization.settings)).toISOString().slice(0, 10);

  return db.$transaction(async (tx) => {
    const changes = await tx.$queryRaw<AutomaticStatusChange[]>(Prisma.sql`
      WITH expired_quotes AS (
        UPDATE "sales_quotes" AS target
        SET "status" = 'EXPIRED', "updated_at" = NOW()
        FROM "sales_quotes" AS previous
        WHERE target."id" = previous."id"
          AND target."org_id" = ${orgId}
          AND target."status" IN ('DRAFT', 'SENT')
          AND target."valid_until" < CAST(${today} AS date)
        RETURNING 'SalesQuote'::text AS "entityType", target."id", previous."status"::text AS "oldStatus",
          'EXPIRED'::text AS "newStatus"
      ),
      overdue_invoices AS (
        UPDATE "sales_invoices" AS target
        SET "status" = 'OVERDUE', "updated_at" = NOW()
        FROM "sales_invoices" AS previous
        WHERE target."id" = previous."id"
          AND target."org_id" = ${orgId}
          AND target."status" IN ('SENT', 'PARTIAL')
          AND target."due_date" < CAST(${today} AS date)
        RETURNING 'SalesInvoice'::text AS "entityType", target."id", previous."status"::text AS "oldStatus",
          'OVERDUE'::text AS "newStatus"
      ),
      overdue_bills AS (
        UPDATE "pur_bills" AS target
        SET "status" = 'OVERDUE', "updated_at" = NOW()
        FROM "pur_bills" AS previous
        WHERE target."id" = previous."id"
          AND target."org_id" = ${orgId}
          AND target."status" IN ('RECEIVED', 'PARTIAL')
          AND target."due_date" < CAST(${today} AS date)
        RETURNING 'PurBill'::text AS "entityType", target."id", previous."status"::text AS "oldStatus",
          'OVERDUE'::text AS "newStatus"
      )
      SELECT * FROM expired_quotes
      UNION ALL SELECT * FROM overdue_invoices
      UNION ALL SELECT * FROM overdue_bills
    `);
    if (changes.length > 0) {
      await tx.auditLog.createMany({
        data: changes.map((change) => ({
          orgId,
          userId: null,
          entityType: change.entityType,
          entityId: change.id,
          action: auditAction[change.entityType].action,
          oldValues: { status: change.oldStatus },
          newValues: {
            status: change.newStatus,
            automatic: true,
            reason: auditAction[change.entityType].reason,
          },
        })),
      });
    }
    return changes;
  });
}
