import { Prisma } from '@prisma/client';
import { describe, it, expect, vi } from 'vitest';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { TRPCError } from '@trpc/server';
import { DomainError } from '@/shared/domain';
import {
  createTRPCRouter,
  publicProcedure,
  authenticatedProcedure,
  protectedProcedure,
  permissionProcedure,
  createCallerFactory,
} from './trpc';

describe('tRPC setup', () => {
  describe('publicProcedure', () => {
    it('allows unauthenticated access', async () => {
      const router = createTRPCRouter({
        test: publicProcedure.query(() => 'hello'),
      });

      const createCaller = createCallerFactory(router);
      const caller = createCaller({ user: null });

      const result = await caller.test();
      expect(result).toBe('hello');
    });

    it('allows authenticated access', async () => {
      const router = createTRPCRouter({
        test: publicProcedure.query(() => 'hello'),
      });

      const createCaller = createCallerFactory(router);
      const caller = createCaller({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
          role: 'ADMIN',
          permissions: [],
        },
      });

      const result = await caller.test();
      expect(result).toBe('hello');
    });

    it.each(['BAD_REQUEST', 'CONFLICT', 'FORBIDDEN', 'NOT_FOUND'] as const)(
      'maps DomainError %s to a public tRPC error',
      async (code) => {
        const router = createTRPCRouter({
          test: publicProcedure.query(() => {
            throw new DomainError('Domain failure', code);
          }),
        });
        const caller = createCallerFactory(router)({ user: null });

        await expect(caller.test()).rejects.toMatchObject({
          code,
          message: 'Domain failure',
        });
      }
    );
  });

  describe('authenticatedProcedure', () => {
    it('allows a forced-rotation user into the narrow auth lifecycle', async () => {
      const router = createTRPCRouter({
        test: authenticatedProcedure.query(() => 'account-access'),
      });
      const caller = createCallerFactory(router)({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
          role: 'VIEWER',
          permissions: [],
          mustChangePassword: true,
        },
      });

      await expect(caller.test()).resolves.toBe('account-access');
    });
  });

  describe('protectedProcedure', () => {
    it('throws UNAUTHORIZED for unauthenticated access', async () => {
      const router = createTRPCRouter({
        test: protectedProcedure.query(() => 'protected'),
      });

      const createCaller = createCallerFactory(router);
      const caller = createCaller({ user: null });

      await expect(caller.test()).rejects.toThrow(TRPCError);
      await expect(caller.test()).rejects.toThrow('UNAUTHORIZED');
    });

    it('allows authenticated access', async () => {
      const router = createTRPCRouter({
        test: protectedProcedure.query(() => 'protected'),
      });

      const createCaller = createCallerFactory(router);
      const caller = createCaller({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
          role: 'ADMIN',
          permissions: [],
        },
      });

      const result = await caller.test();
      expect(result).toBe('protected');
    });

    it('provides user in context', async () => {
      const router = createTRPCRouter({
        test: protectedProcedure.query(({ ctx }) => ctx.user.email),
      });

      const createCaller = createCallerFactory(router);
      const caller = createCaller({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
          role: 'ADMIN',
          permissions: [],
        },
      });

      const result = await caller.test();
      expect(result).toBe('test@example.com');
    });

    it('blocks a forced-rotation user from protected ERP access', async () => {
      const router = createTRPCRouter({
        test: protectedProcedure.query(() => 'should-not-run'),
      });
      const caller = createCallerFactory(router)({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
          role: 'OWNER',
          permissions: ['*'],
          mustChangePassword: true,
        },
      });

      await expect(caller.test()).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: 'Password change required before accessing this resource',
      });
    });
  });

  describe('createTRPCRouter', () => {
    it('creates a router with nested routes', async () => {
      const nestedRouter = createTRPCRouter({
        greet: publicProcedure.query(() => 'hello'),
      });

      const mainRouter = createTRPCRouter({
        nested: nestedRouter,
      });

      const createCaller = createCallerFactory(mainRouter);
      const caller = createCaller({ user: null });

      const result = await caller.nested.greet();
      expect(result).toBe('hello');
    });
  });

  describe('permissionProcedure', () => {
    it('allows a caller with the required permission', async () => {
      const router = createTRPCRouter({
        test: permissionProcedure('sales.orders.create').query(() => 'allowed'),
      });
      const caller = createCallerFactory(router)({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
          role: 'SALES_REP',
          permissions: ['sales.orders.*'],
        },
      });

      await expect(caller.test()).resolves.toBe('allowed');
    });

    it('returns FORBIDDEN when an authenticated caller lacks permission', async () => {
      const router = createTRPCRouter({
        test: permissionProcedure('finance.journals.post').mutation(
          () => 'should-not-run'
        ),
      });
      const caller = createCallerFactory(router)({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
          role: 'VIEWER',
          permissions: ['*.read'],
        },
      });

      await expect(caller.test()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('blocks forced rotation before evaluating otherwise sufficient permissions', async () => {
      const router = createTRPCRouter({
        test: permissionProcedure('sales.orders.create').query(
          () => 'should-not-run'
        ),
      });
      const caller = createCallerFactory(router)({
        user: {
          id: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
          role: 'OWNER',
          permissions: ['*'],
          mustChangePassword: true,
        },
      });

      await expect(caller.test()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });
  });

  describe('database constraint errors', () => {
    const prismaError = (code: string, meta?: Record<string, unknown>) =>
      new Prisma.PrismaClientKnownRequestError('constraint', { code, clientVersion: '5.22.0', meta });

    it.each([
      [prismaError('P2002', { target: ['org_id', 'sku'] }), 'CONFLICT', 'A record with this SKU already exists'],
      [prismaError('P2002', { target: ['org_id', 'bill_number'] }), 'CONFLICT', 'A record with this bill number already exists'],
      [prismaError('P2002', { target: 'inv_warehouses_org_id_code_key' }), 'CONFLICT', 'A record with these values already exists'],
      [prismaError('P2025'), 'NOT_FOUND', 'Record not found'],
      [prismaError('P2034'), 'CONFLICT', 'The data changed while this was being saved; nothing was saved. Please try again.'],
      // The same failure in a raw query.
      [prismaError('P2010', { code: '40001' }), 'CONFLICT', 'The data changed while this was being saved; nothing was saved. Please try again.'],
    ])('reports %s as a client error', async (error, code, message) => {
      const router = createTRPCRouter({
        failing: publicProcedure.mutation(() => { throw error; }),
      });

      await expect(createCallerFactory(router)({ user: null }).failing()).rejects.toMatchObject({ code, message });
    });

    it.each([prismaError('P2003'), prismaError('P2010', { code: '42601' })])('still reports %s as an internal error', async (error) => {
      const router = createTRPCRouter({
        failing: publicProcedure.mutation(() => { throw error; }),
      });

      await expect(createCallerFactory(router)({ user: null }).failing()).rejects.toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
      });
    });
  });

  describe('internal error responses', () => {
    const detail = 'Invalid `prisma.invProduct.delete()` invocation: Foreign key constraint violated: `inv_stock_product_id_fkey (index)`';
    const router = createTRPCRouter({
      failing: publicProcedure.mutation(() => { throw new Error(detail); }),
    });
    const respond = async () => {
      const response = await fetchRequestHandler({
        endpoint: '/api/trpc',
        router,
        createContext: () => ({ user: null, requestId: 'request-12345678' }),
        req: new Request('http://localhost/api/trpc/failing', {
          method: 'POST',
          body: '{}',
          headers: { 'content-type': 'application/json' },
        }),
      });
      const body = await response.json();
      return { status: response.status, raw: JSON.stringify(body), error: body.error.json ?? body.error };
    };

    it('hides internal details from production clients and gives them the request id instead', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      try {
        const { status, raw, error } = await respond();
        expect(status).toBe(500);
        expect(error.message).toBe('Internal server error');
        expect(error.data.requestId).toBe('request-12345678');
        expect(raw).not.toContain('prisma');
        expect(raw).not.toContain('inv_stock_product_id_fkey');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('keeps the full message outside production', async () => {
      const { error } = await respond();
      expect(error.message).toBe(detail);
    });
  });
});
