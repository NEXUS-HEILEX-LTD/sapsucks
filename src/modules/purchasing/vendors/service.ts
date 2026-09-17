import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';

interface Address extends Prisma.InputJsonObject {
  street?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}

interface CreateVendorInput {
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
}

export class VendorService {
  async create(orgId: string, input: CreateVendorInput) {
    return db.purVendor.create({
      data: {
        orgId,
        code: input.code.trim().toUpperCase(),
        name: input.name.trim(),
        email: input.email?.trim().toLowerCase(),
        phone: input.phone,
        address: input.address,
        taxId: input.taxId,
        paymentTerms: input.paymentTerms,
        notes: input.notes,
      },
    });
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
    const { page, pageSize, search, isActive } = options;
    const where = {
      orgId,
      deletedAt: null,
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
        orderBy: { name: 'asc' },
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

  async update(orgId: string, id: string, input: UpdateVendorInput) {
    return db.purVendor.update({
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
  }

  async delete(orgId: string, id: string) {
    return db.purVendor.update({
      where: { id, orgId, deletedAt: null },
      data: { deletedAt: new Date(), isActive: false },
    });
  }

  async restore(orgId: string, id: string) {
    return db.purVendor.update({
      where: { id, orgId },
      data: { deletedAt: null, isActive: true },
    });
  }
}
