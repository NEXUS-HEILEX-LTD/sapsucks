import { db } from '@/shared/db/client';
import { ConfigurationError, DomainError } from '@/shared/errors';
import { createInviteCommand } from './invite-create';
import { deleteClosedCommand } from './org-delete-closed';
import { reopenOrganizationCommand } from './org-reopen';
import { openTerminal, UsageError, type Terminal } from './terminal';

/*
 * Commands for whoever runs the site. package.json names them (pnpm invite:create), and the
 * Docker "migration" image contains them, because the application image has no package manager.
 */
const commands: Record<string, (args: string[], terminal: Terminal) => Promise<void>> = {
  'invite:create': createInviteCommand,
  'org:reopen': reopenOrganizationCommand,
  'org:delete-closed': deleteClosedCommand,
};

/** Outside containers the settings are in .env, which Next.js reads but plain Node.js does not. */
function loadEnvFile(): void {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function main([name, ...args]: string[]): Promise<void> {
  const command = name ? commands[name] : undefined;
  if (!command) throw new UsageError(`Commands: ${Object.keys(commands).join(', ')}`);
  loadEnvFile();
  const terminal = openTerminal();
  try {
    await command(args, terminal);
  } finally {
    terminal.close();
    await db.$disconnect();
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const explained = [UsageError, DomainError, ConfigurationError].some((type) => error instanceof type);
  console.error(explained ? (error as Error).message : error);
  process.exitCode = 1;
});
