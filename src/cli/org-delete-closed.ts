import { closedOrganizations, type ClosedOrganization } from '@/modules/admin/organization-closing';
import {
  closedOrganizationRetentionDays,
  countOrganizationRows,
  deletableFrom,
  deleteClosedOrganization,
  type RowCounts,
} from '@/modules/admin/organization-deletion';
import { printable, UsageError, type Terminal } from './terminal';

const day = (date: Date) => date.toISOString().slice(0, 10);
const formatted = (rows: number) => rows.toLocaleString('en-US');
const total = (counts: RowCounts) => formatted(counts.reduce((sum, { rows }) => sum + rows, 0));

/** Shows what deleting the organization would remove, and does it if the answer is its slug. */
async function offerDeletion(
  { id, name, slug, closedAt }: ClosedOrganization,
  retentionDays: number,
  terminal: Terminal
): Promise<void> {
  const counts = await countOrganizationRows(id);
  terminal.print(`\n${name} (${slug}), closed on ${day(closedAt)}, has these rows:`);
  for (const { model, rows } of counts) terminal.print(`${formatted(rows).padStart(12)}  ${model}`);
  terminal.print(`${total(counts).padStart(12)}  in total`);
  terminal.print('Deleting removes the organization, its users and all of these rows for good. Only a database backup will still have them.');

  const answer = await terminal.ask(`Type ${slug} to delete it, or press Enter to keep it: `);
  if (answer.trim() !== slug) {
    terminal.print(`Kept ${name}.`);
    return;
  }
  const deleted = await deleteClosedOrganization(id, retentionDays);
  terminal.print(`Deleted ${name} (${slug}, id ${id}) with ${total(deleted)} rows at ${new Date().toISOString()}.`);
  terminal.print('Its audit log is gone too, so keep this output as the record.');
}

export async function deleteClosedCommand(args: string[], terminal: Terminal): Promise<void> {
  const [slug, ...others] = args;
  if (others.length > 0 || slug?.startsWith('-')) {
    throw new UsageError('Usage: pnpm org:delete-closed [slug]');
  }

  const retentionDays = closedOrganizationRetentionDays();
  const closed = (await closedOrganizations())
    .filter((organization) => !slug || organization.slug === slug)
    .map((organization) => ({ ...organization, name: printable(organization.name) }));
  if (closed.length === 0) {
    terminal.print(slug ? `No closed organization has the slug "${slug}".` : 'No organization is closed.');
    return;
  }

  for (const organization of closed) {
    const from = deletableFrom(organization.closedAt, retentionDays);
    if (from > new Date()) {
      terminal.print(`${organization.name} (${organization.slug}), closed on ${day(organization.closedAt)}, cannot be deleted before ${day(from)}.`);
    } else {
      await offerDeletion(organization, retentionDays, terminal);
    }
  }
}
