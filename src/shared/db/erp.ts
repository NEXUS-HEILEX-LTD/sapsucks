import type { Prisma } from '@prisma/client';
import { DomainError } from '@/shared/domain';
import { businessDate, organizationTimeZone } from '@/shared/business-date';

export type TransactionClient = Prisma.TransactionClient;

const DOCUMENT_PREFIX_KEYS: Record<string, string> = {
  SALES_QUOTE: 'quote',
  SALES_ORDER: 'order',
  SALES_INVOICE: 'invoice',
  SALES_CREDIT_NOTE: 'creditNote',
  PURCHASE_ORDER: 'purchaseOrder',
  FIN_JOURNAL: 'journal',
};

export function configuredDocumentPrefix(
  settings: Prisma.JsonValue | null,
  type: string,
): string | undefined {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return undefined;
  const prefixes = (settings as Record<string, unknown>).documentPrefixes;
  if (!prefixes || typeof prefixes !== 'object' || Array.isArray(prefixes)) return undefined;
  const key = DOCUMENT_PREFIX_KEYS[type];
  const value = key ? (prefixes as Record<string, unknown>)[key] : undefined;
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9-]{0,9}$/.test(normalized) ? normalized : undefined;
}

export async function assertBaseCurrency(
  tx: TransactionClient,
  orgId: string,
  requestedCurrency?: string,
): Promise<string> {
  const organization = await tx.organization.findUnique({
    where: { id: orgId },
    select: { settings: true },
  });
  if (!organization) throw new DomainError('Organization not found', 'NOT_FOUND');
  const settings = organization.settings;
  const configured = settings && typeof settings === 'object' && !Array.isArray(settings)
    ? (settings as Record<string, unknown>).currency
    : undefined;
  const baseCurrency = typeof configured === 'string' && /^[A-Za-z]{3}$/.test(configured.trim())
    ? configured.trim().toUpperCase()
    : 'USD';
  const requested = requestedCurrency?.trim().toUpperCase() ?? baseCurrency;
  if (!/^[A-Z]{3}$/.test(requested)) {
    throw new DomainError('Currency must be a three-letter ISO code');
  }
  if (requested !== baseCurrency) {
    throw new DomainError(
      `Currency ${requested} does not match the organization base currency ${baseCurrency}; foreign-exchange accounting is not enabled`,
      'CONFLICT',
    );
  }
  return baseCurrency;
}

/** Today's calendar date in the organization's time zone, as a UTC-midnight Date. */
export async function businessDateFor(
  tx: TransactionClient,
  orgId: string,
  now: Date = new Date()
): Promise<Date> {
  const organization = await tx.organization.findUnique({
    where: { id: orgId },
    select: { settings: true },
  });
  return businessDate(now, organizationTimeZone(organization?.settings));
}

export async function nextDocumentNumber(
  tx: TransactionClient,
  orgId: string,
  type: string,
  prefix: string
): Promise<string> {
  const [number] = await nextDocumentNumbers(tx, orgId, type, prefix, 1);
  return number;
}

/** The next `count` document numbers of a type, in order. */
export async function nextDocumentNumbers(
  tx: TransactionClient,
  orgId: string,
  type: string,
  prefix: string,
  count: number
): Promise<string[]> {
  const organization = await tx.organization.findUnique({
    where: { id: orgId },
    select: { settings: true },
  });
  if (!organization) throw new DomainError('Organization not found', 'NOT_FOUND');
  const effectivePrefix = configuredDocumentPrefix(organization.settings, type) ?? prefix;
  const sequence = await tx.documentSequence.upsert({
    where: { orgId_type: { orgId, type } },
    create: { orgId, type, nextValue: count + 1 },
    update: { nextValue: { increment: count } },
    select: { nextValue: true },
  });

  const first = sequence.nextValue - count;
  return Array.from({ length: count }, (_, index) => `${effectivePrefix}-${String(first + index).padStart(6, '0')}`);
}

export async function writeAudit(
  tx: TransactionClient,
  input: {
    orgId: string;
    userId?: string;
    entityType: string;
    entityId: string;
    action: string;
    oldValues?: Prisma.InputJsonValue;
    newValues?: Prisma.InputJsonValue;
    /** Where the request came from, for events that someone may have to investigate. */
    origin?: { clientIp?: string; userAgent?: string | null };
  }
) {
  await tx.auditLog.create({
    data: {
      orgId: input.orgId,
      userId: input.userId,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      oldValues: input.oldValues,
      newValues: input.newValues,
      ...(input.origin && {
        // "unknown" when there is no trusted proxy.
        ipAddress: input.origin.clientIp === 'unknown' ? null : input.origin.clientIp,
        userAgent: input.origin.userAgent?.slice(0, 512),
      }),
    },
  });
}

/** Writes the audit events of many records at once, as an import needs. */
export async function writeAudits(
  tx: TransactionClient,
  events: Array<Omit<Parameters<typeof writeAudit>[1], 'origin'>>
) {
  await tx.auditLog.createMany({ data: events });
}

export async function assertCustomer(tx: TransactionClient, orgId: string, id: string) {
  const customer = await tx.salesCustomer.findFirst({
    where: { id, orgId, deletedAt: null, isActive: true },
  });
  if (!customer) throw new DomainError('Customer not found', 'NOT_FOUND');
  return customer;
}

export async function assertProducts(tx: TransactionClient, orgId: string, ids: string[]) {
  const uniqueIds = [...new Set(ids)];
  const count = await tx.invProduct.count({
    where: { id: { in: uniqueIds }, orgId, deletedAt: null, isActive: true },
  });
  if (count !== uniqueIds.length) {
    throw new DomainError('One or more products do not belong to this organization', 'NOT_FOUND');
  }
}

export async function assertWarehouse(tx: TransactionClient, orgId: string, id: string) {
  const warehouse = await tx.invWarehouse.findFirst({
    where: { id, orgId, deletedAt: null, isActive: true },
  });
  if (!warehouse) throw new DomainError('Warehouse not found', 'NOT_FOUND');
  return warehouse;
}

export async function assertVendor(tx: TransactionClient, orgId: string, id: string) {
  const vendor = await tx.purVendor.findFirst({
    where: { id, orgId, deletedAt: null, isActive: true },
  });
  if (!vendor) throw new DomainError('Vendor not found', 'NOT_FOUND');
  return vendor;
}

/**
 * Checks that the accounts belong to the organization and are active. A reversal passes
 * `allowInactive`: it only undoes postings already made, so it may post to accounts deactivated
 * since.
 */
export async function assertAccounts(
  tx: TransactionClient,
  orgId: string,
  ids: string[],
  options: { allowInactive?: boolean } = {}
) {
  const uniqueIds = [...new Set(ids)];
  const accounts = await tx.finAccount.findMany({
    where: { id: { in: uniqueIds }, orgId },
    select: { code: true, name: true, isActive: true },
    orderBy: { code: 'asc' },
  });
  if (accounts.length !== uniqueIds.length) {
    throw new DomainError('One or more accounts do not belong to this organization', 'NOT_FOUND');
  }
  const inactive = options.allowInactive ? undefined : accounts.find((account) => !account.isActive);
  if (inactive) {
    throw new DomainError(`Account ${inactive.code} ${inactive.name} is inactive`, 'CONFLICT');
  }
}
