import type { Prisma } from '@prisma/client';
import { settingsObject } from '@/shared/business-date';
import { roundUnit, type Decimal } from '@/shared/money';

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

/** Stores (or clears) one default in the organization settings, keeping other settings. */
export async function setOrganizationDefault(
  tx: Client,
  orgId: string,
  key: 'defaultWarehouseId' | 'defaultPriceListId',
  id: string | null
): Promise<void> {
  const settings = settingsObject(await organizationSettings(tx, orgId));
  if ((settings[key] ?? null) === id) return;
  await tx.organization.update({
    where: { id: orgId },
    data: { settings: { ...settings, [key]: id } as Prisma.InputJsonValue },
  });
}
