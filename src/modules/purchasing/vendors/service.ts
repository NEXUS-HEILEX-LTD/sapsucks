import { db } from '@/shared/db/client';

interface Address {
  street: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

interface CreateVendorInput {
  name: string;
  code: string;
  email?: string;
  phone?: string;
  address?: Address;
  taxId?: string;
  paymentTerms?: number;
}

interface UpdateVendorInput {
  name?: string;
  email?: string;
  phone?: string;
  address?: Address | null;
  taxId?: string;
  paymentTerms?: number;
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
    return db.purchVendor.create({
      data: {
        orgId,
        name: input.name,
        code: input.code,
        email: input.email,
        phone: input.phone,
        address: input.address,
        taxId: input.taxId,
        paymentTerms: input.paymentTerms,
      },
    });
  }

  async getById(orgId: string, id: string) {
    return db.purchVendor.findUnique({
      where: { id, orgId, deletedAt: null },
    });
  }

  async getByCode(orgId: string, code: string) {
    return db.purchVendor.findUnique({
      where: { orgId_code: { orgId, code }, deletedAt: null },
    });
  }

  async list(orgId: string, options: ListOptions) {
    const { page, pageSize, search, isActive } = options;
    const skip = (page - 1) * pageSize;

    const where: any = { orgId, deletedAt: null };

    if (isActive !== undefined) {
      where.isActive = isActive;
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { code: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      db.purchVendor.findMany({
        where,
        orderBy: { name: 'asc' },
        skip,
        take: pageSize,
      }),
      db.purchVendor.count({ where }),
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
    return db.purchVendor.update({
      where: { id, orgId },
      data: input,
    });
  }

  async delete(orgId: string, id: string) {
    return db.purchVendor.update({
      where: { id, orgId },
      data: { deletedAt: new Date() },
    });
  }

  async restore(orgId: string, id: string) {
    return db.purchVendor.update({
      where: { id, orgId },
      data: { deletedAt: null },
    });
  }
}
