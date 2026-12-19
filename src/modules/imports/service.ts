import { randomUUID } from 'node:crypto';
import { settingsObject } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import { writeAudit, type TransactionClient } from '@/shared/db/erp';
import { readSnapshot } from '@/shared/db/snapshot';
import { bulkTransaction, retryLostRaces } from '@/shared/db/transactions';
import { importers, type ImportUser } from './importers';
import { importKinds, type ImportKindName } from './kinds';
import { Sheet } from './sheet';

/** One problem for every row that can be in a file; with more, something is wrong with all of it. */
const MAX_LISTED_PROBLEMS = 5_000;

async function prepare(client: TransactionClient, user: ImportUser, name: ImportKindName, csv: string) {
  const sheet = Sheet.read(importKinds[name], csv);
  // Without any row that can be read, there is nothing to compare with the existing records.
  const prepared = sheet.rows.length > 0 ? await importers[name](client, sheet, user) : undefined;
  const problems = sheet.problems.toSorted((a, b) => (a.row ?? 0) - (b.row ?? 0));
  return {
    prepared,
    report: {
      rowCount: sheet.rows.length,
      problems: problems.slice(0, MAX_LISTED_PROBLEMS),
      problemCount: problems.length,
      notices: sheet.notices,
      preview: sheet.preview,
      total: prepared?.total ?? null,
    },
  };
}

/** Checks a file against the records there are now, without saving anything. */
export async function checkImport(user: ImportUser, name: ImportKindName, csv: string) {
  const { report } = await readSnapshot((client) => prepare(client, user, name, csv));
  return { ...report, idempotencyKey: randomUUID() };
}

/**
 * Checks the file again and saves all of it, or nothing if anything is wrong with it. Repeated with
 * the key of the same check, after a second click or a lost connection, it only answers again how
 * many records it imported.
 */
export async function runImport(user: ImportUser, name: ImportKindName, csv: string, idempotencyKey: string) {
  const { id: userId, orgId } = user;
  const event = { orgId, entityType: 'DataImport', entityId: idempotencyKey };
  return retryLostRaces(() => db.$transaction(async (tx) => {
    const earlier = await tx.auditLog.findFirst({ where: event, select: { newValues: true } });
    if (earlier) return { imported: Number(settingsObject(earlier.newValues).rows), report: null };

    const { prepared, report } = await prepare(tx, user, name, csv);
    if (!prepared || report.problemCount > 0) return { imported: null, report };
    await prepared.save(tx);
    await writeAudit(tx, {
      ...event,
      userId,
      action: 'IMPORT',
      newValues: { records: importKinds[name].title, rows: report.rowCount },
    });
    return { imported: report.rowCount, report: null };
  }, bulkTransaction));
}
