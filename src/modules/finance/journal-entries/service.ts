import { Prisma, type JournalStatus } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { assertAccounts, type TransactionClient, writeAudit } from '@/shared/db/erp';
import {
  assertBooksOpen,
  journalTotals,
  normalizePostingLines,
  postJournal,
  reverseJournal,
  SYSTEM_REFERENCE_TYPES,
  type PostingLine,
} from '@/modules/finance/posting';

interface CreateEntryInput {
  date: Date;
  description: string;
  referenceType?: string;
  referenceId?: string;
  lines: PostingLine[];
}

interface UpdateEntryInput {
  date?: Date;
  description?: string;
  referenceType?: string | null;
  referenceId?: string | null;
  /** Replaces every line of the draft when provided. */
  lines?: PostingLine[];
}

interface ListOptions {
  page: number;
  pageSize: number;
  status?: JournalStatus;
  accountId?: string;
  fromDate?: Date;
  toDate?: Date;
  search?: string;
}

const include = {
  lines: { include: { account: true }, orderBy: { lineNumber: 'asc' as const } },
  creator: { select: { id: true, name: true, email: true } },
  reversalOf: true,
  reversals: true,
};


/**
 * Control accounts whose balance must equal a sub-ledger: receivables (1100) equal open invoices
 * less unapplied receipts, inventory (1200) the stock valuation, payables (2000) open bills less
 * unapplied vendor payments. Only their business workflows may post to them.
 */
export const CONTROL_ACCOUNTS: Record<string, string> = {
  '1100': 'invoices, credit notes, write-offs and customer payments',
  '1200': 'receipts, shipments, returns and stock adjustments',
  '2000': 'vendor bills and vendor payments',
};

async function assertNoControlAccounts(tx: TransactionClient, orgId: string, accountIds: string[]) {
  const controlled = await tx.finAccount.findMany({
    where: { orgId, id: { in: [...new Set(accountIds)] }, code: { in: Object.keys(CONTROL_ACCOUNTS) } },
    select: { code: true, name: true },
    orderBy: { code: 'asc' },
  });
  if (controlled.length > 0) {
    const account = controlled[0];
    throw new DomainError(
      `${account.code} ${account.name} is a control account; post to it through ${CONTROL_ACCOUNTS[account.code]}, not a manual journal`,
      'CONFLICT'
    );
  }
}

function normalizedReferenceType(referenceType?: string | null): string | undefined {
  const normalized = referenceType?.trim().toUpperCase();
  if (normalized && SYSTEM_REFERENCE_TYPES.has(normalized)) {
    throw new DomainError(
      'That reference type is reserved for an originating business workflow',
      'CONFLICT'
    );
  }
  return normalized || undefined;
}

