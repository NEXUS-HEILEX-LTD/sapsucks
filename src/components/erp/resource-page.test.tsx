/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const trpcCalls = vi.hoisted(() => ({
  query: vi.fn(),
  mutate: vi.fn(),
}));

vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));

const authState = vi.hoisted(() => ({ user: { id: 'user-1', role: 'OWNER', permissions: ['*'] } }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => authState,
}));

const address = vi.hoisted(() => ({ search: '' }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(address.search) }));

import { resourceConfigs } from './configs';
import { ResourcePage } from './resource-page';
import { configureFormatting } from './utils';

const purchaseOrder = {
  id: 'po-1',
  orderNumber: 'PO-000001',
  vendorId: 'vendor-1',
  warehouseId: 'wh-1',
  status: 'DRAFT',
  taxRate: '8',
  vendor: { name: 'Acme Supply' },
  lines: [
    { id: 'line-2', lineNumber: 2, quantity: '3', quantityReceived: '3', quantityBilled: '3', unitCost: '4.5', product: { name: 'Bracket', sku: 'BR-2' } },
    { id: 'line-1', lineNumber: 1, quantity: '5', quantityReceived: '2', quantityBilled: '0', unitCost: '8', product: { name: 'Widget', sku: 'W-1' } },
  ],
};

const quotes = [
  {
    id: 'quote-1', quoteNumber: 'QT-000001', status: 'DRAFT', customerId: 'customer-1', customer: { name: 'Northwind' },
    taxRate: '10', notes: 'Draft', total: '22', lines: [{ id: 'ql-1', productId: 'product-1', quantity: '2', unitPrice: '10', discount: '0', total: '20', product: { name: 'Widget' } }],
  },
  {
    id: 'quote-2', quoteNumber: 'QT-000002', status: 'SENT', customerId: 'customer-1', customer: { name: 'Northwind' },
    taxRate: '0', total: '5', lines: [],
  },
];

function result(data: unknown) {
  return { data, error: null, isLoading: false, isFetching: false, refetch: async () => undefined };
}

function page(rows: unknown[]) {
  return { data: rows, total: rows.length, page: 1, pageSize: 20, totalPages: 1 };
}

function respond(path: string, input: Record<string, unknown> | undefined, options?: { enabled?: boolean }) {
  if (options?.enabled === false) return result(undefined);
  switch (path) {
    case 'auth.preferences':
      return result({
        currency: 'USD', locale: 'en-US', timezone: 'UTC', taxRate: 7.5, defaultWarehouseId: 'wh-1', defaultPriceListId: null,
      });
    case 'purchasing.purchaseOrders.getById':
      return result(input?.id === 'po-1' ? purchaseOrder : undefined);
    case 'inventory.warehouses.list':
      return result(page([{ id: 'wh-1', name: 'Main', code: 'MAIN' }]));
    case 'purchasing.vendors.list':
      return result(page([{ id: 'vendor-1', name: 'Acme Supply', code: 'ACME' }]));
    case 'sales.quotes.list':
      return result(page(quotes));
    case 'sales.quotes.getById':
      return result(quotes.find((quote) => quote.id === input?.id));
    case 'sales.customers.list':
      return result(page([{ id: 'customer-1', name: 'Northwind' }]));
    case 'admin.users.list':
      return result(page([
        { id: 'user-2', name: 'Avery Accountant', email: 'avery@example.com', role: 'ACCOUNTANT', permissions: ['sales.read', 'inventory.stock.read'], isActive: true },
      ]));
    case 'sales.pricing.prices.resolve':
      return result(input?.productId === 'product-1'
        ? { unitPrice: input?.quantity === 10 ? '7.5' : '8', source: 'CUSTOMER', priceListName: 'Wholesale' }
        : null);
    case 'inventory.products.list':
      return result(page([{ id: 'product-1', name: 'Widget', sku: 'W-1' }, { id: 'product-2', name: 'Gadget', sku: 'G-2' }]));
    case 'purchasing.purchaseOrders.list':
      return result(page([purchaseOrder, { ...purchaseOrder, id: 'po-2', orderNumber: 'PO-000002', status: 'APPROVED' }]));
    default:
      return result(page([]));
  }
}

function pick(container: HTMLElement, selector: string, value: string) {
  const element = container.querySelector(selector) as HTMLSelectElement | HTMLInputElement | null;
  expect(element, selector).not.toBeNull();
  fireEvent.change(element!, { target: { value } });
  return element!;
}

/** Serves the given data by procedure path; every other procedure is answered by respond(). */
function serve(data: Record<string, unknown>) {
  trpcCalls.query.mockImplementation((path: string, input: Record<string, unknown> | undefined, options?: { enabled?: boolean }) =>
    options?.enabled !== false && path in data ? result(data[path]) : respond(path, input, options));
}

/** The table row whose text contains the given text. */
function rowWith(text: string) {
  const row = screen.getAllByRole('row').find((candidate) => candidate.textContent?.includes(text));
  expect(row, text).toBeDefined();
  return row!;
}

