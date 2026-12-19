import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { db } from '@/shared/db/client';

const run = promisify(execFile);
const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
const prismaDirectory = path.join(process.cwd(), 'prisma');

interface MigrationDatabase {
  /** Use raw SQL with it: its models describe the newest schema, not the one before the migration. */
  client: PrismaClient;
  /** Applies the migration being tested. */
  migrate: () => Promise<void>;
}

/**
 * Tests one migration in a database of its own, which starts with every earlier migration applied
 * and is dropped afterwards. The test adds the data that existed before the migration, calls
 * `migrate`, and checks what became of it. `prisma migrate deploy` applies the migrations, as in
 * production. Allow such a test a longer timeout, as the command takes a second or two.
 */
export async function withDatabaseBefore(
  migration: string,
  test: (database: MigrationDatabase) => Promise<void>
): Promise<void> {
  const migrations = (await readdir(path.join(prismaDirectory, 'migrations'), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (!migrations.includes(migration)) throw new Error(`There is no migration named ${migration}`);

  const name = `sapsucks_migration_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${name}`;
  // The command applies the migrations it finds next to the schema, so give it a folder to which
  // they are added step by step.
  const directory = await mkdtemp(path.join(tmpdir(), 'sapsucks-migration-'));
  const add = (file: string) => cp(path.join(prismaDirectory, file), path.join(directory, file), { recursive: true });
  const deploy = async () => {
    await run(process.execPath, [prismaCli, 'migrate', 'deploy', '--schema', path.join(directory, 'schema.prisma')], {
      env: { ...process.env, DATABASE_URL: url.toString(), CHECKPOINT_DISABLE: '1' },
    });
  };
  const client = new PrismaClient({ datasourceUrl: url.toString(), log: [] });

  try {
    await db.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
    await add('schema.prisma');
    await add('migrations/migration_lock.toml');
    for (const earlier of migrations.slice(0, migrations.indexOf(migration))) await add(`migrations/${earlier}`);
    await deploy();
    await test({
      client,
      migrate: async () => {
        await add(`migrations/${migration}`);
        await deploy();
      },
    });
  } finally {
    await client.$disconnect();
    await db.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await rm(directory, { recursive: true, force: true });
  }
}
