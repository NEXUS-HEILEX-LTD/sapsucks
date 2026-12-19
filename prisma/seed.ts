import { Prisma, PrismaClient, type AccountType } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { passwordStrengthError } from '../src/core/auth/password';

const prisma = new PrismaClient();

const accounts: Array<{ code: string; name: string; type: AccountType }> = [
  { code: '1000', name: 'Cash and Cash Equivalents', type: 'ASSET' },
  { code: '1100', name: 'Accounts Receivable', type: 'ASSET' },
  { code: '1200', name: 'Inventory', type: 'ASSET' },
  { code: '1300', name: 'Recoverable Purchase Tax', type: 'ASSET' },
  { code: '2000', name: 'Accounts Payable', type: 'LIABILITY' },
  { code: '2100', name: 'Sales Tax Payable', type: 'LIABILITY' },
  { code: '2200', name: 'Goods Received Not Invoiced', type: 'LIABILITY' },
  { code: '3000', name: 'Owner Equity', type: 'EQUITY' },
  { code: '3900', name: 'Opening Balances', type: 'EQUITY' },
  { code: '4000', name: 'Sales Revenue', type: 'REVENUE' },
  { code: '5000', name: 'Cost of Goods Sold', type: 'EXPENSE' },
  { code: '5100', name: 'Purchases and Operating Expense', type: 'EXPENSE' },
];

