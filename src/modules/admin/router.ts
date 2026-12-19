import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { anyPermissionProcedure, createTRPCRouter, permissionProcedure, protectedProcedure } from '@/server/trpc/trpc';
import { enforceRateLimit } from '@/server/trpc/rate-limit';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { writeAudit } from '@/shared/db/erp';
import { clearRefreshCookie } from '@/core/auth/cookies';
import { passwordStrengthError } from '@/core/auth/password';
import { closeOrganization } from './organization-closing';
import { closedOrganizationRetentionDays } from './organization-deletion';
import { AdminUserService, isSupportedPermission } from './user-service';
import { isValidTimeZone } from '@/shared/business-date';
import { configuredDefault, syncDefaultFlags, type DefaultKey } from '@/shared/db/organization-defaults';
import { idsFilter, pageArgs, pagedListInput, pageResult } from '@/shared/listing';

function isSupportedLocale(locale: string): boolean {
  try {
    return Intl.NumberFormat.supportedLocalesOf([locale]).length === 1;
  } catch {
    return false;
  }
}

const roleSchema = z.enum(['OWNER', 'ADMIN', 'SALES_MANAGER', 'SALES_REP', 'WAREHOUSE', 'ACCOUNTANT', 'VIEWER']);
const documentPrefixSchema = z
  .string()
  .trim()
  .regex(
    /^[A-Z0-9][A-Z0-9-]{0,9}$/,
    'Document prefixes must contain 1-10 uppercase letters, numbers, or hyphens'
  );
const permissionSchema = z
  .string()
  .trim()
  .refine(isSupportedPermission, 'Invalid permission format');
const strongPasswordSchema = z.string().superRefine((password, ctx) => {
  const message = passwordStrengthError(password);
  if (message) ctx.addIssue({ code: 'custom', message });
});
// Company details are optional. Empty ones are stored as null.
const companyText = (maxLength: number) =>
  z.string().trim().max(maxLength).transform((value) => value || null).nullable().optional();
const companyAddressSchema = z
  .object({
    street: z.string().trim().max(200),
    city: z.string().trim().max(100),
    state: z.string().trim().max(100),
    zip: z.string().trim().max(30),
    country: z.string().trim().max(100),
  })
  .partial()
  .strict()
  .transform((address) => {
    const filled = Object.entries(address).filter(([, part]) => part);
    return filled.length > 0 ? Object.fromEntries(filled) : null;
  });
const settingsSchema = z.object({
  currency: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/, 'Currency must be a three-letter ISO code')
    .transform((currency) => currency.toUpperCase())
    .optional(),
  locale: z.string().trim().min(2).refine(isSupportedLocale, 'Unsupported locale').optional(),
  timezone: z.string().trim().min(1).refine(isValidTimeZone, 'Unknown time zone').optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
  taxRate: z.number().min(0).max(100).optional(),
  defaultWarehouseId: z.string().nullable().optional(),
  defaultPriceListId: z.string().nullable().optional(),
  documentPrefixes: z
    .object({
      quote: documentPrefixSchema.optional(),
      order: documentPrefixSchema.optional(),
      invoice: documentPrefixSchema.optional(),
      purchaseOrder: documentPrefixSchema.optional(),
    })
    .strict()
    .optional(),
  // Printed on quotes, invoices and purchase orders.
  address: companyAddressSchema.nullable().optional(),
  taxId: companyText(100),
  email: companyText(254)
    .refine((email) => !email || z.email().safeParse(email).success, 'Enter a valid company email address'),
  phone: companyText(50),
  paymentInstructions: companyText(2_000),
}).strict();
const slugSchema = z
  .string()
  .trim()
  .min(1)
  .max(63)
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    'Slug must use lowercase kebab-case'
  );

const adminUserService = new AdminUserService();

