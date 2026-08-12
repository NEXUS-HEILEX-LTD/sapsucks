import { db } from '@/shared/db/client';

interface Address {
  street: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

interface CreateCustomerInput {
  name: string;
  email?: string;
  phone?: string;
  billingAddress?: Address;
  shippingAddress?: Address;
  taxId?: string;
  notes?: string;
}

interface UpdateCustomerInput {
  name?: string;
  email?: string;
  phone?: string;
  billingAddress?: Address;
  shippingAddress?: Address;
  taxId?: string;
  notes?: string;
  isActive?: boolean;
}

interface ListOptions {
  page: number;
  pageSize: number;
  search?: string;
  isActive?: boolean;
}

interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export class CustomerService {
  async create(orgId: string, input: CreateCustomerInput) {
    return db.salesCustomer.create({
      data: {
        orgId,
        name: input.name,
        email: input.email,
        phone: input.phone,
        billingAddress: input.billingAddress,
        shippingAddress: input.shippingAddress,
        taxId: input.taxId,
        notes: input.notes,
      },
    });
  }

  async getById(orgId: string, id: string) {
    return db.salesCustomer.findUnique({
      where: { id, orgId, deletedAt: null },
    });
  }

  async list(
    orgId: string,
    options: ListOptions
  ): Promise<PaginatedResult<any>> {
    const { page, pageSize, search, isActive } = options;
    const skip = (page - 1) * pageSize;

    const where: any = {
      orgId,
      deletedAt: null,
    };

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (isActive !== undefined) {
      where.isActive = isActive;
    }

    const [data, total] = await Promise.all([
      db.salesCustomer.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { name: 'asc' },
      }),
      db.salesCustomer.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async update(orgId: string, id: string, input: UpdateCustomerInput) {
    return db.salesCustomer.update({
      where: { id, orgId },
      data: input,
    });
  }

  async delete(orgId: string, id: string) {
    return db.salesCustomer.update({
      where: { id, orgId },
      data: { deletedAt: new Date() },
    });
  }

  async restore(orgId: string, id: string) {
    return db.salesCustomer.update({
      where: { id, orgId },
      data: { deletedAt: null },
    });
  }
}