async function main() {
  const password = process.env.SEED_ADMIN_PASSWORD ?? (process.env.NODE_ENV === 'production' ? undefined : 'SAPSucks-Demo-2026!');
  const ownerEmail = (process.env.SEED_ADMIN_EMAIL ?? 'owner@example.com').trim().toLowerCase();
  if (!password) throw new Error('SEED_ADMIN_PASSWORD is required when seeding in production');
  // The same rules as registration and password changes, so the seeded owner can sign in and keep
  // the password.
  const weakness = passwordStrengthError(password);
  if (weakness) throw new Error(`SEED_ADMIN_PASSWORD is too weak: ${weakness}`);
  if (!ownerEmail) throw new Error('SEED_ADMIN_EMAIL cannot be empty');

  const organization = await prisma.organization.upsert({
    where: { slug: 'demo' },
    update: {},
    create: {
      name: 'SAPSucks Demo Company',
      slug: 'demo',
      settings: {
        currency: 'USD',
        locale: 'en-US',
        timezone: 'America/Los_Angeles',
        fiscalYearStartMonth: 1,
        taxRate: 0,
      },
    },
  });

  const existingOwner = await prisma.user.findUnique({ where: { email: ownerEmail } });
  if (existingOwner && existingOwner.orgId !== organization.id) {
    throw new Error(
      `SEED_ADMIN_EMAIL ${ownerEmail} is already owned by another organization; refusing to reassign it`
    );
  }
  // Seeding is intentionally create-only for the owner. Re-running a deployment
  // must never reset credentials, privileges, activation state, or tenant ownership.
  const owner = existingOwner ?? await prisma.user.create({
    data: {
      orgId: organization.id,
      email: ownerEmail,
      name: 'Demo Owner',
      passwordHash: await bcrypt.hash(password, 12),
      role: 'OWNER',
      mustChangePassword: false,
    },
  });

  for (const account of accounts) {
    await prisma.finAccount.upsert({
      where: { orgId_code: { orgId: organization.id, code: account.code } },
      update: { name: account.name, type: account.type, isSystem: true, isActive: true },
      create: { orgId: organization.id, ...account, isSystem: true },
    });
  }

  const warehouse = await prisma.invWarehouse.upsert({
    where: { orgId_code: { orgId: organization.id, code: 'MAIN' } },
    update: { isDefault: true, isActive: true },
    create: {
      orgId: organization.id,
      code: 'MAIN',
      name: 'Main Warehouse',
      isDefault: true,
      address: { street: '100 Market Street', city: 'San Francisco', state: 'CA', zip: '94105', country: 'US' },
    },
  });

  const products = [
    { sku: 'DEMO-001', name: 'Demo Widget', description: 'A stocked demonstration product', unit: 'EA', cost: 25, category: 'Demo' },
    { sku: 'DEMO-002', name: 'Demo Service', description: 'A non-stock demonstration service', unit: 'HR', cost: 50, category: 'Services' },
  ];
  for (const productInput of products) {
    const product = await prisma.invProduct.upsert({
      where: { orgId_sku: { orgId: organization.id, sku: productInput.sku } },
      update: { name: productInput.name, isActive: true, deletedAt: null },
      create: { orgId: organization.id, ...productInput },
    });
    if (productInput.sku === 'DEMO-001') {
      await prisma.$transaction(async (tx) => {
        const existingStock = await tx.invStock.findUnique({
          where: {
            orgId_productId_warehouseId: {
              orgId: organization.id,
              productId: product.id,
              warehouseId: warehouse.id,
            },
          },
        });
        if (existingStock) return;

        const openingQuantity = new Prisma.Decimal(100);
        const openingValue = openingQuantity.times(product.cost).toDecimalPlaces(2);
        const openingDate = new Date();
        openingDate.setUTCHours(0, 0, 0, 0);
        const openingAccounts = await tx.finAccount.findMany({
          where: {
            orgId: organization.id,
            code: { in: ['1200', '3000'] },
            isActive: true,
          },
        });
        const accountByCode = new Map(
          openingAccounts.map((account) => [account.code, account])
        );
        if (!accountByCode.has('1200') || !accountByCode.has('3000')) {
          throw new Error('Opening inventory accounts are not configured');
        }

        await tx.invStock.create({
          data: {
            orgId: organization.id,
            productId: product.id,
            warehouseId: warehouse.id,
            quantity: openingQuantity,
            available: openingQuantity,
          },
        });
        await tx.invMovement.create({
          data: {
            id: 'demo-opening-inventory-movement',
            orgId: organization.id,
            productId: product.id,
            warehouseId: warehouse.id,
            type: 'IN',
            quantity: openingQuantity,
            quantityBefore: 0,
            quantityAfter: openingQuantity,
            referenceType: 'OPENING_INVENTORY',
            referenceId: product.id,
            reason: 'Demo opening inventory',
          },
        });
        await tx.finJournal.create({
          data: {
            id: 'demo-opening-inventory-journal',
            orgId: organization.id,
            journalNumber: 'OPEN-000001',
            date: openingDate,
            status: 'POSTED',
            description: 'Demo opening inventory',
            referenceType: 'OPENING_INVENTORY',
            referenceId: product.id,
            totalDebits: openingValue,
            totalCredits: openingValue,
            createdBy: owner.id,
            postedAt: openingDate,
            lines: {
              create: [
                {
                  lineNumber: 1,
                  accountId: accountByCode.get('1200')!.id,
                  debit: openingValue,
                  credit: 0,
                  description: 'Opening inventory',
                },
                {
                  lineNumber: 2,
                  accountId: accountByCode.get('3000')!.id,
                  debit: 0,
                  credit: openingValue,
                  description: 'Opening equity',
                },
              ],
            },
          },
        });
        await tx.auditLog.create({
          data: {
            id: 'demo-opening-inventory-audit',
            orgId: organization.id,
            userId: owner.id,
            entityType: 'InvStock',
            entityId: product.id,
            action: 'OPENING_BALANCE',
            newValues: {
              warehouseId: warehouse.id,
              quantity: openingQuantity.toNumber(),
              value: openingValue.toNumber(),
            },
          },
        });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    }
  }

  const demoCustomer = await prisma.salesCustomer.findFirst({
    where: { orgId: organization.id, name: 'Acme Customer' },
  });
  if (demoCustomer) {
    await prisma.salesCustomer.update({
      where: { id: demoCustomer.id, orgId: organization.id },
      data: { isActive: true, deletedAt: null },
    });
  } else {
    await prisma.salesCustomer.create({
      data: {
      orgId: organization.id,
      name: 'Acme Customer',
      email: 'purchasing@acme.example',
      billingAddress: { street: '1 Customer Way', city: 'Oakland', state: 'CA', zip: '94607', country: 'US' },
    },
    });
  }

  await prisma.purVendor.upsert({
    where: { orgId_code: { orgId: organization.id, code: 'VEND-001' } },
    update: { isActive: true, deletedAt: null },
    create: {
      orgId: organization.id,
      code: 'VEND-001',
      name: 'Demo Supply Co.',
      email: 'sales@supply.example',
      paymentTerms: 'Net 30',
    },
  });

  const existingPriceList = await prisma.salesPriceList.findFirst({
    where: { orgId: organization.id, name: 'Standard USD' },
  });
  const priceList = existingPriceList
    ? await prisma.salesPriceList.update({
        where: { id: existingPriceList.id, orgId: organization.id },
        data: { isDefault: true, isActive: true },
      })
    : await prisma.salesPriceList.create({
        data: {
          orgId: organization.id,
          name: 'Standard USD',
          currency: 'USD',
          isDefault: true,
        },
      });
  const demoProduct = await prisma.invProduct.findUniqueOrThrow({
    where: { orgId_sku: { orgId: organization.id, sku: 'DEMO-001' } },
  });
  await prisma.salesPrice.upsert({
    where: { priceListId_productId_minQuantity: { priceListId: priceList.id, productId: demoProduct.id, minQuantity: 1 } },
    update: { unitPrice: 49.95 },
    create: { priceListId: priceList.id, productId: demoProduct.id, minQuantity: 1, unitPrice: 49.95 },
  });

  const current = await prisma.organization.findUniqueOrThrow({ where: { id: organization.id } });
  const settings = typeof current.settings === 'object' && current.settings && !Array.isArray(current.settings)
    ? current.settings as Record<string, unknown>
    : {};
  await prisma.organization.update({
    where: { id: organization.id },
    data: { settings: { ...settings, defaultWarehouseId: warehouse.id, defaultPriceListId: priceList.id } },
  });

  console.log(`Seeded demo organization. Sign in with ${ownerEmail} and SEED_ADMIN_PASSWORD.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
