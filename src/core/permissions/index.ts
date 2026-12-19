export const ROLE_PERMISSIONS: Record<string, string[]> = {
  OWNER: ['*'],
  ADMIN: [
    'dashboard.read',
    'audit.read',
    'users.*',
    'settings.*',
    'sales.*',
    'inventory.*',
    'purchasing.*',
    'finance.*',
  ],
  SALES_MANAGER: ['dashboard.read', 'sales.*', 'inventory.read', 'finance.receivables.read'],
  SALES_REP: [
    'dashboard.read',
    'sales.customers.*',
    'sales.orders.*',
    'sales.quotes.*',
    'inventory.read',
  ],
  WAREHOUSE: ['dashboard.read', 'inventory.*', 'purchasing.receipts.*', 'purchasing.purchase-orders.read'],
  // Customers and vendors are readable because payments are recorded against them (the payments
  // page picks the customer or vendor from these lists), products and warehouses because opening
  // stock is entered for them. sales.invoices.credit corrects issued invoices with credit notes and
  // writes off what is never paid; sales.* includes it. finance.* includes closing the books
  // (finance.books.close); reopening them is settings.books.reopen, for administrators and owners.
  ACCOUNTANT: [
    'dashboard.read',
    'finance.*',
    'sales.customers.read',
    'sales.invoices.read',
    'sales.invoices.credit',
    'purchasing.vendors.read',
    'purchasing.bills.read',
    'inventory.products.read',
    'inventory.warehouses.read',
  ],
  VIEWER: ['*.read'],
};

export function hasPermission(
  userPermissions: string[],
  requiredPermission: string
): boolean {
  // Full access
  if (userPermissions.includes('*')) {
    return true;
  }

  // Exact match
  if (userPermissions.includes(requiredPermission)) {
    return true;
  }

  // Check wildcard patterns
  const parts = requiredPermission.split('.');

  for (const perm of userPermissions) {
    const permParts = perm.split('.');

    // *.read matches any read permission
    if (perm === '*.read' && requiredPermission.endsWith('.read')) {
      return true;
    }

    // Module-level action shorthand (for example, "inventory.read")
    // applies to every entity in that module.
    if (
      permParts.length === 2 &&
      parts.length >= 2 &&
      permParts[1] !== '*' &&
      parts[0] === permParts[0] &&
      parts.at(-1) === permParts[1]
    ) {
      return true;
    }

    // Module-level wildcard (e.g., "sales.*" matches "sales.orders.create")
    if (permParts.length === 2 && permParts[1] === '*') {
      if (parts[0] === permParts[0]) {
        return true;
      }
    }

    // Entity-level wildcard (e.g., "sales.orders.*" matches "sales.orders.create")
    if (permParts.length === 3 && permParts[2] === '*') {
      if (parts[0] === permParts[0] && parts[1] === permParts[1]) {
        return true;
      }
    }
  }

  return false;
}

export function getEffectivePermissions(
  role: string,
  userPermissions: string[] = []
): string[] {
  const rolePermissions = ROLE_PERMISSIONS[role] ?? [];
  const explicitPermissions = userPermissions.filter(
    (permission): permission is string =>
      typeof permission === 'string' && permission.trim().length > 0
  );

  return [...new Set([...rolePermissions, ...explicitPermissions])];
}
