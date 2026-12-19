import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import type { TransactionClient } from '@/shared/db/erp';

/**
 * Runs queries that only read, all against the same snapshot of the database: what others commit
 * meanwhile is in none of their results, so figures from different queries agree with each other.
 * Nobody waits for such a read, and it never fails because of their changes.
 */
export function readSnapshot<T>(read: (client: TransactionClient) => Promise<T>): Promise<T> {
  return db.$transaction(read, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    // The queries share one connection, so they run one after the other, and a large ledger can
    // take longer than the 2 seconds to start and 5 to finish that Prisma allows by default.
    maxWait: 10_000,
    timeout: 60_000,
  });
}