function isDuplicateReference(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Journals of business documents, and the reversals of such journals, are reversed through the
 * document. A manual journal is reversed here, and so is its reversal.
 */
function reversedThroughDocument(journal: { referenceType: string | null; reversalOf: { referenceType: string | null } | null }) {
  const ofDocument = (type?: string | null) =>
    Boolean(type) && type !== 'JOURNAL_REVERSAL' && SYSTEM_REFERENCE_TYPES.has(type!);
  return ofDocument(journal.referenceType) || ofDocument(journal.reversalOf?.referenceType);
}

const duplicateReferenceError = () =>
  new DomainError('Another journal already uses this reference type and reference ID', 'CONFLICT');

export class JournalEntryService {
  async create(orgId: string, createdBy: string, input: CreateEntryInput) {
    const referenceType = normalizedReferenceType(input.referenceType);
    try {
      return await db.$transaction(async (tx) => {
        await assertNoControlAccounts(tx, orgId, input.lines.map((line) => line.accountId));
        return postJournal(tx, {
          orgId,
          createdBy,
          date: input.date,
          description: input.description,
          referenceType,
          referenceId: input.referenceId,
          status: 'DRAFT',
          lines: input.lines,
        });
      });
    } catch (error) {
      if (isDuplicateReference(error)) throw duplicateReferenceError();
      throw error;
    }
  }

  /** Edits a draft journal; posted and reversed journals are immutable. */
  async update(orgId: string, id: string, actorId: string, input: UpdateEntryInput) {
    const lines = input.lines ? normalizePostingLines(input.lines) : undefined;
    const totals = lines ? journalTotals(lines) : undefined;
    try {
      return await db.$transaction(async (tx) => {
        const entry = await tx.finJournal.findFirst({ where: { id, orgId } });
        if (!entry) throw new DomainError('Journal not found', 'NOT_FOUND');
        if (entry.status !== 'DRAFT') {
          throw new DomainError('Only draft journals can be edited', 'CONFLICT');
        }
        const referenceType = input.referenceType === undefined
          ? entry.referenceType
          : normalizedReferenceType(input.referenceType) ?? null;
        const referenceId = input.referenceId === undefined
          ? entry.referenceId
          : input.referenceId?.trim() || null;
        if (Boolean(referenceType) !== Boolean(referenceId)) {
          throw new DomainError('Reference type and reference ID must be provided together');
        }
        if (lines) {
          await assertAccounts(tx, orgId, lines.map((line) => line.accountId));
          await assertNoControlAccounts(tx, orgId, lines.map((line) => line.accountId));
        }
        // Write the header only while the journal is still a draft: it may have been posted since
        // it was read. The write also locks the row, so it cannot be posted while lines change.
        const claimed = await tx.finJournal.updateMany({
          where: { id, orgId, status: 'DRAFT' },
          data: {
            date: input.date,
            description: input.description,
            referenceType,
            referenceId,
            ...(totals ? { totalDebits: totals.totalDebits, totalCredits: totals.totalCredits } : {}),
          },
        });
        if (claimed.count !== 1) throw new DomainError('Only draft journals can be edited', 'CONFLICT');
        if (lines) {
          await tx.finJournalLine.deleteMany({ where: { journalId: id } });
          await tx.finJournalLine.createMany({
            data: lines.map((line, index) => ({
              journalId: id,
              lineNumber: index + 1,
              accountId: line.accountId,
              debit: line.debit,
              credit: line.credit,
              description: line.description,
            })),
          });
        }
        const updated = await tx.finJournal.findUniqueOrThrow({ where: { id }, include });
        await writeAudit(tx, {
          orgId,
          userId: actorId,
          entityType: 'FinJournal',
          entityId: id,
          action: 'UPDATE',
          oldValues: { totalDebits: entry.totalDebits.toNumber(), date: entry.date.toISOString() },
          newValues: { totalDebits: updated.totalDebits.toNumber(), date: updated.date.toISOString() },
        });
        return updated;
      });
    } catch (error) {
      if (isDuplicateReference(error)) throw duplicateReferenceError();
      throw error;
    }
  }

  async delete(orgId: string, id: string, actorId: string) {
    return db.$transaction(async (tx) => {
      const entry = await tx.finJournal.findFirst({ where: { id, orgId } });
      if (!entry) throw new DomainError('Journal not found', 'NOT_FOUND');
      if (entry.status !== 'DRAFT') {
        throw new DomainError('Only draft journals can be deleted; reverse a posted journal instead', 'CONFLICT');
      }
      // Delete only while it is still a draft: it may have been posted since it was read.
      const deleted = await tx.finJournal.deleteMany({ where: { id, orgId, status: 'DRAFT' } });
      if (deleted.count !== 1) {
        throw new DomainError('Only draft journals can be deleted; reverse a posted journal instead', 'CONFLICT');
      }
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinJournal',
        entityId: id,
        action: 'DELETE',
        oldValues: {
          journalNumber: entry.journalNumber,
          totalDebits: entry.totalDebits.toNumber(),
        },
      });
    });
  }

  async getById(orgId: string, id: string) {
    const entry = await db.finJournal.findFirst({ where: { id, orgId }, include });
    if (!entry) throw new DomainError('Journal not found', 'NOT_FOUND');
    return entry;
  }

  async getByNumber(orgId: string, journalNumber: string) {
    const entry = await db.finJournal.findUnique({
      where: { orgId_journalNumber: { orgId, journalNumber } },
      include,
    });
    if (!entry) throw new DomainError('Journal not found', 'NOT_FOUND');
    return entry;
  }

  async list(orgId: string, options: ListOptions) {
    const where: Prisma.FinJournalWhereInput = {
      orgId,
      ...(options.status ? { status: options.status } : {}),
      ...(options.accountId ? { lines: { some: { accountId: options.accountId } } } : {}),
      ...(options.fromDate || options.toDate
        ? { date: { ...(options.fromDate ? { gte: options.fromDate } : {}), ...(options.toDate ? { lte: options.toDate } : {}) } }
        : {}),
      ...(options.search
        ? {
            OR: [
              { journalNumber: { contains: options.search, mode: 'insensitive' } },
              { description: { contains: options.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [data, total] = await Promise.all([
      db.finJournal.findMany({
        where,
        include: {
          creator: { select: { id: true, name: true } },
          reversalOf: { select: { journalNumber: true, referenceType: true } },
          _count: { select: { lines: true } },
        },
        // Journals posted together share both; the number keeps pages from repeating or skipping one.
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { journalNumber: 'desc' }],
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      db.finJournal.count({ where }),
    ]);
    return {
      data: data.map((journal) => ({
        ...journal,
        reversible: journal.status === 'POSTED' && !reversedThroughDocument(journal),
      })),
      total,
      page: options.page,
      pageSize: options.pageSize,
      totalPages: Math.ceil(total / options.pageSize),
    };
  }

  async post(orgId: string, id: string, actorId: string) {
    return db.$transaction(async (tx) => {
      const entry = await tx.finJournal.findFirst({ where: { id, orgId }, include: { lines: true } });
      if (!entry) throw new DomainError('Journal not found', 'NOT_FOUND');
      if (entry.status !== 'DRAFT') throw new DomainError('Only draft journals can be posted', 'CONFLICT');
      // Drafts saved before the reserved reference types were complete are checked again.
      if (entry.referenceType && SYSTEM_REFERENCE_TYPES.has(entry.referenceType.trim().toUpperCase())) {
        throw new DomainError(
          'That reference type is reserved for an originating business workflow; edit the draft before posting',
          'CONFLICT'
        );
      }
      // Accounts can be deactivated after a draft is saved, and drafts saved before the
      // control-account rule are checked again when they are posted.
      const inactive = await tx.finAccount.findFirst({
        where: { orgId, id: { in: entry.lines.map((line) => line.accountId) }, isActive: false },
        select: { code: true, name: true },
      });
      if (inactive) {
        throw new DomainError(
          `Account ${inactive.code} ${inactive.name} is inactive; reactivate it or edit the draft before posting`,
          'CONFLICT'
        );
      }
      await assertNoControlAccounts(tx, orgId, entry.lines.map((line) => line.accountId));
      await assertBooksOpen(tx, orgId, entry.date, 'Change the date of the draft');
      // Post only the draft that was checked: since it was read, it may have been posted or given
      // other lines or a date that is locked.
      const claimed = await tx.finJournal.updateMany({
        where: { id, orgId, status: 'DRAFT', updatedAt: entry.updatedAt },
        data: { status: 'POSTED', postedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new DomainError('This draft changed while it was being posted; check it and try again', 'CONFLICT');
      }
      const updated = await tx.finJournal.findUniqueOrThrow({ where: { id }, include });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinJournal',
        entityId: id,
        action: 'POST',
      });
      return updated;
    });
  }

  async reverse(orgId: string, id: string, reason: string, actorId: string) {
    return db.$transaction(async (tx) => {
      const journal = await tx.finJournal.findFirst({
        where: { id, orgId },
        select: {
          referenceType: true,
          reversalOf: { select: { referenceType: true } },
        },
      });
      if (!journal) throw new DomainError('Journal not found', 'NOT_FOUND');
      if (reversedThroughDocument(journal)) {
        throw new DomainError(
          'This journal must be reversed through its originating workflow',
          'CONFLICT'
        );
      }
      return reverseJournal(tx, orgId, id, actorId, reason);
    });
  }
}
