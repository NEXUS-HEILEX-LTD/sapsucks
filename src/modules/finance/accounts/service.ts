import { Prisma, type AccountType } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { writeAudit } from '@/shared/db/erp';
import { idsFilter, pageArgs, pageResult } from '@/shared/listing';

interface CreateAccountInput {
  code: string;
  name: string;
  type: AccountType;
  parentId?: string;
  description?: string;
}

interface UpdateAccountInput {
  name?: string;
  description?: string | null;
  parentId?: string | null;
  isActive?: boolean;
}

interface ListOptions {
  type?: AccountType;
  isActive?: boolean;
  topLevelOnly?: boolean;
  search?: string;
  codePrefix?: string;
  ids?: string[];
  page?: number;
  pageSize?: number;
}

interface AccountNode {
  id: string;
  code: string;
  name: string;
  description: string | null;
  type: AccountType;
  parentId: string | null;
  isSystem: boolean;
  isActive: boolean;
  children: AccountNode[];
}

export class AccountService {
  async create(orgId: string, input: CreateAccountInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      if (input.parentId) {
        const parent = await tx.finAccount.findFirst({ where: { id: input.parentId, orgId } });
        if (!parent) throw new DomainError('Parent account not found', 'NOT_FOUND');
        if (parent.type !== input.type) throw new DomainError('Parent and child account types must match');
      }
      const account = await tx.finAccount.create({
        data: {
          orgId,
          code: input.code.trim(),
          name: input.name.trim(),
          type: input.type,
          parentId: input.parentId,
          description: input.description?.trim(),
        },
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinAccount',
        entityId: account.id,
        action: 'CREATE',
        newValues: { code: account.code, name: account.name, type: account.type },
      });
      return account;
    });
  }

  async getById(orgId: string, id: string) {
    const account = await db.finAccount.findFirst({
      where: { id, orgId },
      include: {
        parent: true,
        children: true,
        journalLines: {
          include: { journal: true },
          orderBy: { journal: { date: 'desc' } },
          take: 100,
        },
      },
    });
    if (!account) throw new DomainError('Account not found', 'NOT_FOUND');
    return account;
  }

  async getByCode(orgId: string, code: string) {
    const account = await db.finAccount.findUnique({
      where: { orgId_code: { orgId, code } },
      include: { parent: true, children: true },
    });
    if (!account) throw new DomainError('Account not found', 'NOT_FOUND');
    return account;
  }

  async list(orgId: string, options: ListOptions = {}) {
    const where: Prisma.FinAccountWhereInput = {
      orgId,
      ...idsFilter(options.ids),
      ...(options.codePrefix ? { code: { startsWith: options.codePrefix } } : {}),
      ...(options.type ? { type: options.type } : {}),
      ...(options.isActive === undefined ? {} : { isActive: options.isActive }),
      ...(options.topLevelOnly ? { parentId: null } : {}),
      ...(options.search
        ? {
            OR: [
              { code: { contains: options.search, mode: 'insensitive' } },
              { name: { contains: options.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const window = { page: options.page ?? 1, pageSize: options.pageSize ?? 20 };
    const [data, total] = await Promise.all([
      db.finAccount.findMany({
        where,
        orderBy: { code: 'asc' },
        include: { parent: true },
        ...pageArgs(window),
      }),
      db.finAccount.count({ where }),
    ]);
    return pageResult(data, total, window);
  }

  async getTree(orgId: string): Promise<AccountNode[]> {
    const accounts = await db.finAccount.findMany({ where: { orgId }, orderBy: { code: 'asc' } });
    const accountMap = new Map<string, AccountNode>();
    const roots: AccountNode[] = [];
    for (const account of accounts) accountMap.set(account.id, { ...account, children: [] });
    for (const account of accounts) {
      const node = accountMap.get(account.id)!;
      const parent = account.parentId ? accountMap.get(account.parentId) : undefined;
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    return roots;
  }

  async update(orgId: string, id: string, input: UpdateAccountInput, actorId?: string) {
    // Serializable: two concurrent parent changes (A under B, B under A) would each pass the
    // ancestor walk at READ COMMITTED and together form a cycle; now only one can commit.
    return db.$transaction(async (tx) => {
      const existing = await tx.finAccount.findFirst({ where: { id, orgId } });
      if (!existing) throw new DomainError('Account not found', 'NOT_FOUND');
      if (existing.isSystem && input.isActive === false) {
        throw new DomainError('System accounts cannot be deactivated', 'CONFLICT');
      }
      if (input.parentId === id) throw new DomainError('An account cannot be its own parent');
      if (input.parentId) {
        const parent = await tx.finAccount.findFirst({ where: { id: input.parentId, orgId } });
        if (!parent) throw new DomainError('Parent account not found', 'NOT_FOUND');
        if (parent.type !== existing.type) throw new DomainError('Parent and child account types must match');
        let cursor: string | null = parent.parentId;
        while (cursor) {
          if (cursor === id) throw new DomainError('Account hierarchy cannot contain a cycle');
          const ancestor: { parentId: string | null } | null = await tx.finAccount.findFirst({
            where: { id: cursor, orgId },
            select: { parentId: true },
          });
          cursor = ancestor?.parentId ?? null;
        }
      }
      const account = await tx.finAccount.update({ where: { id }, data: input });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'FinAccount',
        entityId: id,
        action: 'UPDATE',
      });
      return account;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }
}
