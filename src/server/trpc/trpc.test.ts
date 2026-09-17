import { describe, it, expect } from 'vitest';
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
});
