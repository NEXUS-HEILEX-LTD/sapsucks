import { db } from '@/shared/db/client';

interface Address {
  street: string;
  city: string;
  state: string;
  zip: string;
  country: string;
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

export class WarehouseService {
  async create(orgId: string, input: CreateWarehouseInput) {
    // Clear other defaults if this will be the new default
    if (input.isDefault) {
      await db.invWarehouse.updateMany({
        where: { orgId, isDefault: true },
        data: { isDefault: false },
      });
    }

    return db.invWarehouse.create({
      data: {
        orgId,
        name: input.name,
        code: input.code,
        address: input.address,
        isDefault: input.isDefault,
      },
    });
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

  async getDefault(orgId: string) {
    return db.invWarehouse.findFirst({
      where: { orgId, isDefault: true, isActive: true, deletedAt: null },
    });
  }

  async list(orgId: string, options?: { isActive?: boolean }) {
    const where: any = { orgId, deletedAt: null };
    if (options?.isActive !== undefined) {
      where.isActive = options.isActive;
    }

    return db.invWarehouse.findMany({
      where,
      orderBy: { name: 'asc' },
    });
  }

  async update(orgId: string, id: string, input: UpdateWarehouseInput) {
    // Clear other defaults if setting this as default
    if (input.isDefault) {
      await db.invWarehouse.updateMany({
        where: { orgId, isDefault: true, id: { not: id } },
        data: { isDefault: false },
      });
    }

    return db.invWarehouse.update({
      where: { id, orgId },
      data: input,
    });
  }

  async delete(orgId: string, id: string) {
    return db.invWarehouse.update({
      where: { id, orgId },
      data: { deletedAt: new Date() },
    });
  }

  async restore(orgId: string, id: string) {
    return db.invWarehouse.update({
      where: { id, orgId },
      data: { deletedAt: null },
    });
  }
}
