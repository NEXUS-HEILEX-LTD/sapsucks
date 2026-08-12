import { db } from '@/shared/db/client';

type JournalEntryStatus = 'DRAFT' | 'POSTED' | 'VOIDED';

interface JournalLineInput {
  accountId: string;
  debit: number;
  credit: number;
  description?: string;
}

interface CreateEntryInput {
  date: Date;
  description: string;
  reference?: string;
  lines: JournalLineInput[];
}

interface ListOptions {
  page: number;
  pageSize: number;
  status?: JournalEntryStatus;
  fromDate?: Date;
  toDate?: Date;
}

function generateEntryNumber(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  return `JE-${timestamp}`;
}

export class JournalEntryService {
  async create(orgId: string, input: CreateEntryInput) {
    const { date, description, reference, lines } = input;

    // Validate at least two lines
    if (lines.length < 2) {
      throw new Error('At least two lines required');
    }

    // Validate debits = credits
    const totalDebits = lines.reduce((sum, line) => sum + line.debit, 0);
    const totalCredits = lines.reduce((sum, line) => sum + line.credit, 0);

    if (Math.abs(totalDebits - totalCredits) > 0.01) {
      throw new Error('Entry must be balanced: debits must equal credits');
    }

    return db.$transaction(async (tx) => {
      const entry = await tx.finJournalEntry.create({
        data: {
          orgId,
          entryNumber: generateEntryNumber(),
          date,
          description,
          reference,
          status: 'DRAFT',
          totalDebits,
          totalCredits,
        },
      });

      await tx.finJournalLine.createMany({
        data: lines.map((line, index) => ({
          entryId: entry.id,
          lineNumber: index + 1,
          accountId: line.accountId,
          debit: line.debit,
          credit: line.credit,
          description: line.description,
        })),
      });

      return { ...entry, lines };
    });
  }

  async getById(orgId: string, id: string) {
    return db.finJournalEntry.findUnique({
      where: { id, orgId },
      include: { lines: { include: { account: true } } },
    });
  }

  async getByNumber(orgId: string, entryNumber: string) {
    return db.finJournalEntry.findUnique({
      where: { orgId_entryNumber: { orgId, entryNumber } },
      include: { lines: { include: { account: true } } },
    });
  }

  async list(orgId: string, options: ListOptions) {
    const { page, pageSize, status, fromDate, toDate } = options;
    const skip = (page - 1) * pageSize;

    const where: any = { orgId };
    if (status) where.status = status;
    if (fromDate || toDate) {
      where.date = {};
      if (fromDate) where.date.gte = fromDate;
      if (toDate) where.date.lte = toDate;
    }

    const [data, total] = await Promise.all([
      db.finJournalEntry.findMany({
        where,
        include: { lines: { include: { account: true } } },
        orderBy: { date: 'desc' },
        skip,
        take: pageSize,
      }),
      db.finJournalEntry.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async post(orgId: string, id: string) {
    return db.finJournalEntry.update({
      where: { id, orgId },
      data: {
        status: 'POSTED',
        postedAt: new Date(),
      },
    });
  }

  async void(orgId: string, id: string, reason: string) {
    return db.finJournalEntry.update({
      where: { id, orgId },
      data: {
        status: 'VOIDED',
        voidedAt: new Date(),
        voidReason: reason,
      },
    });
  }
}