describe('links that open the create form', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    // The router knows where a link leads. The browser still shows the previous address meanwhile.
    address.search = 'new=1';
  });

  afterEach(() => {
    address.search = '';
    authState.user = { id: 'user-1', role: 'OWNER', permissions: ['*'] };
  });

  it('shows the form on arrival and closes it normally', () => {
    render(<ResourcePage config={resourceConfigs.customers} />);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'New customer' })).toBeDefined();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows no form to people who cannot create the record', () => {
    authState.user = { id: 'user-1', role: 'VIEWER', permissions: ['sales.customers.read'] };
    render(<ResourcePage config={resourceConfigs.customers} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('receipt and bill forms', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  it('receives against lines picked from the chosen purchase order', async () => {
    const { container } = render(<ResourcePage config={resourceConfigs.receipts} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New goods receipt' })[0]);

    const lineSelect = container.querySelector('#line-0-orderLineId') as HTMLSelectElement;
    expect(lineSelect.disabled).toBe(true);

    pick(container, '#resource-orderId', 'po-1');
    expect((container.querySelector('#resource-warehouseId') as HTMLSelectElement).value).toBe('wh-1');
    const options = [...(container.querySelector('#line-0-orderLineId') as HTMLSelectElement).options];
    expect(options.map((option) => [option.textContent, option.disabled])).toEqual([
      ['Select purchase order line', false],
      ['#1 · Widget (W-1) · 3 to receive', false],
      ['#2 · Bracket (BR-2) · 0 to receive', true],
    ]);

    pick(container, '#line-0-orderLineId', 'line-1');
    expect((container.querySelector('#line-0-quantity') as HTMLInputElement).value).toBe('3');
    pick(container, '#line-0-quantity', '2');

    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('purchasing.receipts.create', {
      orderId: 'po-1',
      warehouseId: 'wh-1',
      lines: [{ orderLineId: 'line-1', quantity: 2 }],
    });
  });

  it('bills every open line of a purchase order and fills its vendor and tax rate', async () => {
    const { container } = render(<ResourcePage config={resourceConfigs.bills} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New vendor bill' })[0]);

    pick(container, '#resource-orderId', 'po-1');
    expect((container.querySelector('#resource-vendorId') as HTMLSelectElement).value).toBe('vendor-1');
    expect((container.querySelector('#resource-taxRate') as HTMLInputElement).value).toBe('8');

    fireEvent.click(screen.getByRole('button', { name: 'Use all 1 open line' }));
    expect((container.querySelector('#line-0-orderLineId') as HTMLSelectElement).value).toBe('line-1');
    expect((container.querySelector('#line-0-quantity') as HTMLInputElement).value).toBe('2');
    expect((container.querySelector('#line-0-unitCost') as HTMLInputElement).value).toBe('8');
    expect(container.querySelector('#line-1-orderLineId')).toBeNull();
  });

  it('clears picked lines when the purchase order changes', () => {
    const { container } = render(<ResourcePage config={resourceConfigs.receipts} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New goods receipt' })[0]);

    pick(container, '#resource-orderId', 'po-1');
    pick(container, '#line-0-orderLineId', 'line-1');
    pick(container, '#resource-orderId', '');

    expect((container.querySelector('#line-0-orderLineId') as HTMLSelectElement).value).toBe('');
    expect((container.querySelector('#line-0-quantity') as HTMLInputElement).value).toBe('');
  });
});

describe('draft editing', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  it('edits a draft quote from its full record, including its lines', async () => {
    const { container } = render(<ResourcePage config={resourceConfigs.quotes} />);

    fireEvent.click(screen.getAllByRole('button', { name: 'View' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit quote' }));

    expect((container.querySelector('#line-0-quantity') as HTMLInputElement).value).toBe('2');
    pick(container, '#line-0-quantity', '3');
    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('sales.quotes.update', {
      id: 'quote-1',
      customerId: 'customer-1',
      validUntil: null,
      taxRate: 10,
      notes: 'Draft',
      lines: [{ productId: 'product-1', quantity: 3, unitPrice: 10, discount: 0 }],
    });
  });

  it('clears an optional field emptied while editing a draft', async () => {
    const { container } = render(<ResourcePage config={resourceConfigs.quotes} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'View' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit quote' }));

    pick(container, '#resource-notes', '');
    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('sales.quotes.update', expect.objectContaining({ id: 'quote-1', notes: null }));
  });

  it('leaves emptied optional fields out when creating', async () => {
    const { container } = render(<ResourcePage config={resourceConfigs.quotes} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New quote' })[0]);
    pick(container, '#resource-customerId', 'customer-1');
    pick(container, '#line-0-productId', 'product-1');
    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    const payload = trpcCalls.mutate.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('notes');
    expect(payload).not.toHaveProperty('validUntil');
  });

  it('offers no edit for a quote that has been sent', () => {
    render(<ResourcePage config={resourceConfigs.quotes} />);

    fireEvent.click(screen.getAllByRole('button', { name: 'View' })[1]);

    expect(screen.queryByRole('button', { name: 'Edit quote' })).toBeNull();
  });

  it('offers delete only on draft purchase orders and shows why a delete failed', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    trpcCalls.mutate.mockRejectedValue(new Error('Only draft purchase orders can be deleted; cancel it instead'));
    render(<ResourcePage config={resourceConfigs.purchaseOrders} />);

    const deleteButtons = screen.getAllByRole('button', { name: 'Delete' });
    expect(deleteButtons).toHaveLength(1);
    fireEvent.click(deleteButtons[0]);

    expect(trpcCalls.mutate).toHaveBeenCalledWith('purchasing.purchaseOrders.delete', { id: 'po-1' });
    expect(await screen.findByRole('alert')).toBeTruthy();
    confirm.mockRestore();
  });
});

describe('list prices on quote lines', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  function unitPrice(container: HTMLElement) {
    return (container.querySelector('#line-0-unitPrice') as HTMLInputElement).value;
  }

  it('defaults the unit price from the price list and keeps a typed price', () => {
    const { container } = render(<ResourcePage config={resourceConfigs.quotes} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New quote' })[0]);

    pick(container, '#resource-customerId', 'customer-1');
    pick(container, '#line-0-productId', 'product-1');

    expect(trpcCalls.query).toHaveBeenCalledWith(
      'sales.pricing.prices.resolve',
      { customerId: 'customer-1', productId: 'product-1', quantity: 1 },
      expect.objectContaining({ enabled: true })
    );
    expect(unitPrice(container)).toBe('8');
    expect(screen.getByText('List price from the customer price list “Wholesale”.')).toBeTruthy();

    // A quantity break is followed while the line uses the list price.
    pick(container, '#line-0-quantity', '10');
    expect(unitPrice(container)).toBe('7.5');

    pick(container, '#line-0-unitPrice', '6.99');
    pick(container, '#line-0-quantity', '2');
    expect(unitPrice(container)).toBe('6.99');
    expect(screen.getByText('Manual price.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Use list price' }));
    expect(unitPrice(container)).toBe('8');
  });

  it('clears a list price when the line switches to a product without one', () => {
    const { container } = render(<ResourcePage config={resourceConfigs.quotes} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New quote' })[0]);
    pick(container, '#resource-customerId', 'customer-1');
    pick(container, '#line-0-productId', 'product-1');
    expect(unitPrice(container)).toBe('8');

    // product-2 has no list price: the line must not keep product-1's price.
    pick(container, '#line-0-productId', 'product-2');

    expect(unitPrice(container)).toBe('');
    expect(screen.getByText('No list price for this product and quantity; enter a price.')).toBeTruthy();
  });

  it('keeps saved prices when editing a draft', () => {
    const { container } = render(<ResourcePage config={resourceConfigs.quotes} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'View' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit quote' }));

    expect(unitPrice(container)).toBe('10');
    expect(screen.getByText('Saved price.')).toBeTruthy();
    expect(trpcCalls.query).not.toHaveBeenCalledWith(
      'sales.pricing.prices.resolve',
      expect.anything(),
      expect.objectContaining({ enabled: true })
    );
  });
});

describe('organization defaults in forms', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  it('starts new orders with the default warehouse and sales tax rate', () => {
    const { container } = render(<ResourcePage config={resourceConfigs.orders} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New sales order' })[0]);

    expect((container.querySelector('#resource-warehouseId') as HTMLSelectElement).value).toBe('wh-1');
    expect((container.querySelector('#resource-taxRate') as HTMLInputElement).value).toBe('7.5');
  });

  it('starts new purchase orders with the default warehouse but no sales tax', () => {
    const { container } = render(<ResourcePage config={resourceConfigs.purchaseOrders} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New purchase order' })[0]);

    expect((container.querySelector('#resource-warehouseId') as HTMLSelectElement).value).toBe('wh-1');
    expect((container.querySelector('#resource-taxRate') as HTMLInputElement).value).toBe('0');
  });
});

describe('users page access controls', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
    authState.user = { id: 'user-1', role: 'OWNER', permissions: ['*'] };
  });

  function roleOptions(container: HTMLElement) {
    return [...(container.querySelector('#resource-role') as HTMLSelectElement).options].map((option) => option.value);
  }

  it('lets an owner grant owner status and edit additional permissions', async () => {
    const { container } = render(<ResourcePage config={resourceConfigs.users} />);
    expect(screen.getByText('sales.read, inventory.stock.read')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit user' }));

    expect(roleOptions(container)).toContain('OWNER');
    const permissions = container.querySelector('#resource-permissions') as HTMLTextAreaElement;
    expect(permissions.value).toBe('sales.read\ninventory.stock.read');
    pick(container, '#resource-role', 'OWNER');
    pick(container, '#resource-permissions', 'sales.read\n finance.reports.read, ');
    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('admin.users.update', {
      id: 'user-2',
      name: 'Avery Accountant',
      role: 'OWNER',
      permissions: ['sales.read', 'finance.reports.read'],
      isActive: true,
    });
  });

  it('does not offer the owner role to an administrator', () => {
    authState.user = { id: 'admin-1', role: 'ADMIN', permissions: ['users.*'] };
    const { container } = render(<ResourcePage config={resourceConfigs.users} />);

    fireEvent.click(screen.getAllByRole('button', { name: 'New user' })[0]);

    expect(roleOptions(container)).not.toContain('OWNER');
    expect(roleOptions(container)).toContain('VIEWER');
  });

  it('sends an empty permission list as no additional permissions', async () => {
    const { container } = render(<ResourcePage config={resourceConfigs.users} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit user' }));

    pick(container, '#resource-permissions', '');
    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('admin.users.update', expect.objectContaining({ permissions: [] }));
  });
});

describe('document tables', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset();
  });

  it.each([
    ['receipts', 'purchasing.receipts.list', { id: 'receipt-1', receivedAt: '2026-11-10T00:00:00.000Z', order: { orderNumber: 'PO-000001' }, warehouse: { name: 'Main' }, receiver: { name: 'Robin' }, _count: { lines: 3 } }],
    ['adjustments', 'inventory.adjustments.list', { id: 'adjustment-1', createdAt: '2026-11-10T09:00:00.000Z', warehouse: { name: 'Main' }, reason: 'COUNT', creator: { name: 'Robin' }, _count: { lines: 3 } }],
  ] as const)('shows the line count of each %s row', (configKey, listPath, row) => {
    trpcCalls.query.mockImplementation((path: string, input: Record<string, unknown> | undefined, options?: { enabled?: boolean }) =>
      path === listPath && options?.enabled !== false ? result(page([row])) : respond(path, input, options));

    render(<ResourcePage config={resourceConfigs[configKey]} />);

    const headers = screen.getAllByRole('columnheader').map((header) => header.textContent);
    const cells = screen.getAllByRole('row')[1].querySelectorAll('td');
    expect(cells[headers.indexOf('Lines')].textContent).toBe('3');
  });
});

// Quantities, unit prices and costs, and tax rates are stored with four decimals.
describe('four-decimal amounts', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  it('edits a product whose moving-average cost has four decimals', async () => {
    const product = { id: 'product-1', sku: 'W-1', name: 'Widget', unit: 'EA', cost: '10.3333', reorderLevel: null, isActive: true };
    serve({ 'inventory.products.list': page([product]), 'inventory.products.getById': product });
    const { container } = render(<ResourcePage config={resourceConfigs.products} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit product' }));

    expect((container.querySelector('#resource-cost') as HTMLInputElement).value).toBe('10.3333');
    expect(container.querySelector('form')!.checkValidity()).toBe(true);
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith('inventory.products.update', expect.objectContaining({ cost: 10.3333 })));
  });

  it.each([
    ['quotes', 'New quote'],
    ['orders', 'New sales order'],
  ] as const)('starts new %s at the organization tax rate of 8.875%%', (configKey, button) => {
    serve({ 'auth.preferences': { currency: 'USD', locale: 'en-US', timezone: 'UTC', taxRate: 8.875, defaultWarehouseId: 'wh-1', defaultPriceListId: null } });
    const { container } = render(<ResourcePage config={resourceConfigs[configKey]} />);
    fireEvent.click(screen.getAllByRole('button', { name: button })[0]);

    const taxRate = container.querySelector('#resource-taxRate') as HTMLInputElement;
    expect(taxRate.value).toBe('8.875');
    expect(taxRate.checkValidity()).toBe(true);
  });

  it('edits a draft invoice taxed at 8.875%', () => {
    const invoice = {
      id: 'invoice-1', invoiceNumber: 'INV-000001', status: 'DRAFT', customer: { name: 'Northwind' },
      dueDate: '2026-12-01T00:00:00.000Z', taxRate: '8.875', notes: null, paidAmount: '0', total: '108.88',
    };
    serve({ 'sales.invoices.list': page([invoice]), 'sales.invoices.getById': invoice });
    const { container } = render(<ResourcePage config={resourceConfigs.invoices} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit invoice' }));

    const taxRate = container.querySelector('#resource-taxRate') as HTMLInputElement;
    expect(taxRate.value).toBe('8.875');
    expect(taxRate.checkValidity()).toBe(true);
  });

  it.each([
    ['quotes', '#line-0-quantity', '1.2345', 'New quote'],
    ['quotes', '#line-0-unitPrice', '10.3333', 'New quote'],
    ['orders', '#line-0-unitPrice', '10.3333', 'New sales order'],
    ['purchaseOrders', '#resource-taxRate', '8.875', 'New purchase order'],
    ['purchaseOrders', '#line-0-quantity', '1.2345', 'New purchase order'],
    ['purchaseOrders', '#line-0-unitCost', '10.3333', 'New purchase order'],
    ['bills', '#resource-taxRate', '8.875', 'New vendor bill'],
    ['adjustments', '#line-0-newQuantity', '2.3333', 'New stock adjustment'],
    ['products', '#resource-cost', '10.3333', 'New product'],
  ] as const)('accepts four decimals in new %s %s', (configKey, selector, value, button) => {
    const { container } = render(<ResourcePage config={resourceConfigs[configKey]} />);
    fireEvent.click(screen.getAllByRole('button', { name: button })[0]);

    expect((pick(container, selector, value) as HTMLInputElement).checkValidity()).toBe(true);
  });

  // Discounts are stored with two decimals, and journal amounts are whole cents.
  it.each([
    ['quotes', '#line-0-discount', '2.125', 'New quote'],
    ['journals', '#line-0-debit', '10.005', 'New journal entry'],
  ] as const)('keeps two decimals in new %s %s', (configKey, selector, value, button) => {
    const { container } = render(<ResourcePage config={resourceConfigs[configKey]} />);
    fireEvent.click(screen.getAllByRole('button', { name: button })[0]);

    expect((pick(container, selector, value) as HTMLInputElement).checkValidity()).toBe(false);
  });
});

describe('clearing optional master data', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  async function saved(container: HTMLElement) {
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    return trpcCalls.mutate.mock.calls[0];
  }

  function empty(container: HTMLElement, fields: string[]) {
    fields.forEach((field) => pick(container, `#resource-${field}`, ''));
  }

  const addressParts = (prefix: string) => ['street', 'city', 'state', 'zip', 'country'].map((part) => `${prefix}-${part}`);

  it('clears the emptied details, price list, notes and billing address of a customer', async () => {
    const customer = {
      id: 'customer-1', name: 'Northwind', email: 'ap@northwind.test', phone: '+1 555 0100', taxId: 'US-1',
      notes: 'Key account', priceListId: 'list-1', isActive: true,
      billingAddress: { street: '1 Main St', city: 'Springfield', state: 'IL', zip: '62701', country: 'US' },
      shippingAddress: { street: '2 Dock Rd', city: 'Springfield', state: 'IL', zip: '62702', country: 'US' },
    };
    serve({
      'sales.customers.list': page([customer]),
      'sales.customers.getById': customer,
      'sales.pricing.priceLists.list': page([{ id: 'list-1', name: 'Wholesale', currency: 'USD' }]),
    });
    const { container } = render(<ResourcePage config={resourceConfigs.customers} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit customer' }));

    empty(container, ['email', 'phone', 'taxId', 'priceListId', 'notes', ...addressParts('billingAddress'), 'shippingAddress-city']);

    expect(await saved(container)).toEqual(['sales.customers.update', {
      id: 'customer-1',
      name: 'Northwind',
      email: null,
      phone: null,
      taxId: null,
      priceListId: null,
      isActive: true,
      // An address is saved whole: an emptied line is left out, an emptied address is cleared.
      billingAddress: null,
      shippingAddress: { street: '2 Dock Rd', state: 'IL', zip: '62702', country: 'US' },
      notes: null,
    }]);
  });

  it('clears the emptied details and address of a vendor', async () => {
    const vendor = {
      id: 'vendor-1', code: 'ACME', name: 'Acme Supply', email: 'ap@acme.test', phone: '+1 555 0101', taxId: 'V-1',
      paymentTerms: 'Net 30', notes: 'Call before ordering', isActive: true, address: { street: '9 Mill Ln', city: 'Dayton', state: 'OH', zip: '45402', country: 'US' },
    };
    serve({ 'purchasing.vendors.list': page([vendor]), 'purchasing.vendors.getById': vendor });
    const { container } = render(<ResourcePage config={resourceConfigs.vendors} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit vendor' }));

    expect((container.querySelector('#resource-notes') as HTMLTextAreaElement).value).toBe('Call before ordering');
    empty(container, ['email', 'phone', 'taxId', 'paymentTerms', 'notes', ...addressParts('address')]);

    expect(await saved(container)).toEqual(['purchasing.vendors.update', {
      id: 'vendor-1', name: 'Acme Supply', email: null, phone: null, taxId: null, paymentTerms: null, isActive: true, address: null, notes: null,
    }]);
  });

  it('saves the internal notes of a new vendor', async () => {
    const { container } = render(<ResourcePage config={resourceConfigs.vendors} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New vendor' })[0]);
    pick(container, '#resource-code', 'SUP');
    pick(container, '#resource-name', 'Supply Co.');
    pick(container, '#resource-notes', 'Call before ordering');

    expect(await saved(container)).toEqual(['purchasing.vendors.create', expect.objectContaining({ code: 'SUP', notes: 'Call before ordering' })]);
  });

  it('clears the emptied address of a warehouse', async () => {
    const warehouse = {
      id: 'wh-1', code: 'MAIN', name: 'Main', isDefault: true, isActive: true,
      address: { street: '1 Depot Rd', city: 'Reno', state: 'NV', zip: '89501', country: 'US' },
    };
    serve({ 'inventory.warehouses.list': page([warehouse]), 'inventory.warehouses.getById': warehouse });
    const { container } = render(<ResourcePage config={resourceConfigs.warehouses} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit warehouse' }));

    empty(container, addressParts('address'));

    expect(await saved(container)).toEqual(['inventory.warehouses.update', {
      id: 'wh-1', name: 'Main', isActive: true, address: null,
    }]);
  });

  it('clears the emptied description, category and reorder level of a product', async () => {
    const product = {
      id: 'product-1', sku: 'W-1', name: 'Widget', unit: 'EA', cost: '8', reorderLevel: '5', category: 'Hardware',
      description: 'Steel widget', isActive: true,
    };
    serve({ 'inventory.products.list': page([product]), 'inventory.products.getById': product });
    const { container } = render(<ResourcePage config={resourceConfigs.products} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit product' }));

    empty(container, ['description', 'category', 'reorderLevel']);

    expect(await saved(container)).toEqual(['inventory.products.update', {
      id: 'product-1', name: 'Widget', unit: 'EA', cost: 8, reorderLevel: null, category: null, isActive: true, description: null,
    }]);
  });

  it('clears the emptied validity dates of a price list', async () => {
    const priceList = {
      id: 'list-1', name: 'Wholesale', currency: 'USD', isDefault: false, isActive: true,
      validFrom: new Date('2026-01-01T00:00:00.000Z'), validTo: new Date('2026-12-31T00:00:00.000Z'),
    };
    serve({ 'sales.pricing.priceLists.list': page([priceList]), 'sales.pricing.priceLists.getById': priceList });
    const { container } = render(<ResourcePage config={resourceConfigs.pricing} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit price list' }));

    expect((container.querySelector('#resource-validTo') as HTMLInputElement).value).toBe('2026-12-31');
    empty(container, ['validFrom', 'validTo']);

    expect(await saved(container)).toEqual(['sales.pricing.priceLists.update', {
      id: 'list-1', name: 'Wholesale', validFrom: null, validTo: null, isActive: true,
    }]);
  });

  it('clears the emptied parent and description of an account', async () => {
    const cash = { id: 'account-1', code: '1000', name: 'Cash', type: 'ASSET', parentId: null, isActive: true };
    const pettyCash = { id: 'account-2', code: '1010', name: 'Petty cash', type: 'ASSET', parentId: 'account-1', description: 'Office float', isActive: true };
    serve({ 'finance.accounts.list': page([cash, pettyCash]), 'finance.accounts.getById': pettyCash });
    const { container } = render(<ResourcePage config={resourceConfigs.accounts} />);
    fireEvent.click(within(rowWith('Petty cash')).getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit account' }));

    expect((container.querySelector('#resource-parentId') as HTMLSelectElement).value).toBe('account-1');
    empty(container, ['parentId', 'description']);

    expect(await saved(container)).toEqual(['finance.accounts.update', {
      id: 'account-2', name: 'Petty cash', parentId: null, description: null, isActive: true,
    }]);
  });

  it('leaves empty fields and addresses out when creating a customer', async () => {
    const { container } = render(<ResourcePage config={resourceConfigs.customers} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New customer' })[0]);
    pick(container, '#resource-name', 'Contoso');
    empty(container, ['billingAddress-country', 'shippingAddress-country']);

    expect(await saved(container)).toEqual(['sales.customers.create', { name: 'Contoso' }]);
  });
});

describe('active flag of new master data', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  // The create APIs take no active flag: every new record starts active.
  it.each([
    ['customers', 'New customer'],
    ['pricing', 'New price list'],
    ['products', 'New product'],
    ['warehouses', 'New warehouse'],
    ['vendors', 'New vendor'],
    ['accounts', 'New account'],
  ] as const)('offers no Active choice when creating %s', (configKey, button) => {
    const { container } = render(<ResourcePage config={resourceConfigs[configKey]} />);
    fireEvent.click(screen.getAllByRole('button', { name: button })[0]);

    expect(container.querySelector('#resource-name')).not.toBeNull();
    expect(container.querySelector('#resource-isActive')).toBeNull();
  });
});

describe('row actions the server allows', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
    authState.user = { id: 'user-1', role: 'OWNER', permissions: ['*'] };
  });

  function offers(rowText: string, action: string) {
    return within(rowWith(rowText)).queryByRole('button', { name: action }) !== null;
  }

  it('offers Reject only on sent quotes', () => {
    render(<ResourcePage config={resourceConfigs.quotes} />);

    expect(offers('QT-000001', 'Reject')).toBe(false);
    expect(offers('QT-000002', 'Reject')).toBe(true);
  });

  it('offers Cancel only on orders that have not shipped', () => {
    const statuses = ['DRAFT', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'];
    serve({
      'sales.orders.list': page(statuses.map((status) => ({
        id: `order-${status}`, orderNumber: `SO-${status}`, status, customer: { name: 'Northwind' }, total: '10',
      }))),
    });
    render(<ResourcePage config={resourceConfigs.orders} />);

    expect(statuses.filter((status) => offers(`SO-${status}`, 'Cancel'))).toEqual(['DRAFT', 'CONFIRMED', 'PROCESSING']);
  });

  it('offers Invoice and Reverse shipment only on orders without an active invoice', () => {
    const orders = [
      ['SO-SHIPPED', 'SHIPPED', 0],
      ['SO-SHIPPED-INVOICED', 'SHIPPED', 1],
      ['SO-DELIVERED', 'DELIVERED', 0],
      ['SO-DELIVERED-INVOICED', 'DELIVERED', 1],
    ] as const;
    serve({
      'sales.orders.list': page(orders.map(([orderNumber, status, invoices]) => ({
        id: orderNumber, orderNumber, status, customer: { name: 'Northwind' }, total: '10',
        _count: { lines: 1, invoices },
      }))),
    });
    render(<ResourcePage config={resourceConfigs.orders} />);

    expect(orders.filter(([orderNumber]) => offers(orderNumber, 'Invoice')).map(([orderNumber]) => orderNumber))
      .toEqual(['SO-SHIPPED', 'SO-DELIVERED']);
    expect(orders.filter(([orderNumber]) => offers(orderNumber, 'Reverse shipment')).map(([orderNumber]) => orderNumber))
      .toEqual(['SO-SHIPPED']);
  });

  it('offers Cancel only on invoices without payments: open ones, or ones paid at a zero total', () => {
    const invoices = [
      ['INV-DRAFT', 'DRAFT', '0', '100'],
      ['INV-SENT', 'SENT', '0', '100'],
      ['INV-OVERDUE', 'OVERDUE', '0', '100'],
      ['INV-OVERDUE-PART-PAID', 'OVERDUE', '10', '100'],
      ['INV-PARTIAL', 'PARTIAL', '10', '100'],
      ['INV-PAID', 'PAID', '100', '100'],
      // Issuing a zero-total invoice marks it paid at once; with nothing paid it can be cancelled.
      ['INV-PAID-ZERO', 'PAID', '0', '0.0000'],
      ['INV-CANCELLED', 'CANCELLED', '0', '100'],
    ];
    serve({
      'sales.invoices.list': page(invoices.map(([invoiceNumber, status, paidAmount, total]) => ({
        id: invoiceNumber, invoiceNumber, status, paidAmount, total, customer: { name: 'Northwind' },
      }))),
    });
    render(<ResourcePage config={resourceConfigs.invoices} />);

    expect(invoices.map(([number]) => number).filter((number) => offers(`${number}Northwind`, 'Cancel')))
      .toEqual(['INV-DRAFT', 'INV-SENT', 'INV-OVERDUE', 'INV-PAID-ZERO']);
  });

  it('offers Credit on issued invoices with something left to credit, and Cancel only before', () => {
    const invoices = [
      ['INV-DRAFT', 'DRAFT', '0', '100'],
      ['INV-SENT', 'SENT', '0', '100'],
      ['INV-PART-CREDITED', 'SENT', '40', '100'],
      ['INV-PAID', 'PAID', '0', '100'],
      ['INV-CREDITED', 'CREDITED', '100', '100'],
      ['INV-WRITTEN-OFF', 'WRITTEN_OFF', '0', '100'],
      ['INV-FREE', 'PAID', '0', '0'],
      ['INV-CANCELLED', 'CANCELLED', '0', '100'],
    ];
    serve({
      'sales.invoices.list': page(invoices.map(([invoiceNumber, status, creditedAmount, total]) => ({
        id: invoiceNumber, invoiceNumber, status, creditedAmount, total, paidAmount: invoiceNumber === 'INV-PAID' ? '100' : '0',
        writtenOffAmount: status === 'WRITTEN_OFF' ? '100' : '0', customer: { name: 'Northwind' },
      }))),
    });
    const { unmount } = render(<ResourcePage config={resourceConfigs.invoices} />);
    const offering = (action: string) => invoices.map(([number]) => number).filter((number) => offers(`${number}Northwind`, action));

    expect(offering('Credit')).toEqual(['INV-SENT', 'INV-PART-CREDITED', 'INV-PAID', 'INV-FREE']);
    expect(offering('Write off')).toEqual(['INV-SENT', 'INV-PART-CREDITED']);
    expect(offering('Cancel')).toEqual(['INV-DRAFT', 'INV-SENT', 'INV-FREE']);

    unmount();
    authState.user = { id: 'user-1', role: 'VIEWER', permissions: ['*.read'] };
    render(<ResourcePage config={resourceConfigs.invoices} />);
    expect([...offering('Credit'), ...offering('Write off')]).toEqual([]);
    authState.user = { id: 'user-1', role: 'OWNER', permissions: ['*'] };
  });

  it('cancels a credit note once, with the reason', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('Wrong customer');
    const note = (creditNoteNumber: string, status: string) =>
      ({ id: `id-${creditNoteNumber}`, creditNoteNumber, status, customer: { name: 'Northwind' }, invoice: { invoiceNumber: 'INV-000001' }, total: '44' });
    serve({ 'sales.creditNotes.list': page([note('CN-000001', 'CANCELLED'), note('CN-000002', 'ISSUED')]) });
    render(<ResourcePage config={resourceConfigs.creditNotes} />);

    expect(offers('CN-000001', 'Cancel')).toBe(false);
    fireEvent.click(within(rowWith('CN-000002')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith('sales.creditNotes.cancel', { id: 'id-CN-000002', reason: 'Wrong customer' }));
    confirm.mockRestore();
    prompt.mockRestore();
  });

  it('offers Cancel only on bills without payments: open ones, or ones paid at a zero total', () => {
    const bills = [
      ['BILL-RECEIVED', 'RECEIVED', '0', '100'],
      ['BILL-OVERDUE', 'OVERDUE', '0', '100'],
      ['BILL-OVERDUE-PART-PAID', 'OVERDUE', '10', '100'],
      ['BILL-PARTIAL', 'PARTIAL', '10', '100'],
      ['BILL-PAID', 'PAID', '100', '100'],
      // A zero-total bill is paid as it is recorded; with nothing paid it can be cancelled.
      ['BILL-PAID-ZERO', 'PAID', '0', '0.0000'],
      ['BILL-CANCELLED', 'CANCELLED', '0', '100'],
    ];
    serve({
      'purchasing.bills.list': page(bills.map(([billNumber, status, paidAmount, total]) => ({
        id: billNumber, billNumber, status, paidAmount, total, vendor: { name: 'Acme Supply' },
      }))),
    });
    render(<ResourcePage config={resourceConfigs.bills} />);

    expect(bills.map(([number]) => number).filter((number) => offers(`${number}Acme Supply`, 'Cancel')))
      .toEqual(['BILL-RECEIVED', 'BILL-OVERDUE', 'BILL-PAID-ZERO']);
  });

  it('does not offer to deactivate yourself', () => {
    serve({
      'admin.users.list': page([
        { id: 'user-1', name: 'Olivia Owner', email: 'olivia@example.com', role: 'OWNER', permissions: [], isActive: true },
        { id: 'user-2', name: 'Avery Accountant', email: 'avery@example.com', role: 'ACCOUNTANT', permissions: [], isActive: true },
      ]),
    });
    render(<ResourcePage config={resourceConfigs.users} />);

    expect(offers('Olivia Owner', 'Deactivate')).toBe(false);
    expect(offers('Avery Accountant', 'Deactivate')).toBe(true);
  });
});

describe('printable documents', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    authState.user = { id: 'user-1', role: 'OWNER', permissions: ['*'] };
  });

  const invoice = { id: 'invoice-1', invoiceNumber: 'INV-000012', status: 'SENT', customer: { name: 'Northwind' }, total: '10', paidAmount: '0' };

  it.each([
    ['quotes', '/sales/quotes/QT-000002/print', 'QT-000002'],
    ['invoices', '/sales/invoices/INV-000012/print', 'INV-000012'],
    ['creditNotes', '/sales/credit-notes/CN-000004/print', 'CN-000004'],
    ['purchaseOrders', '/purchasing/purchase-orders/PO-000001/print', 'PO-000001'],
  ] as const)('opens the print page of %s by number in a new tab, from the row and the details', (configKey, href, number) => {
    const creditNote = { id: 'note-1', creditNoteNumber: 'CN-000004', status: 'ISSUED', customer: { name: 'Northwind' }, total: '10' };
    serve({
      'sales.invoices.list': page([invoice]), 'sales.invoices.getById': invoice,
      'sales.creditNotes.list': page([creditNote]), 'sales.creditNotes.getById': creditNote,
    });
    render(<ResourcePage config={resourceConfigs[configKey]} />);
    const printLink = (container: HTMLElement) => {
      const link = within(container).getByRole('link', { name: 'Print' });
      return [link.getAttribute('href'), link.getAttribute('target')];
    };

    expect(printLink(rowWith(number))).toEqual([href, '_blank']);
    fireEvent.click(within(rowWith(number)).getByRole('button', { name: 'View' }));
    expect(printLink(screen.getByRole('dialog'))).toEqual([href, '_blank']);
  });

  it('offers no print page for records without one', () => {
    serve({ 'sales.orders.list': page([{ id: 'order-1', orderNumber: 'SO-000001', status: 'DRAFT', customer: { name: 'Northwind' }, total: '10' }]) });
    render(<ResourcePage config={resourceConfigs.orders} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));

    expect(screen.queryAllByRole('link', { name: 'Print' })).toEqual([]);
  });

  it.each([
    ['quotes', 'New quote', /Printed on the quote/],
    ['orders', 'New sales order', /printed on it/],
    ['purchaseOrders', 'New purchase order', /Printed on the purchase order/],
  ] as const)('says in the form of %s that their notes are printed', (configKey, button, help) => {
    const { container } = render(<ResourcePage config={resourceConfigs[configKey]} />);
    fireEvent.click(screen.getAllByRole('button', { name: button })[0]);

    expect(container.querySelector('#resource-notes')!.parentElement!.textContent).toMatch(help);
  });

  it('says in the form of a draft invoice that its notes are printed', () => {
    const draft = { ...invoice, status: 'DRAFT', dueDate: new Date('2026-12-01T00:00:00.000Z'), taxRate: '0', notes: null };
    serve({ 'sales.invoices.list': page([draft]), 'sales.invoices.getById': draft });
    const { container } = render(<ResourcePage config={resourceConfigs.invoices} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit invoice' }));

    expect(container.querySelector('#resource-notes')!.parentElement!.textContent).toContain('Printed on the invoice');
  });
});

describe('detail panel', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
  });
  afterEach(() => configureFormatting({}));

  function detail(label: string) {
    return within(screen.getByRole('dialog')).getByText(label).nextElementSibling?.textContent;
  }

  it('shows timestamps in the organization time zone and costs in its currency', () => {
    configureFormatting({ locale: 'en-US', timeZone: 'Asia/Tokyo' });
    const product = { id: 'product-1', sku: 'W-1', name: 'Widget', unit: 'EA', cost: '10.3333', isActive: true, createdAt: new Date('2026-11-17T20:30:00.000Z') };
    serve({
      'auth.preferences': { currency: 'EUR', locale: 'en-US', timezone: 'Asia/Tokyo', taxRate: 0, defaultWarehouseId: null, defaultPriceListId: null },
      'inventory.products.list': page([product]),
      'inventory.products.getById': product,
    });
    render(<ResourcePage config={resourceConfigs.products} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));

    expect(detail('Created At')).toBe('Nov 18, 2026, 5:30 AM');
    expect(detail('Cost')).toBe('€10.33');
  });

  it('shows calendar dates as the chosen day in every time zone', () => {
    configureFormatting({ locale: 'en-US', timeZone: 'America/Los_Angeles' });
    const receipt = {
      id: 'receipt-1', receivedAt: new Date('2026-11-10T00:00:00.000Z'), order: { orderNumber: 'PO-000001' },
      warehouse: { name: 'Main' }, receiver: { name: 'Robin' }, _count: { lines: 1 }, reversedAt: null,
    };
    serve({ 'purchasing.receipts.list': page([receipt]), 'purchasing.receipts.getById': receipt });
    render(<ResourcePage config={resourceConfigs.receipts} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));

    expect(detail('Received At')).toBe('Nov 10, 2026');
  });

  it('lists the credit notes of an invoice with a link to each', () => {
    configureFormatting({ locale: 'en-US', timeZone: 'UTC' });
    const note = (creditNoteNumber: string, status: string, reason: string) =>
      ({ id: creditNoteNumber, creditNoteNumber, status, reason, date: new Date('2026-12-19T00:00:00.000Z'), total: '22' });
    const invoice = {
      id: 'invoice-1', invoiceNumber: 'INV-000001', status: 'PARTIAL', customer: { name: 'Northwind' }, total: '66', paidAmount: '20',
      creditedAmount: '22', balance: '24', creditNotes: [note('CN-000001', 'CANCELLED', 'Wrong price'), note('CN-000002', 'ISSUED', 'Broken')],
    };
    serve({ 'sales.invoices.list': page([invoice]), 'sales.invoices.getById': invoice });
    render(<ResourcePage config={resourceConfigs.invoices} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));

    expect([detail('Credited Amount'), detail('Balance')]).toEqual(['$22.00', '$24.00']);
    const list = within(within(screen.getByRole('dialog')).getByRole('list'));
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'CN-000001CANCELLED$22.00Dec 19, 2026 · Wrong price',
      'CN-000002$22.00Dec 19, 2026 · Broken',
    ]);
    expect(list.getByRole('link', { name: 'CN-000002' }).getAttribute('href')).toBe('/sales/credit-notes/CN-000002/print');
  });

  it('undoes a write-off of an invoice with a reason, and says why it was refused', async () => {
    configureFormatting({ locale: 'en-US', timeZone: 'UTC' });
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('Paid after all');
    const writeOff = (id: string, cancelledOn: Date | null) => ({
      id, date: new Date('2026-12-19T00:00:00.000Z'), amount: '10', reason: 'Went out of business', cancelledOn, account: { code: '6500', name: 'Bad debts' },
    });
    const invoice = {
      id: 'invoice-1', invoiceNumber: 'INV-000001', status: 'WRITTEN_OFF', customer: { name: 'Northwind' }, total: '66', paidAmount: '56',
      writtenOffAmount: '10', balance: '0', writeOffs: [writeOff('first', new Date('2026-12-20T00:00:00.000Z')), writeOff('second', null)],
    };
    serve({ 'sales.invoices.list': page([invoice]), 'sales.invoices.getById': invoice });
    trpcCalls.mutate.mockReset().mockRejectedValue(new Error('The books are locked through 2026-12-31'));
    render(<ResourcePage config={resourceConfigs.invoices} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));

    expect(detail('Written Off Amount')).toBe('$10.00');
    const [undone, standing] = within(screen.getByRole('list', { name: 'Written off' })).getAllByRole('listitem');
    expect(undone.textContent).toBe('6500 Bad debtsUndone$10.00Dec 19, 2026 · Went out of business');
    expect(within(undone).queryByRole('button')).toBeNull();
    fireEvent.click(within(standing).getByRole('button', { name: 'Undo write-off' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The books are locked through 2026-12-31');
    expect(trpcCalls.mutate).toHaveBeenCalledWith('sales.invoices.undoWriteOff', { id: 'second', reason: 'Paid after all' });
    prompt.mockRestore();
  });

  it('shows the validity dates of a quote', () => {
    configureFormatting({ locale: 'en-US', timeZone: 'America/Los_Angeles' });
    const quote = { ...quotes[1], validUntil: new Date('2026-12-01T00:00:00.000Z'), createdAt: new Date('2026-11-10T09:00:00.000Z') };
    serve({ 'sales.quotes.list': page([quote]), 'sales.quotes.getById': quote });
    render(<ResourcePage config={resourceConfigs.quotes} />);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));

    expect(detail('Valid Until')).toBe('Dec 1, 2026');
    expect(detail('Created At')).toBe('Nov 10, 2026, 1:00 AM');
  });
});

