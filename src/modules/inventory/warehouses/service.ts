import { Prisma, type InvWarehouse } from '@prisma/client';
import { db } from '@/shared/db/client';
import { writeAudit } from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';
import { idsFilter, pageArgs, pageResult, type PagedListOptions } from '@/shared/listing';
import {
  defaultWarehouseIdFor,
  organizationSettings,
  setOrganizationDefault,
} from '@/shared/db/organization-defaults';
import { assertWarehouseCanBeRetired } from '../retirement';

interface Address extends Prisma.InputJsonObject {
  street?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}

interface CreateWarehouseInput {
  name: string;
  code: string;
  address?: Address;
  isDefault?: boolean;
}

interface UpdateWarehouseInput {
  name?: string;
  address?: Address | null;
  isDefault?: boolean;
  isActive?: boolean;
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

function auditSnapshot(warehouse: InvWarehouse): Prisma.InputJsonObject {
  return {
    code: warehouse.code,
    name: warehouse.name,
    isDefault: warehouse.isDefault,
    isActive: warehouse.isActive,
  };
}

export class WarehouseService {
  async create(orgId: string, input: CreateWarehouseInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      // Clear other defaults if this will be the new default
      if (input.isDefault) {
        await tx.invWarehouse.updateMany({
          where: { orgId, isDefault: true },
          data: { isDefault: false },
        });
      }

      const warehouse = await tx.invWarehouse.create({
        data: {
          orgId,
          name: input.name,
          code: input.code,
          address: input.address,
          isDefault: input.isDefault,
        },
      });
      if (input.isDefault) await setOrganizationDefault(tx, orgId, 'defaultWarehouseId', warehouse.id);
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'InvWarehouse',
        entityId: warehouse.id,
        action: 'CREATE',
        newValues: auditSnapshot(warehouse),
      });
      return warehouse;
    }, transactionOptions);
  }

  async getById(orgId: string, id: string) {
    return db.invWarehouse.findUnique({
      where: { id, orgId, deletedAt: null },
    });
  }

  async getByCode(orgId: string, code: string) {
    return db.invWarehouse.findUnique({
      where: { orgId_code: { orgId, code }, deletedAt: null },
    });
  }

  /** The organization's default warehouse (Organization settings, else the flagged warehouse). */
  async getDefault(orgId: string) {
    const id = await defaultWarehouseIdFor(db, orgId, await organizationSettings(db, orgId));
    return id ? db.invWarehouse.findFirst({ where: { id, orgId } }) : null;
  }

  async list(orgId: string, options: PagedListOptions & { isActive?: boolean }) {
    const where: Prisma.InvWarehouseWhereInput = {
      orgId,
      deletedAt: null,
      ...idsFilter(options.ids),
      ...(options.isActive === undefined ? {} : { isActive: options.isActive }),
      ...(options.search
        ? {
            OR: [
              { name: { contains: options.search, mode: 'insensitive' } },
              { code: { contains: options.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      db.invWarehouse.findMany({
        where,
        orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
        ...pageArgs(options),
      }),
      db.invWarehouse.count({ where }),
    ]);
    return pageResult(data, total, options);
  }

  async update(orgId: string, id: string, input: UpdateWarehouseInput, actorId?: string) {
    return db.$transaction(async (tx) => {
      const existing = await tx.invWarehouse.findFirst({ where: { id, orgId, deletedAt: null } });
      if (!existing) throw new DomainError('Warehouse not found', 'NOT_FOUND');
      if (input.isActive === false && existing.isActive) {
        await assertWarehouseCanBeRetired(tx, orgId, id, 'deactivated');
      }

      // Clear other defaults if setting this as default
      if (input.isDefault) {
        await tx.invWarehouse.updateMany({
          where: { orgId, isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }

      const warehouse = await tx.invWarehouse.update({
        where: { id, orgId },
        data: {
          name: input.name,
          address: input.address === null ? Prisma.JsonNull : input.address,
          isDefault: input.isDefault,
          isActive: input.isActive,
        },
      });
      if (input.isDefault === true) {
        await setOrganizationDefault(tx, orgId, 'defaultWarehouseId', id);
      } else if (input.isDefault === false && existing.isDefault) {
        await setOrganizationDefault(tx, orgId, 'defaultWarehouseId', null);
      }
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'InvWarehouse',
        entityId: id,
        action: 'UPDATE',
        oldValues: auditSnapshot(existing),
        newValues: auditSnapshot(warehouse),
      });
      return warehouse;
    }, transactionOptions);
  }

  async delete(orgId: string, id: string, actorId?: string) {
    return db.$transaction(async (tx) => {
      const existing = await tx.invWarehouse.findFirst({ where: { id, orgId, deletedAt: null } });
      if (!existing) throw new DomainError('Warehouse not found', 'NOT_FOUND');
      await assertWarehouseCanBeRetired(tx, orgId, id, 'deleted');
      const warehouse = await tx.invWarehouse.update({
        where: { id, orgId },
        data: { deletedAt: new Date(), isDefault: false },
      });
      if (existing.isDefault) await setOrganizationDefault(tx, orgId, 'defaultWarehouseId', null);
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'InvWarehouse',
        entityId: id,
        action: 'DELETE',
        oldValues: auditSnapshot(existing),
      });
      return warehouse;
    }, transactionOptions);
  }

  async restore(orgId: string, id: string, actorId?: string) {
    return db.$transaction(async (tx) => {
      const existing = await tx.invWarehouse.findFirst({ where: { id, orgId } });
      if (!existing) throw new DomainError('Warehouse not found', 'NOT_FOUND');
      const warehouse = await tx.invWarehouse.update({
        where: { id, orgId },
        data: { deletedAt: null },
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'InvWarehouse',
        entityId: id,
        action: 'RESTORE',
        newValues: auditSnapshot(warehouse),
      });
      return warehouse;
    });
  }
}
