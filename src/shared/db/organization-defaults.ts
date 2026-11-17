import type { Prisma } from '@prisma/client';
import { settingsObject } from '@/shared/business-date';
import { roundUnit, type Decimal } from '@/shared/money';
import { DomainError } from '@/shared/errors';

type Client = Prisma.TransactionClient;

/**
 * Organization defaults from Organization settings. A configured default must name an active
 * record of the organization; otherwise the record flagged as default (warehouse.isDefault,
 * priceList.isDefault) is used. Saving the setting keeps those flags in step.
 */
export function defaultTaxRate(settings: Prisma.JsonValue | null | undefined): Decimal {
  const configured = settingsObject(settings).taxRate;
  return typeof configured === 'number' && Number.isFinite(configured) && configured >= 0 && configured <= 100
    ? roundUnit(configured)
    : roundUnit(0);
}

export async function defaultWarehouseIdFor(
  client: Client,
  orgId: string,
  settings: Prisma.JsonValue | null
): Promise<string | null> {
  const configured = settingsObject(settings).defaultWarehouseId;
  if (typeof configured === 'string' && configured) {
    const warehouse = await client.invWarehouse.findFirst({
      where: { id: configured, orgId, isActive: true, deletedAt: null },
      select: { id: true },
    });
    if (warehouse) return warehouse.id;
  }
  const flagged = await client.invWarehouse.findFirst({
    where: { orgId, isDefault: true, isActive: true, deletedAt: null },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  return flagged?.id ?? null;
}

export async function defaultPriceListIdFor(
  client: Client,
  orgId: string,
  settings: Prisma.JsonValue | null
): Promise<string | null> {
  const configured = settingsObject(settings).defaultPriceListId;
  if (typeof configured === 'string' && configured) {
    const list = await client.salesPriceList.findFirst({
      where: { id: configured, orgId, isActive: true },
      select: { id: true },
    });
    if (list) return list.id;
  }
  const flagged = await client.salesPriceList.findFirst({
    where: { orgId, isDefault: true, isActive: true },
    select: { id: true },
  });
  return flagged?.id ?? null;
}

export async function organizationSettings(client: Client, orgId: string): Promise<Prisma.JsonValue | null> {
  const organization = await client.organization.findUnique({
    where: { id: orgId },
    select: { settings: true },
  });
  return organization?.settings ?? null;
}

export type DefaultKey = 'defaultWarehouseId' | 'defaultPriceListId';

/** The record id Organization settings name as a default, or null when none is configured. */
export function configuredDefault(settings: Prisma.JsonValue | null | undefined, key: DefaultKey): string | null {
  const value = settingsObject(settings)[key];
  return typeof value === 'string' && value ? value : null;
}

/**
 * Aligns the isDefault flags with Organization settings, the single source of truth for defaults:
 * the configured record is flagged and no other record is.
 */
export async function syncDefaultFlags(tx: Client, orgId: string, key: DefaultKey, id: string | null): Promise<void> {
  const others = { orgId, isDefault: true, ...(id ? { id: { not: id } } : {}) };
  if (key === 'defaultWarehouseId') {
    await tx.invWarehouse.updateMany({ where: others, data: { isDefault: false } });
    if (id) await tx.invWarehouse.updateMany({ where: { orgId, id, isDefault: false }, data: { isDefault: true } });
  } else {
    await tx.salesPriceList.updateMany({ where: others, data: { isDefault: false } });
    if (id) await tx.salesPriceList.updateMany({ where: { orgId, id, isDefault: false }, data: { isDefault: true } });
  }
}

/**
 * Stores (or clears) one default in Organization settings, keeping the other settings, and aligns
 * the flags with it. Callers make this change only on an explicit request.
 */
export async function setOrganizationDefault(
  tx: Client,
  orgId: string,
  key: DefaultKey,
  id: string | null
): Promise<void> {
  const settings = settingsObject(await organizationSettings(tx, orgId));
  if ((settings[key] ?? null) !== id) {
    await tx.organization.update({
      where: { id: orgId },
      data: { settings: { ...settings, [key]: id } as Prisma.InputJsonValue },
    });
  }
  await syncDefaultFlags(tx, orgId, key, id);
}

/**
 * Applies a warehouse or price-list form's "Default" checkbox to Organization settings. Only a
 * change the user made counts: ticking a record that was not the default makes it the default;
 * unticking the default record that settings name clears the default. An unchanged (or stale)
 * checkbox never moves or clears the configured default.
 */
export async function applyDefaultCheckbox(
  tx: Client,
  orgId: string,
  key: DefaultKey,
  record: { id: string; isDefault: boolean },
  requested: boolean | undefined
): Promise<void> {
  if (requested === undefined || requested === record.isDefault) return;
  if (requested) {
    await setOrganizationDefault(tx, orgId, key, record.id);
    return;
  }
  const configured = configuredDefault(await organizationSettings(tx, orgId), key);
  if (configured === record.id) {
    await setOrganizationDefault(tx, orgId, key, null);
  } else {
    // The record's flag was out of step with settings: realign the flags, keep the default.
    await syncDefaultFlags(tx, orgId, key, configured);
  }
}

/** Refuses an action that would leave settings naming a record that no longer exists. */
export async function assertNotConfiguredDefault(
  tx: Client,
  orgId: string,
  key: DefaultKey,
  id: string,
  message: string
): Promise<void> {
  if (configuredDefault(await organizationSettings(tx, orgId), key) === id) {
    throw new DomainError(message, 'CONFLICT');
  }
}

/**
 * The default must be an active record: refuses making an inactive record the default, and
 * deactivating the default (unless the same change clears it). `isActive` and `isDefault` are the
 * requested values, `existing` the record before the change.
 */
export async function assertDefaultStaysActive(
  tx: Client,
  orgId: string,
  key: DefaultKey,
  existing: { id: string; isActive: boolean; isDefault: boolean },
  requested: { isActive?: boolean; isDefault?: boolean },
  noun: string
): Promise<void> {
  const active = requested.isActive ?? existing.isActive;
  if (requested.isDefault === true && !existing.isDefault && !active) {
    throw new DomainError(`Activate the ${noun} before making it the default`, 'CONFLICT');
  }
  if (requested.isActive === false && existing.isActive && requested.isDefault !== false) {
    if (configuredDefault(await organizationSettings(tx, orgId), key) === existing.id) {
      throw new DomainError(
        `This is the default ${noun}; choose another default ${noun} before deactivating it`,
        'CONFLICT'
      );
    }
  }
}
