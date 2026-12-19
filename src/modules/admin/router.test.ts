import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn(),
    organization: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
    },
    invWarehouse: { findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    salesQuote: { findFirst: vi.fn() },
    salesOrder: { findFirst: vi.fn() },
    salesPriceList: { findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    salesInvoice: { findFirst: vi.fn() },
    purOrder: { findFirst: vi.fn() },
    purBill: { findFirst: vi.fn() },
    finJournal: { findFirst: vi.fn() },
    user: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
    refreshToken: { updateMany: vi.fn() },
    auditLog: { create: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  },
}));

vi.mock('@/core/auth/password', () => ({
  generateTemporaryPassword: vi.fn(() => 'GeneratedPassword456!'),
  hashPassword: vi.fn(async () => 'temporary-password-hash'),
  passwordStrengthError: vi.fn(() => null),
  verifyPassword: vi.fn(async () => false),
}));

import { db } from '@/shared/db/client';
import { createCallerFactory, type Context } from '@/server/trpc/trpc';
import { adminRouter } from './router';

const orgId = 'org-1';
const currentOrganization = {
  id: orgId,
  name: 'Current Organization',
  slug: 'current-org',
  settings: {
    currency: 'USD',
    locale: 'en-US',
    documentPrefixes: { quote: 'QT', order: 'SO' },
  },
};

function ownerContext(): Context {
  return {
    user: {
      id: 'owner-1',
      email: 'owner@example.com',
      name: 'Owner',
      orgId,
      role: 'OWNER',
      permissions: ['*'],
      mustChangePassword: false,
    },
  };
}

function adminContext(): Context {
  return {
    user: {
      id: 'admin-1',
      email: 'admin@example.com',
      name: 'Admin',
      orgId,
      role: 'ADMIN',
      permissions: ['users.*'],
      mustChangePassword: false,
    },
  };
}

