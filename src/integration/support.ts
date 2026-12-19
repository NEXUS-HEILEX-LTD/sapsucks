import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { expect, vi } from 'vitest';
import { db } from '@/shared/db/client';
import { appRouter } from '@/server/trpc/root';
import { createCallerFactory, type Context } from '@/server/trpc/trpc';

/** Calls the API in process, as the user in the given context. */
export const createCaller = createCallerFactory(appRouter);

/** Organizations created by the current test file; removeCreatedOrganizations() deletes them. */
export const createdOrganizationIds = new Set<string>();

async function databaseIsAvailable(): Promise<boolean> {
  if (!process.env.DATABASE_URL) return false;

  const probe = new PrismaClient({ log: [] });

  try {
    await probe.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  } finally {
    await probe.$disconnect();
  }
}

export const databaseAvailable = await databaseIsAvailable();

export function requestContext(user: Context['user'] = null): Context {
  return {
    user,
    clientIp: '127.0.0.1',
    refreshToken: null,
    requestId: `integration-${randomUUID()}`,
    responseHeaders: new Headers(),
    userAgent: 'vitest-postgresql-integration',
  };
}

export function numeric(value: unknown): number {
  return Number(String(value));
}

type TransactionRunner = (arg: unknown, options?: unknown) => Promise<unknown>;
type ModelName = Uncapitalize<Prisma.ModelName>;

/**
 * Hands the first `model.method` call inside an interactive transaction to `around`, which makes the
 * call itself. Transactions without such a call run unchanged. Restore the returned spy when done.
 */
function aroundFirstCall(model: ModelName, method: string, around: (call: () => Promise<unknown>) => Promise<unknown>) {
  const original = db.$transaction.bind(db) as unknown as TransactionRunner;
  const spy = vi.spyOn(db, '$transaction');
  let pending = true;
  spy.mockImplementation(((callback: (tx: unknown) => Promise<unknown>, options?: unknown) =>
    original(async (tx: unknown) => {
      const client = tx as Record<string | symbol, unknown>;
      const wrapped = new Proxy(client, {
        get(target, property) {
          const value = Reflect.get(target, property);
          if (property !== model) return typeof value === 'function' ? value.bind(target) : value;
          const delegate = value as Record<string | symbol, unknown>;
          return new Proxy(delegate, {
            get(modelTarget, name) {
              const member = Reflect.get(modelTarget, name);
              if (typeof member !== 'function') return member;
              if (name !== method || !pending) return member.bind(modelTarget);
              return (args: unknown) => {
                pending = false;
                return around(() => member.call(modelTarget, args));
              };
            },
          });
        },
      });
      return callback(wrapped);
    }, options)) as never);
  return spy;
}

/**
 * Runs `interleave` (another user's request, in its own transaction) right after the first
 * `findFirst` on `model` inside an interactive transaction, before that transaction writes: a
 * deterministic version of a concurrent change landing between a read and the writes based on it.
 * Restore the returned spy when done.
 */
export function interleaveAfterFirstRead(model: ModelName, interleave: () => Promise<unknown>) {
  return aroundFirstCall(model, 'findFirst', async (read) => {
    const result = await read();
    await interleave();
    return result;
  });
}

/**
 * Runs `interleave` right before the first `model.method` query inside an interactive
 * transaction, while the queries started before it carry on: a change that lands between the
 * queries of a report. Restore the returned spy when done.
 */
export function interleaveBeforeQuery(model: ModelName, method: string, interleave: () => Promise<unknown>) {
  return aroundFirstCall(model, method, async (query) => {
    await interleave();
    return query();
  });
}

/**
 * Runs `interleave` (another user's request, in its own transaction) when the next interactive
 * transaction has done all its work and is about to commit. PostgreSQL then refuses the commit
 * itself if the two can't both be serialized. Restore the returned spy when done.
 */
export function interleaveBeforeCommit(interleave: () => Promise<unknown>) {
  const original = db.$transaction.bind(db) as unknown as TransactionRunner;
  const spy = vi.spyOn(db, '$transaction');
  spy.mockImplementationOnce(((callback: (tx: unknown) => Promise<unknown>, options?: unknown) =>
    original(async (tx: unknown) => {
      const result = await callback(tx);
      await interleave();
      return result;
    }, options)) as never);
  return spy;
}

export function expectBalancedJournals(
  journals: Array<{
    totalDebits: unknown;
    totalCredits: unknown;
    lines: Array<{ debit: unknown; credit: unknown }>;
  }>
): void {
  expect(journals.length).toBeGreaterThan(0);

  for (const journal of journals) {
    const lineDebits = journal.lines.reduce(
      (total, line) => total + numeric(line.debit),
      0
    );
    const lineCredits = journal.lines.reduce(
      (total, line) => total + numeric(line.credit),
      0
    );

    expect(journal.lines.length).toBeGreaterThanOrEqual(2);
    expect(lineDebits).toBeCloseTo(lineCredits, 4);
    expect(numeric(journal.totalDebits)).toBeCloseTo(lineDebits, 4);
    expect(numeric(journal.totalCredits)).toBeCloseTo(lineCredits, 4);
  }
}

// Deleting an organization can't cascade through its data in one statement: tenant tables
// reference each other with RESTRICT foreign keys (Prisma's default for required relations),
// and PostgreSQL checks those while it is still cascading. So empty each tenant-scoped table
// first, retrying a table on the next pass while rows that reference it still exist.
async function deleteOrganizations(orgIds: string[]): Promise<void> {
  const tables = db as unknown as Record<
    string,
    { deleteMany(args: { where: { orgId: { in: string[] } } }): Promise<unknown> }
  >;
  let pending = Prisma.dmmf.datamodel.models
    .filter((model) => model.fields.some((field) => field.name === 'orgId'))
    .map((model) => model.name.charAt(0).toLowerCase() + model.name.slice(1));

  while (pending.length > 0) {
    const blocked: string[] = [];
    for (const table of pending) {
      try {
        await tables[table].deleteMany({ where: { orgId: { in: orgIds } } });
      } catch (error) {
        const restricted =
          error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';
        if (!restricted) throw error;
        blocked.push(table);
      }
    }
    if (blocked.length === pending.length) {
      throw new Error(`Integration cleanup is stuck on: ${blocked.join(', ')}`);
    }
    pending = blocked;
  }

  await db.organization.deleteMany({ where: { id: { in: orgIds } } });
}

/** Registers an organization with a unique name and returns its owner's session, caller and id. */
export async function registerOrganization(label: string) {
  const runId = randomUUID();
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const registration = await createCaller(requestContext()).auth.register({
    email: `owner-${slug}-${runId}@integration.example`,
    password: 'Integration-Test-Password-2026!',
    name: `${label} Owner`,
    orgName: `${label} Tenant ${runId}`,
  });
  const orgId = registration.user.orgId;
  createdOrganizationIds.add(orgId);
  return { runId, orgId, registration, caller: createCaller(requestContext(registration.user)) };
}

/** Call from afterAll in every database test file. */
export async function removeCreatedOrganizations(): Promise<void> {
  try {
    if (databaseAvailable && createdOrganizationIds.size > 0) {
      await deleteOrganizations([...createdOrganizationIds]);
    }
  } finally {
    await db.$disconnect();
  }
}
