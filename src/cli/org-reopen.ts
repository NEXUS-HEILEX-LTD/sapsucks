import { closedOrganizations, reopenOrganization } from '@/modules/admin/organization-closing';
import { UsageError, type Terminal } from './terminal';

const USAGE = 'Usage: pnpm org:reopen <slug>';

export async function reopenOrganizationCommand(args: string[], terminal: Terminal): Promise<void> {
  const [slug, ...others] = args;
  if (others.length > 0 || slug?.startsWith('-')) throw new UsageError(USAGE);

  if (!slug) {
    const closed = await closedOrganizations();
    if (closed.length === 0) {
      terminal.print('No organization is closed.');
      return;
    }
    terminal.print('Closed organizations:');
    for (const organization of closed) {
      terminal.print(`  ${organization.slug}  ${organization.name}, closed on ${organization.closedAt.toISOString().slice(0, 10)}`);
    }
    terminal.print(`\n${USAGE}`);
    return;
  }

  const { name } = await reopenOrganization(slug);
  terminal.print(`${name} is open again. Its users can sign in with the passwords they had.`);
}
