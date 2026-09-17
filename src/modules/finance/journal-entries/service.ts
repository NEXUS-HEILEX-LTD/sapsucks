import type { JournalStatus, Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { writeAudit } from '@/shared/db/erp';
import { postJournal, reverseJournal, type PostingLine } from '@/modules/finance/posting';

interface CreateEntryInput {
  date: Date;
  description: string;
  referenceType?: string;
  referenceId?: string;
  lines: PostingLine[];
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

const DOMAIN_MANAGED_REFERENCE_TYPES = new Set([
  'FIN_PAYMENT',
  'INVENTORY_ADJUSTMENT',
  'OPENING_INVENTORY',
  'PURCHASE_BILL',
  'PURCHASE_RECEIPT',
  'SALES_INVOICE',
  'SALES_ORDER_SHIPMENT',
  'STOCK_ADJUSTMENT',
]);

export class JournalEntryService {
  async create(orgId: string, createdBy: string, input: CreateEntryInput) {
    const referenceType = input.referenceType?.trim().toUpperCase();
    if (referenceType && DOMAIN_MANAGED_REFERENCE_TYPES.has(referenceType)) {
      throw new DomainError(
        'That reference type is reserved for an originating business workflow',
        'CONFLICT'
      );
    }
    return db.$transaction((tx) =>
      postJournal(tx, {
        orgId,
        createdBy,
        date: input.date,
        description: input.description,
        referenceType,
        referenceId: input.referenceId,
        status: 'DRAFT',
        lines: input.lines,
      })
    );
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
        include: { creator: { select: { id: true, name: true } }, _count: { select: { lines: true } } },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      db.finJournal.count({ where }),
    ]);
    return {
      data,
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
      const updated = await tx.finJournal.update({
        where: { id },
        data: { status: 'POSTED', postedAt: new Date() },
        include,
      });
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
      if (
        (journal.referenceType && DOMAIN_MANAGED_REFERENCE_TYPES.has(journal.referenceType)) ||
        (journal.reversalOf?.referenceType && DOMAIN_MANAGED_REFERENCE_TYPES.has(journal.reversalOf.referenceType))
      ) {
        throw new DomainError(
          'This journal must be reversed through its originating workflow',
          'CONFLICT'
        );
      }
      return reverseJournal(tx, orgId, id, actorId, reason);
    });
  }
}
