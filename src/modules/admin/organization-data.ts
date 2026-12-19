import type { Prisma } from '@prisma/client';

export interface OrganizationTable {
  /** For tables without an orgId: the relation to the row that has it, such as a line's order. */
  parent?: string;
  /** Secret columns, which the export leaves out. */
  secrets?: readonly string[];
  /** Nothing but secrets, so the export leaves out the whole table. */
  secret?: true;
}

/**
 * Every table, all of which hold organizations' data. Exporting an organization and deleting it
 * both go through this list, so a new table needs an entry: without one, the type check and the
 * tests fail.
 *
 * A table comes after the tables its foreign keys point to. Deleting goes backwards.
 */
export const ORGANIZATION_TABLES = {
  Organization: { secrets: ['ownerRecoveryCodeHash'] },
  RegistrationInvite: { secrets: ['codeHash'] },
  User: { secrets: ['passwordHash'] },
  RefreshToken: { parent: 'user', secret: true },
  DocumentSequence: {},
  AuditLog: {},

  FinAccount: {},
  InvWarehouse: {},
  InvProduct: {},
  InvStock: {},
  InvMovement: {},
  InvOpeningStock: {},
  InvAdjustment: {},
  InvAdjustmentLine: { parent: 'adjustment' },

  SalesPriceList: {},
  SalesPrice: { parent: 'priceList' },
  SalesCustomer: {},
  SalesQuote: {},
  SalesQuoteLine: { parent: 'quote' },
  SalesOrder: {},
  SalesOrderLine: { parent: 'order' },
  SalesInvoice: {},
  SalesInvoiceLine: { parent: 'invoice' },
  SalesCreditNote: {},
  SalesCreditNoteLine: { parent: 'creditNote' },
  SalesWriteOff: {},

  PurVendor: {},
  PurOrder: {},
  PurOrderLine: { parent: 'order' },
  PurReceipt: {},
  PurReceiptLine: { parent: 'receipt' },
  PurBill: {},
  PurBillLine: { parent: 'bill' },

  FinJournal: {},
  FinJournalLine: { parent: 'journal' },
  FinArEntry: {},
  FinApEntry: {},
  FinPayment: {},
  FinPaymentApplication: { parent: 'payment' },
  FinPaymentRefund: {},
} satisfies Record<Prisma.ModelName, OrganizationTable>;

export const organizationTables = Object.entries(ORGANIZATION_TABLES) as Array<
  [Prisma.ModelName, OrganizationTable]
>;

/** Selects one organization's rows of a table. There is no way to ask for anyone else's. */
export function rowsOf(
  orgId: string,
  [model, table]: [Prisma.ModelName, OrganizationTable]
): Record<string, unknown> {
  if (model === 'Organization') return { id: orgId };
  return table.parent ? { [table.parent]: { orgId } } : { orgId };
}

interface TableClient {
  count(args: { where: object }): Promise<number>;
  deleteMany(args: { where: object }): Promise<{ count: number }>;
  findMany(args: {
    where: object;
    orderBy: { id: 'asc' };
    take: number;
    omit?: Record<string, true>;
  }): Promise<Array<{ id: string }>>;
}

/** The Prisma client for a table, which is named like the model: salesOrder for SalesOrder. */
export function tableClient(client: Prisma.TransactionClient, model: Prisma.ModelName): TableClient {
  const name = `${model.charAt(0).toLowerCase()}${model.slice(1)}`;
  return (client as unknown as Record<string, TableClient>)[name];
}
