import type { Prisma } from '@prisma/client';
import { addDays, businessDate, organizationTimeZone, settingsObject } from '@/shared/business-date';
import { DomainError } from '@/shared/domain';
import { roundUnit, type Decimal, type DecimalValue } from '@/shared/money';

type Client = Prisma.TransactionClient;

export type PriceSource = 'CUSTOMER' | 'DEFAULT';

export interface ResolvedPrice {
  unitPrice: Decimal;
  minQuantity: Decimal;
  priceListId: string;
  priceListName: string;
  source: PriceSource;
}

export interface PricingContext {
  /** Today's calendar date in the organisation time zone (UTC midnight). */
  day: Date;
  customerListId: string | null;
  defaultListId: string | null;
}

/**
 * An active list whose validity days include `day`. Validity dates are calendar dates, so the
 * comparison covers the whole day: a list valid to 30 November still applies all of that day.
 */
function validOn(day: Date): Prisma.SalesPriceListWhereInput {
  return {
    isActive: true,
    AND: [
      { OR: [{ validFrom: null }, { validFrom: { lt: addDays(day, 1) } }] },
      { OR: [{ validTo: null }, { validTo: { gte: day } }] },
    ],
  };
}

/**
 * The organisation's default price list: settings.defaultPriceListId when it names an active list
 * of the organisation, otherwise the active list flagged as default.
 */
export async function organizationDefaultPriceListId(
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

export async function pricingContext(
  client: Client,
  orgId: string,
  customerId?: string,
  now = new Date()
): Promise<PricingContext> {
  const [organization, customer] = await Promise.all([
    client.organization.findUnique({ where: { id: orgId }, select: { settings: true } }),
    customerId
      ? client.salesCustomer.findFirst({ where: { id: customerId, orgId }, select: { priceListId: true } })
      : Promise.resolve(null),
  ]);
  const settings = organization?.settings ?? null;
  return {
    day: businessDate(now, organizationTimeZone(settings)),
    customerListId: customer?.priceListId ?? null,
    defaultListId: await organizationDefaultPriceListId(client, orgId, settings),
  };
}

/**
 * The list price for a product and quantity: the best quantity break of the customer's price list,
 * otherwise of the organisation's default price list. Returns null when neither has a price.
 */
export async function resolveListPrice(
  client: Client,
  orgId: string,
  context: PricingContext,
  productId: string,
  quantity: DecimalValue
): Promise<ResolvedPrice | null> {
  const minimum = roundUnit(quantity);
  const candidates: Array<[string | null, PriceSource]> = [
    [context.customerListId, 'CUSTOMER'],
    [context.defaultListId === context.customerListId ? null : context.defaultListId, 'DEFAULT'],
  ];
  for (const [priceListId, source] of candidates) {
    if (!priceListId) continue;
    const price = await client.salesPrice.findFirst({
      where: {
        priceListId,
        productId,
        minQuantity: { lte: minimum },
        priceList: { orgId, ...validOn(context.day) },
      },
      orderBy: { minQuantity: 'desc' },
      select: { unitPrice: true, minQuantity: true, priceList: { select: { id: true, name: true } } },
    });
    if (price) {
      return {
        unitPrice: price.unitPrice,
        minQuantity: price.minQuantity,
        priceListId: price.priceList.id,
        priceListName: price.priceList.name,
        source,
      };
    }
  }
  return null;
}

/**
 * Fills in the unit price of every line that has none from the price lists. Lines that carry
 * a price keep it: a manual price always overrides the list.
 */
export async function withListPrices<
  T extends { productId: string; quantity: DecimalValue; unitPrice?: DecimalValue | null },
>(
  client: Client,
  orgId: string,
  customerId: string,
  lines: T[]
): Promise<Array<T & { unitPrice: DecimalValue }>> {
  const hasPrice = (line: T): line is T & { unitPrice: DecimalValue } =>
    line.unitPrice !== undefined && line.unitPrice !== null;
  if (lines.every(hasPrice)) return lines;
  const context = await pricingContext(client, orgId, customerId);
  const priced: Array<T & { unitPrice: DecimalValue }> = [];
  for (const line of lines) {
    if (hasPrice(line)) {
      priced.push(line);
      continue;
    }
    const price = await resolveListPrice(client, orgId, context, line.productId, line.quantity);
    if (!price) {
      throw new DomainError(
        `No price list has a price for product ${line.productId} at quantity ${String(line.quantity)}; enter a unit price`
      );
    }
    priced.push({ ...line, unitPrice: price.unitPrice });
  }
  return priced;
}
