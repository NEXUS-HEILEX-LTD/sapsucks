import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { organizationTables, rowsOf, tableClient } from './organization-data';

const ROWS_PER_READ = 250;
const MAX_DURATION_MS = 30 * 60_000;

/** The organization's rows of one table without their secrets, a few hundred at a time. */
async function* rowsInBatches(
  tx: Prisma.TransactionClient,
  orgId: string,
  entry: (typeof organizationTables)[number]
) {
  const [model, { secrets }] = entry;
  let lastId = '';
  for (;;) {
    const rows = await tableClient(tx, model).findMany({
      where: { AND: [rowsOf(orgId, entry), { id: { gt: lastId } }] },
      orderBy: { id: 'asc' },
      take: ROWS_PER_READ,
      ...(secrets && { omit: Object.fromEntries(secrets.map((column) => [column, true as const])) }),
    });
    if (rows.length > 0) yield rows;
    if (rows.length < ROWS_PER_READ) return;
    lastId = rows[rows.length - 1].id;
  }
}

/**
 * Writes everything an organization has stored as one JSON document:
 *
 *   {"format": ..., "version": 1, "exportedAt": ..., "tables": {"User": [{...}, ...], ...}}
 *
 * Amounts are strings with their exact value, and times are in UTC. The next rows are read only
 * when `write` is done with the last ones, so neither a large organization nor a slow download
 * fills the memory. The whole export reads from one database snapshot, so it is consistent even
 * while people keep working.
 */
export async function exportOrganization(
  orgId: string,
  write: (text: string) => Promise<void>,
  now = new Date()
): Promise<void> {
  await db.$transaction(
    async (tx) => {
      await write(
        `{"format":"sapsucks-organization","version":1,"exportedAt":"${now.toISOString()}","tables":{`
      );
      let tableSeparator = '\n';
      for (const entry of organizationTables) {
        const [model, table] = entry;
        if (table.secret) continue;
        await write(`${tableSeparator}"${model}":[`);
        tableSeparator = ',\n';

        let rowSeparator = '\n';
        for await (const rows of rowsInBatches(tx, orgId, entry)) {
          await write(rowSeparator + rows.map((row) => JSON.stringify(row)).join(',\n'));
          rowSeparator = ',\n';
        }
        await write(']');
      }
      await write('\n}}\n');
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: MAX_DURATION_MS,
    }
  );
}
