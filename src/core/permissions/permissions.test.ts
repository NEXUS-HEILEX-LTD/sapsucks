import { describe, it, expect } from 'vitest';
import {
  getEffectivePermissions,
  hasPermission,
  ROLE_PERMISSIONS,
} from './index';

describe('permissions', () => {
  describe('hasPermission', () => {
    it('returns true for exact permission match', () => {
      const permissions = ['sales.orders.create', 'sales.orders.read'];

      expect(hasPermission(permissions, 'sales.orders.create')).toBe(true);
      expect(hasPermission(permissions, 'sales.orders.read')).toBe(true);
    });

    it('returns false when permission not in list', () => {
      const permissions = ['sales.orders.create'];

      expect(hasPermission(permissions, 'sales.orders.delete')).toBe(false);
    });

    it('returns true for wildcard (*) permission', () => {
      const permissions = ['*'];

      expect(hasPermission(permissions, 'sales.orders.create')).toBe(true);
      expect(hasPermission(permissions, 'finance.journals.post')).toBe(true);
      expect(hasPermission(permissions, 'anything.at.all')).toBe(true);
    });

    it('returns true for module-level wildcard (sales.*)', () => {
      const permissions = ['sales.*'];

      expect(hasPermission(permissions, 'sales.orders.create')).toBe(true);
      expect(hasPermission(permissions, 'sales.customers.read')).toBe(true);
      expect(hasPermission(permissions, 'sales.invoices.delete')).toBe(true);
    });

    it('returns false for module-level wildcard with different module', () => {
      const permissions = ['sales.*'];

      expect(hasPermission(permissions, 'inventory.products.create')).toBe(false);
      expect(hasPermission(permissions, 'finance.journals.post')).toBe(false);
    });

    it('returns true for entity-level wildcard (sales.orders.*)', () => {
      const permissions = ['sales.orders.*'];

      expect(hasPermission(permissions, 'sales.orders.create')).toBe(true);
      expect(hasPermission(permissions, 'sales.orders.read')).toBe(true);
      expect(hasPermission(permissions, 'sales.orders.delete')).toBe(true);
    });

    it('returns false for entity-level wildcard with different entity', () => {
      const permissions = ['sales.orders.*'];

      expect(hasPermission(permissions, 'sales.customers.create')).toBe(false);
      expect(hasPermission(permissions, 'sales.invoices.read')).toBe(false);
    });

    it('returns true for *.read permission when checking read action', () => {
      const permissions = ['*.read'];

      expect(hasPermission(permissions, 'sales.orders.read')).toBe(true);
      expect(hasPermission(permissions, 'inventory.products.read')).toBe(true);
      expect(hasPermission(permissions, 'finance.accounts.read')).toBe(true);
    });

    it('returns false for *.read permission when checking non-read action', () => {
      const permissions = ['*.read'];

      expect(hasPermission(permissions, 'sales.orders.create')).toBe(false);
      expect(hasPermission(permissions, 'inventory.products.delete')).toBe(false);
    });

    it('handles empty permissions array', () => {
      const permissions: string[] = [];

      expect(hasPermission(permissions, 'sales.orders.create')).toBe(false);
    });

    it('handles multiple permissions with mixed wildcards', () => {
      const permissions = ['sales.*', 'inventory.read', 'finance.ar.*'];

      expect(hasPermission(permissions, 'sales.orders.create')).toBe(true);
      expect(hasPermission(permissions, 'inventory.read')).toBe(true);
      expect(hasPermission(permissions, 'finance.ar.read')).toBe(true);
      expect(hasPermission(permissions, 'finance.journals.post')).toBe(false);
    });

    it('treats a module read shorthand as read access to module entities', () => {
      expect(
        hasPermission(['inventory.read'], 'inventory.products.read')
      ).toBe(true);
      expect(
        hasPermission(['inventory.read'], 'inventory.products.update')
      ).toBe(false);
    });
  });

  describe('ROLE_PERMISSIONS', () => {
    it('defines OWNER with full access', () => {
      expect(ROLE_PERMISSIONS.OWNER).toContain('*');
    });

    it('defines VIEWER with read-only access', () => {
      expect(ROLE_PERMISSIONS.VIEWER).toContain('*.read');
    });

    it('defines SALES_REP with limited sales permissions', () => {
      const salesRep = ROLE_PERMISSIONS.SALES_REP;

      expect(salesRep).toContain('sales.customers.*');
      expect(salesRep).toContain('sales.orders.*');
      expect(salesRep).toContain('inventory.read');
    });

    it('defines ACCOUNTANT with finance permissions', () => {
      const accountant = ROLE_PERMISSIONS.ACCOUNTANT;

      expect(accountant).toContain('finance.*');
    });

    it('lets ACCOUNTANT read the customers and vendors that payments are recorded against', () => {
      const accountant = getEffectivePermissions('ACCOUNTANT');

      expect(hasPermission(accountant, 'sales.customers.read')).toBe(true);
      expect(hasPermission(accountant, 'purchasing.vendors.read')).toBe(true);
      expect(hasPermission(accountant, 'sales.customers.update')).toBe(false);
      expect(hasPermission(accountant, 'purchasing.vendors.update')).toBe(false);
    });

    it('lets ACCOUNTANT pick the products and warehouses of opening stock, but not change any stock', () => {
      const accountant = getEffectivePermissions('ACCOUNTANT');

      expect(hasPermission(accountant, 'finance.opening-balances.create')).toBe(true);
      expect(hasPermission(accountant, 'inventory.products.read')).toBe(true);
      expect(hasPermission(accountant, 'inventory.warehouses.read')).toBe(true);
      expect(hasPermission(accountant, 'inventory.products.update')).toBe(false);
      expect(hasPermission(accountant, 'inventory.adjustments.create')).toBe(false);
    });

    it.each([
      ['OWNER', { read: true, close: true, reopen: true }],
      ['ADMIN', { read: true, close: true, reopen: true }],
      ['ACCOUNTANT', { read: true, close: true, reopen: false }],
      ['VIEWER', { read: true, close: false, reopen: false }],
      ['SALES_MANAGER', { read: false, close: false, reopen: false }],
      ['SALES_REP', { read: false, close: false, reopen: false }],
      ['WAREHOUSE', { read: false, close: false, reopen: false }],
    ])('decides for %s who may close and reopen the books', (role, expected) => {
      const permissions = getEffectivePermissions(role);

      expect({
        read: hasPermission(permissions, 'finance.books.read'),
        close: hasPermission(permissions, 'finance.books.close'),
        reopen: hasPermission(permissions, 'settings.books.reopen'),
      }).toEqual(expected);
    });
  });

  it.each([
    ['OWNER', true],
    ['ADMIN', true],
    ['SALES_MANAGER', true],
    ['ACCOUNTANT', true],
    ['SALES_REP', false],
    ['WAREHOUSE', false],
    ['VIEWER', false],
  ])('decides for %s whether issued invoices may be credited', (role, expected) => {
    expect(hasPermission(getEffectivePermissions(role), 'sales.invoices.credit')).toBe(expected);
  });

  describe('getEffectivePermissions', () => {
    it('merges role and explicit user permissions without duplicates', () => {
      expect(
        getEffectivePermissions('VIEWER', [
          '*.read',
          'sales.orders.create',
          '',
        ])
      ).toEqual(['*.read', 'sales.orders.create']);
    });
  });
});