// The organization row also stores the owner recovery-code digest and its rotation
// metadata. Settings readers (every role with *.read) must only ever receive these
// explicitly listed fields.
const organizationSettingsSelect = {
  id: true,
  name: true,
  slug: true,
  settings: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.OrganizationSelect;

type OrganizationSettingsView = Prisma.OrganizationGetPayload<{
  select: typeof organizationSettingsSelect;
}>;

function organizationSettingsView(row: OrganizationSettingsView): OrganizationSettingsView {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    settings: row.settings,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function settingsRecord(settings: Prisma.JsonValue): Record<string, unknown> {
  return typeof settings === 'object' && settings && !Array.isArray(settings)
    ? (settings as Record<string, unknown>)
    : {};
}

/** The optional details settingsSchema accepts about the company. */
interface CompanyDetails {
  address: { street?: string; city?: string; state?: string; zip?: string; country?: string } | null;
  taxId: string | null;
  email: string | null;
  phone: string | null;
  paymentInstructions: string | null;
}

/** What printed documents show about the organization. */
function companyDetailsView(organization: { name: string; settings: Prisma.JsonValue }): CompanyDetails & { name: string } {
  const settings = settingsRecord(organization.settings) as Partial<CompanyDetails>;
  return {
    name: organization.name,
    address: settings.address ?? null,
    taxId: settings.taxId ?? null,
    email: settings.email ?? null,
    phone: settings.phone ?? null,
    paymentInstructions: settings.paymentInstructions ?? null,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2002'
  );
}

const organizationRouter = createTRPCRouter({
  get: permissionProcedure('settings.read').query(async ({ ctx }) => organizationSettingsView(
    await db.organization.findUniqueOrThrow({
      where: { id: ctx.user.orgId },
      select: organizationSettingsSelect,
    })
  )),
  // Everyone who can open a printable document needs these, and most roles cannot read settings.
  companyDetails: anyPermissionProcedure([
    'settings.read',
    'sales.quotes.read',
    'sales.invoices.read',
    'purchasing.purchase-orders.read',
  ]).query(async ({ ctx }) => companyDetailsView(
    await db.organization.findUniqueOrThrow({
      where: { id: ctx.user.orgId },
      select: { name: true, settings: true },
    })
  )),
  update: permissionProcedure('settings.update')
    .input(z.object({
      name: z.string().trim().min(1).optional(),
      slug: slugSchema.optional(),
      settings: settingsSchema.optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      try {
        return await db.$transaction(async (tx) => {
          const existing = await tx.organization.findUniqueOrThrow({
            where: { id: ctx.user.orgId },
            select: { name: true, slug: true, settings: true },
          });
          if (input.slug && input.slug !== existing.slug) {
            const conflict = await tx.organization.findUnique({
              where: { slug: input.slug },
              select: { id: true },
            });
            if (conflict) {
              throw new DomainError('Organization slug is already in use', 'CONFLICT');
            }
          }
          // Organization settings are the single source of truth for the default warehouse and
          // price list. Only a default that changes is validated and written: resending the
          // configured value (even one that is currently inactive) leaves it alone.
          const changedDefaults = (['defaultWarehouseId', 'defaultPriceListId'] as const).filter((key) => {
            const requested = input.settings?.[key];
            return requested !== undefined && (requested || null) !== configuredDefault(existing.settings, key);
          });
          const changes = (key: DefaultKey) => changedDefaults.includes(key);
          if (changes('defaultWarehouseId') && input.settings?.defaultWarehouseId) {
            const warehouse = await tx.invWarehouse.findFirst({
              where: {
                id: input.settings.defaultWarehouseId,
                orgId: ctx.user.orgId,
                isActive: true,
                deletedAt: null,
              },
            });
            if (!warehouse) throw new DomainError('Default warehouse not found', 'NOT_FOUND');
          }
          if (changes('defaultPriceListId') && input.settings?.defaultPriceListId) {
            const list = await tx.salesPriceList.findFirst({
              where: {
                id: input.settings.defaultPriceListId,
                orgId: ctx.user.orgId,
                isActive: true,
              },
            });
            if (!list) throw new DomainError('Default price list not found', 'NOT_FOUND');
          }

          const currentSettings = settingsRecord(existing.settings);
          const currentCurrency =
            typeof currentSettings.currency === 'string' &&
            /^[A-Za-z]{3}$/.test(currentSettings.currency.trim())
              ? currentSettings.currency.trim().toUpperCase()
              : 'USD';
          const requestedCurrency = input.settings?.currency;
          if (requestedCurrency && requestedCurrency !== currentCurrency) {
            const currencyBearingRecords = await Promise.all([
              tx.salesQuote.findFirst({
                where: { orgId: ctx.user.orgId },
                select: { id: true },
              }),
              tx.salesOrder.findFirst({
                where: { orgId: ctx.user.orgId },
                select: { id: true },
              }),
              tx.salesInvoice.findFirst({
                where: { orgId: ctx.user.orgId },
                select: { id: true },
              }),
              tx.salesPriceList.findFirst({
                where: { orgId: ctx.user.orgId },
                select: { id: true },
              }),
              tx.purOrder.findFirst({
                where: { orgId: ctx.user.orgId },
                select: { id: true },
              }),
              tx.purBill.findFirst({
                where: { orgId: ctx.user.orgId },
                select: { id: true },
              }),
              tx.finJournal.findFirst({
                where: { orgId: ctx.user.orgId },
                select: { id: true },
              }),
            ]);
            if (currencyBearingRecords.some(Boolean)) {
              throw new DomainError(
                'Base currency cannot change after pricing or transaction activity exists',
                'CONFLICT'
              );
            }
          }

          const currentPrefixes = settingsRecord(
            currentSettings.documentPrefixes as Prisma.JsonValue
          );
          const nextSettings = input.settings
            ? {
                ...currentSettings,
                ...input.settings,
                // An unchanged default keeps its configured value.
                defaultWarehouseId: changes('defaultWarehouseId')
                  ? input.settings.defaultWarehouseId || null
                  : currentSettings.defaultWarehouseId,
                defaultPriceListId: changes('defaultPriceListId')
                  ? input.settings.defaultPriceListId || null
                  : currentSettings.defaultPriceListId,
                ...(input.settings.documentPrefixes
                  ? {
                      documentPrefixes: {
                        ...currentPrefixes,
                        ...input.settings.documentPrefixes,
                      },
                    }
                  : {}),
              }
            : undefined;
          // The isDefault flags follow a changed default.
          for (const key of changedDefaults) {
            await syncDefaultFlags(tx, ctx.user.orgId, key, input.settings?.[key] || null);
          }
          const updated = await tx.organization.update({
            where: { id: ctx.user.orgId },
            data: {
              name: input.name,
              slug: input.slug,
              settings: nextSettings as Prisma.InputJsonValue | undefined,
            },
            select: organizationSettingsSelect,
          });
          // Every field that changed (name, slug, each setting), with its old and new value.
          const before: Record<string, unknown> = { name: existing.name, slug: existing.slug, ...currentSettings };
          const after: Record<string, unknown> = {
            name: input.name ?? existing.name,
            slug: input.slug ?? existing.slug,
            ...(nextSettings ?? currentSettings),
          };
          // PostgreSQL returns the keys of stored objects (the address) in its own order, so objects
          // are compared by content.
          const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
            .filter((key) => !isDeepStrictEqual(before[key] ?? null, after[key] ?? null));
          const values = (source: Record<string, unknown>) =>
            Object.fromEntries(changed.map((key) => [key, source[key] ?? null])) as Prisma.InputJsonObject;
          await writeAudit(tx, {
            orgId: ctx.user.orgId,
            userId: ctx.user.id,
            entityType: 'Organization',
            entityId: ctx.user.orgId,
            action: 'UPDATE',
            oldValues: values(before),
            newValues: values(after),
          });
          return organizationSettingsView(updated);
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new DomainError('Organization slug is already in use', 'CONFLICT');
        }
        throw error;
      }
    }),
  /** How long a closed organization is kept before whoever runs the site may delete it. */
  retention: permissionProcedure('settings.read').query(() => ({ days: closedOrganizationRetentionDays() })),
  close: protectedProcedure
    .input(z.object({
      currentPassword: z.string().min(1, 'Current password is required').max(128),
      organizationName: z.string().max(200),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      enforceRateLimit(ctx, 'close-organization', { limit: 10, windowMs: 15 * 60_000 }, ctx.user.id);
      await closeOrganization(ctx.user, input, ctx);
      ctx.responseHeaders?.append('set-cookie', clearRefreshCookie());
      return { success: true };
    }),
});

const usersRouter = createTRPCRouter({
  list: permissionProcedure('users.read')
    .input(z.object({ ...pagedListInput, isActive: z.boolean().optional() }).default({ page: 1, pageSize: 20 }))
    .query(async ({ ctx, input }) => {
      const where: Prisma.UserWhereInput = {
        orgId: ctx.user.orgId,
        ...idsFilter(input.ids),
        ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
        ...(input.search ? { OR: [
          { name: { contains: input.search, mode: 'insensitive' } },
          { email: { contains: input.search, mode: 'insensitive' } },
        ] } : {}),
      };
      const [data, total] = await Promise.all([
        db.user.findMany({
          where,
          select: { id: true, email: true, name: true, role: true, permissions: true, isActive: true, mustChangePassword: true, lastLoginAt: true, createdAt: true },
          // The id breaks ties between users of the same name, so pages never repeat or skip one.
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          ...pageArgs(input),
        }),
        db.user.count({ where }),
      ]);
      return pageResult(data, total, input);
    }),
  create: permissionProcedure('users.create')
    .input(z.object({
      email: z.string().trim().email().max(254),
      name: z.string().trim().min(1).max(120),
      password: strongPasswordSchema,
      role: roleSchema.default('VIEWER'),
      permissions: z.array(permissionSchema).max(100).default([]),
    }).strict())
    .mutation(({ ctx, input }) => adminUserService.create(
      { id: ctx.user.id, orgId: ctx.user.orgId },
      input
    )),
  update: permissionProcedure('users.update')
    .input(z.object({
      id: z.string(),
      name: z.string().trim().min(1).max(120).optional(),
      role: roleSchema.optional(),
      permissions: z.array(permissionSchema).max(100).optional(),
      isActive: z.boolean().optional(),
    }).strict())
    .mutation(({ ctx, input }) => adminUserService.update(
      { id: ctx.user.id, orgId: ctx.user.orgId },
      input
    )),
  deactivate: permissionProcedure('users.update')
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await adminUserService.deactivate(
        { id: ctx.user.id, orgId: ctx.user.orgId },
        input.id
      );
      return { success: true };
    }),
  resetPassword: permissionProcedure('users.update')
    .input(z.object({
      id: z.string(),
      temporaryPassword: strongPasswordSchema.optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      const result = await adminUserService.resetPassword(
        { id: ctx.user.id, orgId: ctx.user.orgId },
        input
      );
      return {
        userId: result.user.id,
        mustChangePassword: result.user.mustChangePassword,
        temporaryPassword: result.temporaryPassword,
      };
    }),
});

const auditRouter = createTRPCRouter({
  list: permissionProcedure('audit.read')
    .input(z.object({
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(1).max(100).default(50),
      entityType: z.string().optional(),
      userId: z.string().optional(),
      fromDate: z.date().optional(),
      toDate: z.date().optional(),
    }))
    .query(async ({ ctx, input }) => {
      const where: Prisma.AuditLogWhereInput = {
        orgId: ctx.user.orgId,
        ...(input.entityType ? { entityType: input.entityType } : {}),
        ...(input.userId ? { userId: input.userId } : {}),
        ...(input.fromDate || input.toDate ? { timestamp: { ...(input.fromDate ? { gte: input.fromDate } : {}), ...(input.toDate ? { lte: input.toDate } : {}) } } : {}),
      };
      const [data, total] = await Promise.all([
        // Events written together share a timestamp; the id keeps their order stable across pages.
        db.auditLog.findMany({ where, include: { user: { select: { id: true, name: true, email: true } } }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], skip: (input.page - 1) * input.pageSize, take: input.pageSize }),
        db.auditLog.count({ where }),
      ]);
      return { data, total, page: input.page, pageSize: input.pageSize, totalPages: Math.ceil(total / input.pageSize) };
    }),
});

export const adminRouter = createTRPCRouter({ organization: organizationRouter, users: usersRouter, audit: auditRouter });
