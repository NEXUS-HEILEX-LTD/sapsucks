import { db } from '@/shared/db/client';

type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';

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
  isActive?: boolean;
}

interface ListOptions {
  type?: AccountType;
  isActive?: boolean;
  topLevelOnly?: boolean;
}

interface AccountWithChildren {
  id: string;
  code: string;
  name: string;
  type: string;
  parentId: string | null;
  children: AccountWithChildren[];
}

export class AccountService {
  async create(orgId: string, input: CreateAccountInput) {
    return db.finAccount.create({
      data: {
        orgId,
        code: input.code,
        name: input.name,
        type: input.type,
        parentId: input.parentId,
        description: input.description,
      },
    });
  }

  async getById(orgId: string, id: string) {
    return db.finAccount.findUnique({
      where: { id, orgId },
      include: { parent: true, children: true },
    });
  }

  async getByCode(orgId: string, code: string) {
    return db.finAccount.findUnique({
      where: { orgId_code: { orgId, code } },
      include: { parent: true, children: true },
    });
  }

  async list(orgId: string, options: ListOptions = {}) {
    const { type, isActive, topLevelOnly } = options;

    const where: any = { orgId };
    if (type) where.type = type;
    if (isActive !== undefined) where.isActive = isActive;
    if (topLevelOnly) where.parentId = null;

    return db.finAccount.findMany({
      where,
      orderBy: { code: 'asc' },
      include: { parent: true },
    });
  }

  async getTree(orgId: string): Promise<AccountWithChildren[]> {
    const accounts = await db.finAccount.findMany({
      where: { orgId },
      orderBy: { code: 'asc' },
    });

    // Build tree structure
    const accountMap = new Map<string, AccountWithChildren>();
    const roots: AccountWithChildren[] = [];

    // First pass: create all nodes
    for (const account of accounts) {
      accountMap.set(account.id, {
        id: account.id,
        code: account.code,
        name: account.name,
        type: account.type,
        parentId: account.parentId,
        children: [],
      });
    }

    // Second pass: build tree
    for (const account of accounts) {
      const node = accountMap.get(account.id)!;
      if (account.parentId) {
        const parent = accountMap.get(account.parentId);
        if (parent) {
          parent.children.push(node);
        }
      } else {
        roots.push(node);
      }
    }

    return roots;
  }

  async update(orgId: string, id: string, input: UpdateAccountInput) {
    return db.finAccount.update({
      where: { id, orgId },
      data: input,
    });
  }
}
