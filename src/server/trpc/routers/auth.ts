import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import {
  createTRPCRouter,
  publicProcedure,
  protectedProcedure,
} from '../trpc';
import { AuthService, AuthError } from '@/core/auth/service';

const authService = new AuthService();

export const authRouter = createTRPCRouter({
  register: publicProcedure
    .input(
      z.object({
        email: z.string().email('Invalid email format'),
        password: z.string().min(8, 'Password must be at least 8 characters'),
        name: z.string().min(1, 'Name is required'),
        orgName: z.string().min(1, 'Organization name is required'),
      })
    )
    .mutation(async ({ input }) => {
      try {
        return await authService.register(input);
      } catch (error) {
        if (error instanceof AuthError) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: error.message,
          });
        }
        throw error;
      }
    }),

  login: publicProcedure
    .input(
      z.object({
        email: z.string().email('Invalid email format'),
        password: z.string().min(1, 'Password is required'),
      })
    )
    .mutation(async ({ input }) => {
      try {
        return await authService.login(input);
      } catch (error) {
        if (error instanceof AuthError) {
          throw new TRPCError({
            code: 'UNAUTHORIZED',
            message: error.message,
          });
        }
        throw error;
      }
    }),

  refresh: publicProcedure
    .input(
      z.object({
        refreshToken: z.string().min(1, 'Refresh token is required'),
      })
    )
    .mutation(async ({ input }) => {
      try {
        return await authService.refreshTokens(input.refreshToken);
      } catch (error) {
        if (error instanceof AuthError) {
          throw new TRPCError({
            code: 'UNAUTHORIZED',
            message: error.message,
          });
        }
        throw error;
      }
    }),

  logout: protectedProcedure
    .input(
      z.object({
        refreshToken: z.string().min(1, 'Refresh token is required'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await authService.logout(ctx.user.id, input.refreshToken);
      return { success: true };
    }),

  logoutAll: protectedProcedure.mutation(async ({ ctx }) => {
    await authService.logoutAll(ctx.user.id);
    return { success: true };
  }),

  me: protectedProcedure.query(({ ctx }) => {
    return {
      id: ctx.user.id,
      email: ctx.user.email,
      orgId: ctx.user.orgId,
      role: ctx.user.role,
      permissions: ctx.user.permissions,
    };
  }),
});
