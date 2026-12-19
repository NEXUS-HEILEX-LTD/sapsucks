import { registerOrganization } from './support';

/** Far enough ahead that nothing falls due while a test runs. */
export const DUE_DATE = new Date('2099-01-01T00:00:00.000Z');

interface SalesTerms {
  unitPrice?: number;
  discount?: number;
  taxRate?: number;
}

interface PurchaseTerms {
  vendorId?: string;
  productId?: string;
  quantity?: number;
  unitCost?: number;
}

/** What receiving and billing need to know of a purchase order: its first line is used. */
interface PurchaseOrder {
  id: string;
  vendorId: string;
  lines: Array<{ id: string; unitCost: { toNumber(): number } }>;
}

/**
 * An organization with the records its documents need (a warehouse, a product with 1,000 units at
 * 4.00 in stock, a customer and a vendor) and shortcuts that take documents to a given state the
 * way users do, through the API. Names and codes start with the label.
 */
export async function createBusiness(label: string) {
  const organization = await registerOrganization(label);
  const { caller } = organization;
  const warehouse = await caller.inventory.warehouses.create({ code: `${label}-WH`, name: `${label} warehouse` });
  const product = await caller.inventory.products.create({ sku: `${label}-WIDGET`, name: `${label} widget`, cost: 4 });
  const customer = await caller.sales.customers.create({ name: `${label} customer` });
  const vendor = await caller.purchasing.vendors.create({ code: `${label}-V`, name: `${label} vendor` });
  await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 1000, type: 'IN' });

  const draftOrder = ({ unitPrice = 20, discount, taxRate = 0 }: SalesTerms = {}) =>
    caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      taxRate,
      lines: [{ productId: product.id, quantity: 1, unitPrice, discount }],
    });

  const shippedOrder = async (terms?: SalesTerms) => {
    const order = await draftOrder(terms);
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    return caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
  };

  const draftInvoice = async (terms?: SalesTerms) =>
    caller.sales.invoices.createFromOrder({ orderId: (await shippedOrder(terms)).id, dueDate: DUE_DATE });

  const issuedInvoice = async (terms?: SalesTerms) =>
    caller.sales.invoices.updateStatus({ id: (await draftInvoice(terms)).id, status: 'SENT' });

  const draftPurchaseOrder = ({ vendorId = vendor.id, productId = product.id, quantity = 1, unitCost = 4 }: PurchaseTerms = {}) =>
    caller.purchasing.purchaseOrders.create({
      vendorId,
      warehouseId: warehouse.id,
      lines: [{ productId, quantity, unitCost }],
    });

  const approvedPurchaseOrder = async (terms?: PurchaseTerms) => {
    const order = await draftPurchaseOrder(terms);
    await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'APPROVED' });
    return order;
  };

  const receive = async (order: PurchaseOrder, quantity = 1) =>
    (await caller.purchasing.receipts.create({ orderId: order.id, lines: [{ orderLineId: order.lines[0].id, quantity }] })).receipt;

  let bills = 0;
  const bill = (order: PurchaseOrder, quantity = 1) =>
    caller.purchasing.bills.create({
      vendorId: order.vendorId,
      orderId: order.id,
      billNumber: `${label}-BILL-${(bills += 1)}`,
      dueDate: DUE_DATE,
      lines: [{ orderLineId: order.lines[0].id, quantity, unitCost: order.lines[0].unitCost.toNumber() }],
    });

  /** An account's balance on its normal side, in cents, such as '4000.00'. */
  const balance = async (code: string) =>
    (await caller.finance.reports.trialBalance({})).rows.find((row) => row.code === code)!.balance.toFixed(2);

  return {
    ...organization,
    label,
    warehouse,
    product,
    customer,
    vendor,
    draftOrder,
    shippedOrder,
    draftInvoice,
    issuedInvoice,
    draftPurchaseOrder,
    approvedPurchaseOrder,
    receive,
    bill,
    balance,
  };
}
