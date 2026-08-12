import { describe, it, expect } from 'vitest';
import { TRPCError } from '@trpc/server';
import {
  createTRPCRouter,
  publicProcedure,
  protectedProcedure,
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
});