describe('admin organization settings', () => {
  const createCaller = createCallerFactory(adminRouter);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.$transaction).mockImplementation(async (callback: any) =>
      callback(db)
    );
    vi.mocked(db.organization.findUniqueOrThrow).mockResolvedValue(
      currentOrganization as any
    );
    vi.mocked(db.organization.findUnique).mockResolvedValue(null);
    vi.mocked(db.organization.update).mockResolvedValue({
      ...currentOrganization,
      slug: 'updated-organization',
    } as any);
    vi.mocked(db.salesQuote.findFirst).mockResolvedValue(null);
    vi.mocked(db.salesOrder.findFirst).mockResolvedValue(null);
    vi.mocked(db.salesPriceList.findFirst).mockResolvedValue(null);
    vi.mocked(db.salesInvoice.findFirst).mockResolvedValue(null);
    vi.mocked(db.purOrder.findFirst).mockResolvedValue(null);
    vi.mocked(db.purBill.findFirst).mockResolvedValue(null);
    vi.mocked(db.finJournal.findFirst).mockResolvedValue(null);
    vi.mocked(db.auditLog.create).mockResolvedValue({} as any);
  });

  it.each([
    { slug: 'Not-Lowercase' },
    { slug: 'has spaces' },
    { settings: { documentPrefixes: { quote: 'lower' } } },
    { settings: { documentPrefixes: { invoice: 'TOO-LONG-123' } } },
    { settings: { documentPrefixes: { journal: 'JE' } } },
    { settings: { unsupportedSetting: true } },
    { settings: { timezone: 'Mars/Olympus_Mons' } },
    { settings: { locale: 'not a locale' } },
    { settings: { email: 'not an email' } },
    { settings: { taxId: 'T'.repeat(101) } },
    { settings: { phone: '5'.repeat(51) } },
    { settings: { paymentInstructions: 'P'.repeat(2_001) } },
    { settings: { address: { street: 'S'.repeat(201) } } },
    { settings: { address: { planet: 'Mars' } } },
    { settings: { address: '1 Main Street' } },
  ])('rejects invalid or unknown settings input %#', async (input) => {
    await expect(
      createCaller(ownerContext()).organization.update(input as never)
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('normalizes currency, accepts a unique kebab slug, and merges document prefixes', async () => {
    const result = await createCaller(ownerContext()).organization.update({
      name: ' Updated Organization ',
      slug: 'updated-organization',
      settings: {
        currency: 'eur',
        documentPrefixes: {
          quote: 'Q-1',
          invoice: 'INV2',
          purchaseOrder: 'PO',
        },
      },
    });

    expect(db.organization.update).toHaveBeenCalledWith({
      where: { id: orgId },
      data: {
        name: 'Updated Organization',
        slug: 'updated-organization',
        settings: expect.objectContaining({
          currency: 'EUR',
          documentPrefixes: {
            quote: 'Q-1',
            order: 'SO',
            invoice: 'INV2',
            purchaseOrder: 'PO',
          },
        }),
      },
      select: expect.any(Object),
    });
    expect(result.slug).toBe('updated-organization');
  });

  it('makes the configured default warehouse and price list the flagged defaults', async () => {
    vi.mocked(db.invWarehouse.findFirst).mockResolvedValue({ id: 'warehouse-2' } as any);
    vi.mocked(db.salesPriceList.findFirst).mockResolvedValue({ id: 'list-2' } as any);

    await createCaller(ownerContext()).organization.update({
      settings: { defaultWarehouseId: 'warehouse-2', defaultPriceListId: 'list-2', taxRate: 7.5 },
    });

    expect(db.invWarehouse.updateMany).toHaveBeenCalledWith({
      where: { orgId, isDefault: true, id: { not: 'warehouse-2' } },
      data: { isDefault: false },
    });
    expect(db.invWarehouse.updateMany).toHaveBeenCalledWith({
      where: { orgId, id: 'warehouse-2', isDefault: false },
      data: { isDefault: true },
    });
    expect(db.salesPriceList.updateMany).toHaveBeenCalledWith({
      where: { orgId, id: 'list-2', isDefault: false },
      data: { isDefault: true },
    });
    expect(db.organization.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        settings: expect.objectContaining({ defaultWarehouseId: 'warehouse-2', taxRate: 7.5 }),
      }),
    }));
  });

  it('clears the default flags when a configured default is cleared', async () => {
    vi.mocked(db.organization.findUniqueOrThrow).mockResolvedValueOnce({
      slug: 'org', settings: { defaultWarehouseId: 'warehouse-1' },
    } as any);

    await createCaller(ownerContext()).organization.update({ settings: { defaultWarehouseId: null } });

    expect(db.invWarehouse.updateMany).toHaveBeenCalledWith({
      where: { orgId, isDefault: true },
      data: { isDefault: false },
    });
    expect(db.invWarehouse.update).not.toHaveBeenCalled();
    expect(db.salesPriceList.updateMany).not.toHaveBeenCalled();
  });

  it('neither validates nor touches a default that is resent unchanged', async () => {
    vi.mocked(db.organization.findUniqueOrThrow).mockResolvedValueOnce({
      slug: 'org', settings: { defaultWarehouseId: 'warehouse-1', defaultPriceListId: 'list-1' },
    } as any);
    vi.mocked(db.salesPriceList.findFirst).mockResolvedValue(null);

    await createCaller(ownerContext()).organization.update({
      settings: { defaultWarehouseId: 'warehouse-1', defaultPriceListId: 'list-1', taxRate: 5 },
    });

    // The configured list may be inactive; resending it must not fail or clear it.
    expect(db.salesPriceList.findFirst).not.toHaveBeenCalled();
    expect(db.invWarehouse.updateMany).not.toHaveBeenCalled();
    expect(db.salesPriceList.updateMany).not.toHaveBeenCalled();
    expect(db.organization.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        settings: expect.objectContaining({ defaultWarehouseId: 'warehouse-1', defaultPriceListId: 'list-1', taxRate: 5 }),
      }),
    }));
  });

  it('rejects a slug already owned by another organization', async () => {
    vi.mocked(db.organization.findUnique).mockResolvedValue({
      id: 'org-2',
    } as any);

    await expect(
      createCaller(ownerContext()).organization.update({ slug: 'taken-org' })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.organization.update).not.toHaveBeenCalled();
  });

  it.each([
    'quote',
    'order',
    'invoice',
    'priceList',
    'purchaseOrder',
    'bill',
    'journal',
  ] as const)(
    'forbids changing base currency after a currency-bearing %s exists',
    async (recordType) => {
      if (recordType === 'quote') {
        vi.mocked(db.salesQuote.findFirst).mockResolvedValue({ id: 'quote-1' } as any);
      }
      if (recordType === 'order') {
        vi.mocked(db.salesOrder.findFirst).mockResolvedValue({ id: 'order-1' } as any);
      }
      if (recordType === 'invoice') {
        vi.mocked(db.salesInvoice.findFirst).mockResolvedValue({ id: 'inv-1' } as any);
      }
      if (recordType === 'priceList') {
        vi.mocked(db.salesPriceList.findFirst).mockResolvedValue({ id: 'list-1' } as any);
      }
      if (recordType === 'purchaseOrder') {
        vi.mocked(db.purOrder.findFirst).mockResolvedValue({ id: 'po-1' } as any);
      }
      if (recordType === 'bill') {
        vi.mocked(db.purBill.findFirst).mockResolvedValue({ id: 'bill-1' } as any);
      }
      if (recordType === 'journal') {
        vi.mocked(db.finJournal.findFirst).mockResolvedValue({ id: 'journal-1' } as any);
      }

      await expect(
        createCaller(ownerContext()).organization.update({
          settings: { currency: 'EUR' },
        })
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(db.organization.update).not.toHaveBeenCalled();
    }
  );

  it('allows re-saving the normalized current currency after activity', async () => {
    vi.mocked(db.salesInvoice.findFirst).mockResolvedValue({ id: 'inv-1' } as any);

    await expect(
      createCaller(ownerContext()).organization.update({
        settings: { currency: 'usd' },
      })
    ).resolves.toBeTruthy();
    expect(db.salesInvoice.findFirst).not.toHaveBeenCalled();
  });

  it('audits every changed field with its old and new value, and only those', async () => {
    vi.mocked(db.organization.findUniqueOrThrow).mockResolvedValueOnce({
      name: 'Current Organization',
      slug: 'current-org',
      settings: {
        currency: 'USD',
        locale: 'en-US',
        timezone: 'UTC',
        fiscalYearStartMonth: 1,
        taxRate: 5,
        defaultWarehouseId: 'warehouse-1',
        documentPrefixes: { quote: 'QT', order: 'SO' },
      },
    } as any);
    vi.mocked(db.invWarehouse.findFirst).mockResolvedValue({ id: 'warehouse-2' } as any);

    await createCaller(ownerContext()).organization.update({
      name: 'Renamed Organization',
      slug: 'current-org',
      settings: {
        currency: 'USD',
        locale: 'de-DE',
        timezone: 'Europe/Berlin',
        fiscalYearStartMonth: 4,
        taxRate: 7.5,
        defaultWarehouseId: 'warehouse-2',
        defaultPriceListId: null,
        documentPrefixes: { invoice: 'INV2' },
      },
    });

    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId,
        userId: 'owner-1',
        entityType: 'Organization',
        entityId: orgId,
        action: 'UPDATE',
        oldValues: {
          name: 'Current Organization',
          locale: 'en-US',
          timezone: 'UTC',
          fiscalYearStartMonth: 1,
          taxRate: 5,
          defaultWarehouseId: 'warehouse-1',
          documentPrefixes: { quote: 'QT', order: 'SO' },
        },
        newValues: {
          name: 'Renamed Organization',
          locale: 'de-DE',
          timezone: 'Europe/Berlin',
          fiscalYearStartMonth: 4,
          taxRate: 7.5,
          defaultWarehouseId: 'warehouse-2',
          documentPrefixes: { quote: 'QT', order: 'SO', invoice: 'INV2' },
        },
      }),
    });
  });

  it('stores trimmed company details, keeping line breaks and leaving out empty parts', async () => {
    await createCaller(ownerContext()).organization.update({
      settings: {
        address: { street: ' 1 Main Street ', city: 'Springfield', state: '', zip: '  ', country: 'US' },
        taxId: ' US-123 ',
        email: ' Billing@example.com ',
        phone: '',
        paymentInstructions: ' Example Bank\nAccount 42\n',
      },
    });

    expect(db.organization.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        settings: {
          ...currentOrganization.settings,
          address: { street: '1 Main Street', city: 'Springfield', country: 'US' },
          taxId: 'US-123',
          email: 'Billing@example.com',
          phone: null,
          paymentInstructions: 'Example Bank\nAccount 42',
        },
      }),
    }));
  });

  it.each(['', '  ', null])('clears company details sent as %j', async (empty) => {
    await createCaller(ownerContext()).organization.update({
      settings: { address: null, taxId: empty, email: empty, phone: empty, paymentInstructions: empty },
    });

    expect(db.organization.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        settings: {
          ...currentOrganization.settings,
          address: null, taxId: null, email: null, phone: null, paymentInstructions: null,
        },
      }),
    }));
  });

  it('audits changed company details, and an address only when a part of it changed', async () => {
    const settings = {
      ...currentOrganization.settings,
      // PostgreSQL returns stored object keys shortest first, not in the order they were sent.
      address: { zip: '62701', city: 'Springfield', street: '1 Main Street' },
      taxId: 'US-123',
      paymentInstructions: 'Account 42',
    };
    const address = { street: '1 Main Street', city: 'Springfield', zip: '62701' };
    const audited = async (changes: Record<string, unknown>) => {
      vi.mocked(db.organization.findUniqueOrThrow).mockResolvedValueOnce({ ...currentOrganization, settings } as any);
      await createCaller(ownerContext()).organization.update({ settings: changes });
      const { oldValues, newValues } = vi.mocked(db.auditLog.create).mock.lastCall![0].data;
      return { oldValues, newValues };
    };

    expect(await audited({ address, taxId: 'US-123', paymentInstructions: 'Account 43' })).toEqual({
      oldValues: { paymentInstructions: 'Account 42' },
      newValues: { paymentInstructions: 'Account 43' },
    });
    expect(await audited({ address: { ...address, zip: '62702' }, taxId: null })).toEqual({
      oldValues: { address: settings.address, taxId: 'US-123' },
      newValues: { address: { ...address, zip: '62702' }, taxId: null },
    });
    // An address without any part left is cleared.
    expect(await audited({ address: { street: ' ', city: '' } })).toEqual({
      oldValues: { address: settings.address },
      newValues: { address: null },
    });
  });

  it('audits a cleared default as a change to null', async () => {
    vi.mocked(db.organization.findUniqueOrThrow).mockResolvedValueOnce({
      name: 'Org', slug: 'org', settings: { defaultWarehouseId: 'warehouse-1' },
    } as any);

    await createCaller(ownerContext()).organization.update({ settings: { defaultWarehouseId: null } });

    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        oldValues: { defaultWarehouseId: 'warehouse-1' },
        newValues: { defaultWarehouseId: null },
      }),
    });
  });

  it('maps a concurrent unique-slug conflict to CONFLICT', async () => {
    vi.mocked(db.$transaction).mockRejectedValue({ code: 'P2002' });

    await expect(
      createCaller(ownerContext()).organization.update({
        slug: 'racing-slug',
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('admin organization recovery-field confidentiality', () => {
  const createCaller = createCallerFactory(adminRouter);
  const organizationRowWithRecoveryState = {
    ...currentOrganization,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-02-01T00:00:00Z'),
    ownerRecoveryCodeHash: 'recovery-digest-that-must-not-leak',
    ownerRecoveryCodeVersion: 3,
    ownerRecoveryCodeRotatedAt: new Date('2026-02-01T00:00:00Z'),
  };

  function viewerContext(): Context {
    return {
      user: {
        id: 'viewer-1',
        email: 'viewer@example.com',
        name: 'Viewer',
        orgId,
        role: 'VIEWER',
        permissions: ['*.read'],
        mustChangePassword: false,
      },
    };
  }

  function recoveryKeys(value: unknown): string[] {
    return Object.keys(value as Record<string, unknown>).filter((key) =>
      /recovery/i.test(key)
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.$transaction).mockImplementation(async (callback: any) =>
      callback(db)
    );
    // Simulate a client that ignores `select`: the router itself must still drop the fields.
    vi.mocked(db.organization.findUniqueOrThrow).mockResolvedValue(
      organizationRowWithRecoveryState as any
    );
    vi.mocked(db.organization.findUnique).mockResolvedValue(null);
    vi.mocked(db.organization.update).mockResolvedValue(
      organizationRowWithRecoveryState as any
    );
    vi.mocked(db.auditLog.create).mockResolvedValue({} as any);
  });

  it('never returns owner recovery fields to a viewer reading settings', async () => {
    const result = await createCaller(viewerContext()).organization.get();

    expect(recoveryKeys(result)).toEqual([]);
    expect(result).toEqual({
      id: orgId,
      name: currentOrganization.name,
      slug: currentOrganization.slug,
      settings: currentOrganization.settings,
      createdAt: organizationRowWithRecoveryState.createdAt,
      updatedAt: organizationRowWithRecoveryState.updatedAt,
    });
    const query = vi.mocked(db.organization.findUniqueOrThrow).mock.calls[0][0] as any;
    expect(recoveryKeys(query.select)).toEqual([]);
  });

  it('keeps the update procedure closed to viewers', async () => {
    await expect(
      createCaller(viewerContext()).organization.update({ name: 'Renamed' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.organization.update).not.toHaveBeenCalled();
  });

  it('returns only explicit settings fields after an owner update', async () => {
    const result = await createCaller(ownerContext()).organization.update({
      name: 'Renamed Organization',
    });

    expect(recoveryKeys(result)).toEqual([]);
    expect(Object.keys(result).sort()).toEqual(
      ['createdAt', 'id', 'name', 'settings', 'slug', 'updatedAt']
    );
    const update = vi.mocked(db.organization.update).mock.calls[0][0] as any;
    expect(recoveryKeys(update.select)).toEqual([]);
  });
});

describe('company details for printed documents', () => {
  const createCaller = createCallerFactory(adminRouter);

  function roleContext(role: string, permissions: string[] = []): Context {
    return {
      user: { id: 'user-1', email: 'user@example.com', name: 'User', orgId, role, permissions, mustChangePassword: false },
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.organization.findUniqueOrThrow).mockResolvedValue({
      ...currentOrganization,
      ownerRecoveryCodeHash: 'recovery-digest-that-must-not-leak',
      settings: {
        ...currentOrganization.settings,
        address: { city: 'Springfield', street: '1 Main Street' },
        taxId: 'US-123',
        phone: null,
        paymentInstructions: 'Example Bank\nAccount 42',
      },
    } as any);
  });

  // Each of these roles can read quotes, invoices or purchase orders; only some can read settings.
  it.each(['OWNER', 'ADMIN', 'SALES_MANAGER', 'SALES_REP', 'WAREHOUSE', 'ACCOUNTANT', 'VIEWER'])(
    'gives a %s the printed details of their own organization, and no other setting',
    async (role) => {
      await expect(createCaller(roleContext(role)).organization.companyDetails()).resolves.toEqual({
        name: currentOrganization.name,
        address: { city: 'Springfield', street: '1 Main Street' },
        taxId: 'US-123',
        email: null,
        phone: null,
        paymentInstructions: 'Example Bank\nAccount 42',
      });
      expect(db.organization.findUniqueOrThrow).toHaveBeenCalledWith({
        where: { id: orgId },
        select: { name: true, settings: true },
      });
    }
  );

  it('refuses people who can open none of the printed documents', async () => {
    await expect(
      createCaller(roleContext('CUSTOM', ['inventory.read', 'sales.customers.read'])).organization.companyDetails()
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.organization.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it('returns only the name of an organization that has not entered any details', async () => {
    vi.mocked(db.organization.findUniqueOrThrow).mockResolvedValue({ name: 'New Organization', settings: {} } as any);

    await expect(createCaller(roleContext('OWNER')).organization.companyDetails()).resolves.toEqual({
      name: 'New Organization', address: null, taxId: null, email: null, phone: null, paymentInstructions: null,
    });
  });
});

describe('admin user routes', () => {
  const createCaller = createCallerFactory(adminRouter);
  const adminState = {
    id: 'admin-1',
    orgId,
    role: 'ADMIN',
    permissions: [],
    isActive: true,
    deletedAt: null,
    mustChangePassword: false,
  };
  const ownerState = {
    id: 'owner-1',
    role: 'OWNER',
    permissions: [],
    isActive: true,
    mustChangePassword: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.$transaction).mockImplementation(async (callback: any) =>
      callback(db)
    );
  });

  it('blocks the original admin-to-owner creation path through the router', async () => {
    vi.mocked(db.user.findFirst).mockResolvedValue(adminState as any);

    await expect(
      createCaller(adminContext()).users.create({
        email: 'new-owner@example.com',
        name: 'New Owner',
        password: 'TemporaryPassword123!',
        role: 'OWNER',
        permissions: [],
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it('blocks a non-owner from deactivating an owner through the alias route', async () => {
    vi.mocked(db.user.findFirst)
      .mockResolvedValueOnce(adminState as any)
      .mockResolvedValueOnce(ownerState as any);

    await expect(
      createCaller(adminContext()).users.deactivate({ id: ownerState.id })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('returns a generated temporary password once for an owner-authorized reset', async () => {
    const viewerState = {
      id: 'viewer-1',
      email: 'viewer@example.com',
      role: 'VIEWER',
      passwordHash: 'old-password-hash',
    };
    vi.mocked(db.user.findFirst)
      .mockResolvedValueOnce({
        ...ownerState,
        orgId,
        deletedAt: null,
      } as any)
      .mockResolvedValueOnce(viewerState as any);
    vi.mocked(db.user.update).mockResolvedValue({
      ...viewerState,
      name: 'Viewer',
      permissions: [],
      isActive: true,
      mustChangePassword: true,
    } as any);
    vi.mocked(db.refreshToken.updateMany).mockResolvedValue({ count: 2 });
    vi.mocked(db.auditLog.create).mockResolvedValue({} as any);

    await expect(
      createCaller(ownerContext()).users.resetPassword({ id: viewerState.id })
    ).resolves.toEqual({
      userId: viewerState.id,
      mustChangePassword: true,
      temporaryPassword: 'GeneratedPassword456!',
    });
  });

  it('pages the user list in a stable order and keeps its filters', async () => {
    vi.mocked(db.user.findMany).mockResolvedValue([{ id: 'user-21', name: 'Zoe' }] as any);
    vi.mocked(db.user.count).mockResolvedValue(21);

    const result = await createCaller(ownerContext()).users.list({
      page: 2,
      pageSize: 20,
      search: ' example ',
      isActive: true,
    });

    const where = {
      orgId,
      isActive: true,
      OR: [
        { name: { contains: 'example', mode: 'insensitive' } },
        { email: { contains: 'example', mode: 'insensitive' } },
      ],
    };
    expect(db.user.findMany).toHaveBeenCalledWith({
      where,
      select: {
        id: true, email: true, name: true, role: true, permissions: true, isActive: true,
        mustChangePassword: true, lastLoginAt: true, createdAt: true,
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      skip: 20,
      take: 20,
    });
    expect(db.user.count).toHaveBeenCalledWith({ where });
    expect(result).toEqual({ data: [{ id: 'user-21', name: 'Zoe' }], total: 21, page: 2, pageSize: 20, totalPages: 2 });
  });

  it('lists the first page of users when called without input, and resolves picked ids', async () => {
    vi.mocked(db.user.findMany).mockResolvedValue([]);
    vi.mocked(db.user.count).mockResolvedValue(0);

    await createCaller(ownerContext()).users.list();
    await createCaller(ownerContext()).users.list({ ids: ['user-2'] });

    expect(db.user.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { orgId }, skip: 0, take: 20 }));
    expect(db.user.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { orgId, id: { in: ['user-2'] } } }));
  });

  it('blocks a non-owner from the password-reset alias', async () => {
    vi.mocked(db.user.findFirst)
      .mockResolvedValueOnce(adminState as any)
      .mockResolvedValueOnce({
        id: 'viewer-1',
        email: 'viewer@example.com',
        role: 'VIEWER',
        passwordHash: 'old-password-hash',
      } as any);

    await expect(
      createCaller(adminContext()).users.resetPassword({ id: 'viewer-1' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.user.update).not.toHaveBeenCalled();
  });
});

describe('admin audit log', () => {
  const createCaller = createCallerFactory(adminRouter);

  beforeEach(() => vi.clearAllMocks());

  it('pages audit events newest first, with a tiebreaker for events written at the same instant', async () => {
    vi.mocked(db.auditLog.findMany).mockResolvedValue([]);
    vi.mocked(db.auditLog.count).mockResolvedValue(0);

    await createCaller(ownerContext()).audit.list({ page: 2, pageSize: 50 });

    expect(db.auditLog.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
      skip: 50,
      take: 50,
    }));
  });
});