describe('opening balances', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    configureFormatting({ locale: 'en-US', timeZone: 'America/Los_Angeles' });
  });
  afterEach(() => configureFormatting({}));

  // Brought over from the previous system: no order, no lines and no tax.
  const brought = {
    status: 'OVERDUE', orderId: null, order: null, openingDate: new Date('2026-12-31T00:00:00.000Z'),
    issueDate: new Date('2026-11-20T00:00:00.000Z'), dueDate: new Date('2026-12-20T00:00:00.000Z'),
    subtotal: '120.5', taxRate: '0', taxAmount: '0', total: '120.5', paidAmount: '0', lines: [],
  };
  const invoice = { ...brought, id: 'invoice-1', invoiceNumber: 'OLD-77', customer: { name: 'Northwind' }, arEntries: [], paymentApplications: [] };
  const bill = { ...brought, id: 'bill-1', billNumber: 'AC-5', vendor: { name: 'Acme Supply' }, apEntries: [], paymentApplications: [] };

  it.each([
    ['invoices', 'sales.invoices', invoice, 'OLD-77'],
    ['bills', 'purchasing.bills', bill, 'AC-5'],
  ] as const)('are marked in the list of %s, and open without lines, order or tax', (configKey, procedures, record, number) => {
    const madeHere = { ...record, id: 'own-1', openingDate: null, invoiceNumber: 'OWN-1', billNumber: 'OWN-1' };
    serve({ [`${procedures}.list`]: page([record, madeHere]), [`${procedures}.getById`]: record });
    render(<ResourcePage config={resourceConfigs[configKey]} />);

    expect(rowWith(number).textContent).toContain('Opening balance');
    expect(rowWith('OWN-1').textContent).not.toContain('Opening balance');
    fireEvent.click(within(rowWith(number)).getByRole('button', { name: 'View' }));

    const dialog = screen.getByRole('dialog');
    const labels = [...dialog.querySelectorAll('dt')].map((term) => term.textContent);
    expect(within(dialog).getByText('Opening balance on').nextElementSibling?.textContent).toBe('Dec 31, 2026');
    expect(labels).toEqual(expect.arrayContaining(['Issue Date', 'Due Date', 'Total']));
    for (const missing of ['Order', 'Subtotal', 'Tax Rate', 'Tax Amount']) expect(labels).not.toContain(missing);
    expect(within(dialog).queryByText('Line items')).toBeNull();
  });

  it('cannot be printed, because the previous system issued the invoice', () => {
    serve({
      'sales.invoices.list': page([invoice, { ...invoice, id: 'own-1', invoiceNumber: 'INV-000001', openingDate: null }]),
      'sales.invoices.getById': invoice,
    });
    render(<ResourcePage config={resourceConfigs.invoices} />);

    expect(within(rowWith('OLD-77')).queryByRole('link', { name: 'Print' })).toBeNull();
    expect(within(rowWith('INV-000001')).getByRole('link', { name: 'Print' })).toBeTruthy();
    fireEvent.click(within(rowWith('OLD-77')).getByRole('button', { name: 'View' }));
    expect(within(screen.getByRole('dialog')).queryByRole('link', { name: 'Print' })).toBeNull();
  });

  it('can be written off and cancelled, but have no lines to credit', () => {
    serve({ 'sales.invoices.list': page([invoice, { ...invoice, id: 'own-1', invoiceNumber: 'INV-000001', openingDate: null }]) });
    render(<ResourcePage config={resourceConfigs.invoices} />);

    const offered = (number: string) => within(rowWith(number)).getAllByRole('button').map((button) => button.textContent);
    expect(offered('OLD-77')).toEqual(['Write off', 'Cancel', 'View']);
    expect(offered('INV-000001')).toEqual(['Credit', 'Write off', 'Cancel', 'View']);
  });

  it('are marked among the receivables and payables', () => {
    const entry = { id: 'entry-1', dueDate: brought.dueDate, amount: '120.5', balance: '120.5' };
    serve({
      'finance.receivables.list': page([{ ...entry, customer: { name: 'Northwind' }, invoice }]),
      'finance.payables.list': page([{ ...entry, vendor: { name: 'Acme Supply' }, bill }]),
    });
    const { unmount } = render(<ResourcePage config={resourceConfigs.receivables} />);
    expect(rowWith('OLD-77').textContent).toContain('Opening balance');
    unmount();
    render(<ResourcePage config={resourceConfigs.payables} />);
    expect(rowWith('AC-5').textContent).toContain('Opening balance');
  });
});
