import { Prisma, type PurVendor } from '@prisma/client';
import { db } from '@/shared/db/client';
import { refreshAutomaticStatuses } from '@/shared/db/automatic-statuses';
import { writeAudit, writeAudits, type TransactionClient } from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';
import { assertVendorCanBeRetired } from './retirement';

interface Address extends Prisma.InputJsonObject {
  street?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}

export interface CreateVendorInput {
  name: string;
  code: string;
  email?: string;
  phone?: string;
  address?: Address;
  taxId?: string;
  paymentTerms?: string;
  notes?: string;
}

interface UpdateVendorInput {
  name?: string;
  email?: string | null;
  phone?: string | null;
  address?: Address | null;
  taxId?: string | null;
  paymentTerms?: string | null;
  notes?: string | null;
  isActive?: boolean;
}

interface ListOptions {
  page: number;
  pageSize: number;
  search?: string;
  isActive?: boolean;
  ids?: string[];
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

function auditSnapshot(vendor: PurVendor): Prisma.InputJsonObject {
  return {
    code: vendor.code,
    name: vendor.name,
    email: vendor.email,
    paymentTerms: vendor.paymentTerms,
    taxId: vendor.taxId,
    isActive: vendor.isActive,
  };
}

function newVendor(orgId: string, input: CreateVendorInput) {
  return {
    orgId,
    code: input.code.trim().toUpperCase(),
    name: input.name.trim(),
    email: input.email?.trim().toLowerCase(),
    phone: input.phone,
    address: input.address,
    taxId: input.taxId,
    paymentTerms: input.paymentTerms,
    notes: input.notes,
  };
}

export class VendorService {
  async create(orgId: string, input: CreateVendorInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      const vendor = await tx.purVendor.create({ data: newVendor(orgId, input) });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'PurVendor',
        entityId: vendor.id,
        action: 'CREATE',
        newValues: auditSnapshot(vendor),
      });
      return vendor;
    });
  }

  /** Creates the vendors of an import, in its transaction. */
  async createMany(tx: TransactionClient, orgId: string, inputs: CreateVendorInput[], actorId: string) {
    const vendors = await tx.purVendor.createManyAndReturn({ data: inputs.map((input) => newVendor(orgId, input)) });
    await writeAudits(tx, vendors.map((vendor) => ({
      orgId, userId: actorId, entityType: 'PurVendor', entityId: vendor.id, action: 'CREATE', newValues: auditSnapshot(vendor),
    })));
  }

  async getById(orgId: string, id: string) {
    return db.purVendor.findUnique({
      where: { id, orgId, deletedAt: null },
    });
  }

  async getByCode(orgId: string, code: string) {
    return db.purVendor.findUnique({
      where: {
        orgId_code: { orgId, code: code.trim().toUpperCase() },
        deletedAt: null,
      },
    });
  }

  async list(orgId: string, options: ListOptions) {
    const { page, pageSize, search, isActive, ids } = options;
    const where = {
      orgId,
      deletedAt: null,
      ...(ids && ids.length > 0 ? { id: { in: ids } } : {}),
      ...(isActive === undefined ? {} : { isActive }),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' as const } },
              { code: { contains: search, mode: 'insensitive' as const } },
              { email: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      db.purVendor.findMany({
        where,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.purVendor.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async update(orgId: string, id: string, input: UpdateVendorInput, actorId?: string) {
    // As for products and customers: documents are checked by their current status.
    if (input.isActive === false) await refreshAutomaticStatuses(orgId);
    return db.$transaction(async (tx) => {
      const existing = await tx.purVendor.findFirst({ where: { id, orgId, deletedAt: null } });
      if (!existing) throw new DomainError('Vendor not found', 'NOT_FOUND');
      if (input.isActive === false && existing.isActive) {
        await assertVendorCanBeRetired(tx, orgId, id, 'deactivating');
      }
      const vendor = await tx.purVendor.update({
        where: { id, orgId, deletedAt: null },
        data: {
          name: input.name?.trim(),
          email:
            input.email === undefined
              ? undefined
              : input.email?.trim().toLowerCase() ?? null,
          phone: input.phone,
          address:
            input.address === null ? Prisma.JsonNull : input.address,
          taxId: input.taxId,
          paymentTerms: input.paymentTerms,
          notes: input.notes,
          isActive: input.isActive,
        },
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'PurVendor',
        entityId: id,
        action: 'UPDATE',
        oldValues: auditSnapshot(existing),
        newValues: auditSnapshot(vendor),
      });
      return vendor;
    }, transactionOptions);
  }

  async delete(orgId: string, id: string, actorId?: string) {
    await refreshAutomaticStatuses(orgId);
    return db.$transaction(async (tx) => {
      const existing = await tx.purVendor.findFirst({ where: { id, orgId, deletedAt: null } });
      if (!existing) throw new DomainError('Vendor not found', 'NOT_FOUND');
      await assertVendorCanBeRetired(tx, orgId, id, 'deleting');
      const vendor = await tx.purVendor.update({
        where: { id, orgId, deletedAt: null },
        data: { deletedAt: new Date(), isActive: false },
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'PurVendor',
        entityId: id,
        action: 'DELETE',
        oldValues: auditSnapshot(existing),
      });
      return vendor;
    }, transactionOptions);
  }

  async restore(orgId: string, id: string, actorId?: string) {
    return db.$transaction(async (tx) => {
      const existing = await tx.purVendor.findFirst({ where: { id, orgId } });
      if (!existing) throw new DomainError('Vendor not found', 'NOT_FOUND');
      const vendor = await tx.purVendor.update({
        where: { id, orgId },
        data: { deletedAt: null, isActive: true },
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'PurVendor',
        entityId: id,
        action: 'RESTORE',
        newValues: auditSnapshot(vendor),
      });
      return vendor;
    });
  }
}
