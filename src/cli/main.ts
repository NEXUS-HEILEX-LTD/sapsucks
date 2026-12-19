import { AuthConfigurationError } from '@/core/auth/jwt';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/errors';
import { createInviteCommand } from './invite-create';
import { reopenOrganizationCommand } from './org-reopen';
import { UsageError, type Terminal } from './terminal';

/*
 * Commands for whoever runs the site. package.json names them (pnpm invite:create), and the
 * Docker "migration" image contains them, because the application image has no package manager.
 */
const commands: Record<string, (args: string[], terminal: Terminal) => Promise<void>> = {
  'invite:create': createInviteCommand,
  'org:reopen': reopenOrganizationCommand,
};

const terminal: Terminal = {
  print: (line) => console.log(line),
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
  await command(args, terminal);
}

main(process.argv.slice(2))
  .catch((error: unknown) => {
    const explained = [UsageError, DomainError, AuthConfigurationError].some((type) => error instanceof type);
    console.error(explained ? (error as Error).message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
