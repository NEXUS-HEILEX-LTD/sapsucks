export const ROLE_PERMISSIONS: Record<string, string[]> = {
  OWNER: ['*'],
  ADMIN: [
    'users.*',
    'settings.*',
    'sales.*',
    'inventory.*',
    'purchasing.*',
    'finance.*',
  ],
  SALES_MANAGER: ['sales.*', 'inventory.read', 'finance.ar.read'],
  SALES_REP: [
    'sales.customers.*',
    'sales.orders.*',
    'sales.quotes.*',
    'inventory.read',
  ],
  WAREHOUSE: ['inventory.*', 'purchasing.receipts.*'],
  ACCOUNTANT: ['finance.*', 'sales.invoices.read', 'purchasing.bills.read'],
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
    // *.read matches any read permission
    if (perm === '*.read' && requiredPermission.endsWith('.read')) {
      return true;
    }

    const permParts = perm.split('.');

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
