import { Prisma } from '@prisma/client';

/**
 * For transactions that save thousands of records, such as an import: they take longer than the 5
 * seconds that Prisma allows by default.
 */
export const bulkTransaction = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  maxWait: 10_000,
  timeout: 120_000,
} as const;

/** Raw queries report a serialization failure under PostgreSQL's own code, not Prisma's P2034. */
export function isSerializationFailure(error: Prisma.PrismaClientKnownRequestError): boolean {
  return error.code === 'P2034' || (error.code === 'P2010' && error.meta?.code === '40001');
}

/**
 * Runs a transaction again if it lost a race with another one, for example because somebody clicked
 * twice. Nothing of it was saved then, and the next attempt sees what the other one did.
 */
export async function retryLostRaces<T>(transaction: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await transaction();
    } catch (error) {
      const lostRace = error instanceof Prisma.PrismaClientKnownRequestError &&
        (isSerializationFailure(error) || error.code === 'P2002');
      if (!lostRace || attempt === attempts) throw error;
    }
  }
}
