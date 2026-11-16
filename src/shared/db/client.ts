import { Prisma, PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

type TransactionCallback = (tx: unknown) => Promise<unknown>;
type LooseTransaction = (arg: unknown, options?: unknown) => Promise<unknown>;

/**
 * Prisma 5.22 resolves an interactive transaction even when PostgreSQL rejects its
 * COMMIT because a deferred constraint fails (for example the journal totals triggers
 * in the initial migration): the caller sees success while nothing was saved. Batch
 * transactions and single statements do report these errors. Ending every interactive
 * transaction with SET CONSTRAINTS ALL IMMEDIATE runs the deferred checks inside the
 * callback, so a violation rejects and rolls back like any other query error.
 */
function checkDeferredConstraintsBeforeCommit(client: PrismaClient): PrismaClient {
  const transaction = client.$transaction.bind(client) as unknown as LooseTransaction;
  const checked: LooseTransaction = (arg, options) => {
    if (typeof arg !== 'function') return transaction(arg, options);
    const callback = arg as TransactionCallback;
    return transaction(async (tx: Prisma.TransactionClient) => {
      const result = await callback(tx);
      await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
      return result;
    }, options);
  };
  client.$transaction = checked as PrismaClient['$transaction'];
  return client;
}

export const db =
  globalForPrisma.prisma ??
  checkDeferredConstraintsBeforeCommit(
    new PrismaClient({
      log:
        process.env.NODE_ENV === 'development'
          ? ['query', 'error', 'warn']
          : ['error'],
    })
  );

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db;

export type { PrismaClient };
