import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import {
  clearRefreshCookie,
  createDeviceCookie,
  createRefreshCookie,
} from '@/core/auth/cookies';
import { normalizeEmail } from '@/core/auth/email';
import { isKnownDevice, rememberDevice } from '@/core/auth/known-device';
import { registrationMode } from '@/core/auth/registration-mode';
import {
  AuthService,
  AuthError,
  type AuthSessionResult,
} from '@/core/auth/service';
import {
  PASSWORD_MAX_LENGTH,
  passwordStrengthError,
} from '@/core/auth/password';
import { db } from '@/shared/db/client';
import {
  organizationFiscalYearStartMonth,
  organizationTimeZone,
  settingsObject,
} from '@/shared/business-date';
import {
  defaultPriceListIdFor,
  defaultTaxRate,
  defaultWarehouseIdFor,
} from '@/shared/db/organization-defaults';
import type { RateLimitPolicy } from '@/core/security/rate-limit';
import { enforceRateLimit } from '../rate-limit';
import {
  authenticatedProcedure,
  createTRPCRouter,
  publicProcedure,
  protectedProcedure,
  type Context,
} from '../trpc';

const authService = new AuthService();

const LOGIN_POLICY: RateLimitPolicy = { limit: 10, windowMs: 15 * 60_000 };
const REGISTER_POLICY: RateLimitPolicy = { limit: 5, windowMs: 60 * 60_000 };
const INVITE_POLICY: RateLimitPolicy = { limit: 10, windowMs: 15 * 60_000 };
const REFRESH_POLICY: RateLimitPolicy = { limit: 30, windowMs: 5 * 60_000 };
const OWNER_RECOVERY_POLICY: RateLimitPolicy = {
  limit: 5,
  windowMs: 30 * 60_000,
};
const OWNER_RECOVERY_ROTATION_POLICY: RateLimitPolicy = {
  limit: 5,
  windowMs: 30 * 60_000,
};
const CHANGE_PASSWORD_POLICY: RateLimitPolicy = {
  limit: 10,
  windowMs: 15 * 60_000,
};

const strongPasswordSchema = z.string().superRefine((password, ctx) => {
  const message = passwordStrengthError(password);
  if (message) ctx.addIssue({ code: 'custom', message });
});

function setDeviceCookie(ctx: Context, email: string): void {
  const device = rememberDevice(ctx.deviceToken, email);
  ctx.responseHeaders?.append(
    'set-cookie',
    createDeviceCookie(device.token, device.expiresAt)
  );
}

function setSessionCookie(ctx: Context, session: AuthSessionResult): void {
  ctx.responseHeaders?.append(
    'set-cookie',
    createRefreshCookie(session.refreshToken, session.refreshTokenExpiresAt)
  );
  setDeviceCookie(ctx, session.user.email);
}

function clearSessionCookie(ctx: Context): void {
  ctx.responseHeaders?.append('set-cookie', clearRefreshCookie());
}

function publicSessionResult(session: AuthSessionResult) {
  return {
    user: session.user,
    accessToken: session.accessToken,
  };
}

function authError(error: AuthError, registration = false): TRPCError {
  if (registration && error.code === 'EMAIL_EXISTS') {
    return new TRPCError({ code: 'CONFLICT', message: error.message });
  }

  if (
    error.code === 'INVALID_INVITE' ||
    error.code === 'ORGANIZATION_CLOSED' ||
    error.code === 'REGISTRATION_CLOSED'
  ) {
    return new TRPCError({ code: 'FORBIDDEN', message: error.message });
  }

  if (
    error.code === 'INVALID_CURRENT_PASSWORD' ||
    error.code === 'PASSWORD_REUSE' ||
    error.code === 'WEAK_PASSWORD'
  ) {
    return new TRPCError({ code: 'BAD_REQUEST', message: error.message });
  }

  if (error.code === 'OWNER_RECOVERY_UNAVAILABLE') {
    return new TRPCError({ code: 'CONFLICT', message: error.message });
  }

  return new TRPCError({
    code: 'UNAUTHORIZED',
    message:
      error.code === 'INVALID_CREDENTIALS'
        ? 'Invalid email or password'
        : error.code === 'INVALID_RECOVERY_CODE'
          ? 'Invalid email or recovery code'
        : 'Invalid session',
  });
}

export const authRouter = createTRPCRouter({
  register: publicProcedure
    .input(
      z.object({
        email: z.string().trim().email('Invalid email format').max(254),
        password: strongPasswordSchema,
        name: z.string().trim().min(1, 'Name is required').max(120),
        orgName: z
          .string()
          .trim()
          .min(1, 'Organization name is required')
          .max(120),
        inviteCode: z.string().trim().max(128).optional(),
        // The browser's. Whatever it sends must not get in the way of signing up.
        timezone: z.string().optional().catch(undefined),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (registrationMode() === 'open') {
        enforceRateLimit(
          ctx,
          'register',
          REGISTER_POLICY,
          normalizeEmail(input.email)
        );
      }
      try {
        const registration = await authService.register(input);
        setSessionCookie(ctx, registration);
        return {
          ...publicSessionResult(registration),
          recoveryCode: registration.recoveryCode,
        };
      } catch (error) {
        if (!(error instanceof AuthError)) throw error;
        // Wrong codes are counted per client, because whoever tries codes can make up an address
        // for each. Like wrong recovery codes, they never hold up a valid one.
        if (error.code === 'INVALID_INVITE') {
          enforceRateLimit(ctx, 'register-invite', INVITE_POLICY);
        }
        throw authError(error, true);
      }
    }),

  recoverOwner: publicProcedure
    .input(
      z
        .object({
          email: z.string().trim().email('Invalid email format').max(254),
          recoveryCode: z
            .string()
            .trim()
            .min(32, 'Recovery code is required')
            .max(128, 'Recovery code is invalid'),
          newPassword: strongPasswordSchema,
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      const email = normalizeEmail(input.email);
      try {
        const result = await authService.recoverOwner({
          ...input,
          ipAddress: ctx.clientIp,
          userAgent: ctx.userAgent,
        });
        clearSessionCookie(ctx);
        // The owner signs in next, which strangers must not be able to prevent.
        setDeviceCookie(ctx, email);
        return {
          success: true,
          requiresLogin: true,
          recoveryCode: result.recoveryCode,
        };
      } catch (error) {
        if (!(error instanceof AuthError)) throw error;
        // Only wrong codes count, and they never hold up the right one. The code is far too long
        // to guess, but a stranger could use up the attempts of the owner who has it.
        if (error.code === 'INVALID_RECOVERY_CODE') {
          enforceRateLimit(ctx, 'owner-recovery', OWNER_RECOVERY_POLICY, email);
        }
        throw authError(error);
      }
    }),

  login: publicProcedure
    .input(
      z.object({
        email: z.string().trim().email('Invalid email format').max(254),
        password: z.string().min(1, 'Password is required').max(128),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const email = normalizeEmail(input.email);
      const scope = isKnownDevice(ctx.deviceToken, email) ? 'login-known-device' : 'login';
      enforceRateLimit(ctx, scope, LOGIN_POLICY, email);
      try {
        const session = await authService.login(input);
        setSessionCookie(ctx, session);
        return publicSessionResult(session);
      } catch (error) {
        if (error instanceof AuthError) throw authError(error);
        throw error;
      }
    }),

  refresh: publicProcedure.mutation(async ({ ctx }) => {
    if (!ctx.refreshToken) {
      clearSessionCookie(ctx);
      throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid session' });
    }
    enforceRateLimit(ctx, 'refresh', REFRESH_POLICY, ctx.refreshToken);

    try {
      const session = await authService.refreshTokens(ctx.refreshToken);
      setSessionCookie(ctx, session);
      return publicSessionResult(session);
    } catch (error) {
      clearSessionCookie(ctx);
      if (error instanceof AuthError) throw authError(error);
      throw error;
    }
  }),

  logout: publicProcedure.mutation(async ({ ctx }) => {
    try {
      await authService.logoutByRefreshToken(ctx.refreshToken ?? null);
      return { success: true };
    } finally {
      clearSessionCookie(ctx);
    }
  }),

  logoutAll: publicProcedure.mutation(async ({ ctx }) => {
    try {
      await authService.logoutAllByRefreshToken(ctx.refreshToken ?? null);
      return { success: true };
    } finally {
      clearSessionCookie(ctx);
    }
  }),

  changePassword: authenticatedProcedure
    .input(
      z
        .object({
          currentPassword: z
            .string()
            .min(1, 'Current password is required')
            .max(PASSWORD_MAX_LENGTH),
          newPassword: strongPasswordSchema,
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      enforceRateLimit(
        ctx,
        'change-password',
        CHANGE_PASSWORD_POLICY,
        ctx.user.id
      );
      try {
        await authService.changePassword(ctx.user.id, input);
        clearSessionCookie(ctx);
        return { success: true, requiresLogin: true };
      } catch (error) {
        if (error instanceof AuthError) throw authError(error);
        throw error;
      }
    }),

  rotateOwnerRecoveryCode: authenticatedProcedure
    .input(
      z
        .object({
          currentPassword: z
            .string()
            .min(1, 'Current password is required')
            .max(PASSWORD_MAX_LENGTH),
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.role !== 'OWNER') {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the organization owner can manage its recovery code',
        });
      }
      enforceRateLimit(
        ctx,
        'owner-recovery-rotation',
        OWNER_RECOVERY_ROTATION_POLICY,
        ctx.user.id
      );
      try {
        return await authService.rotateOwnerRecoveryCode(ctx.user.id, {
          currentPassword: input.currentPassword,
          ipAddress: ctx.clientIp,
          userAgent: ctx.userAgent,
        });
      } catch (error) {
        if (error instanceof AuthError) throw authError(error);
        throw error;
      }
    }),

  me: authenticatedProcedure.query(({ ctx }) => ({
    id: ctx.user.id,
    email: ctx.user.email,
    name: ctx.user.name ?? '',
    orgId: ctx.user.orgId,
    role: ctx.user.role,
    permissions: ctx.user.permissions,
    mustChangePassword: ctx.user.mustChangePassword === true,
  })),

  preferences: protectedProcedure.query(async ({ ctx }) => {
    const organization = await db.organization.findUnique({
      where: { id: ctx.user.orgId },
      select: { settings: true },
    });
    const settings = settingsObject(organization?.settings);
    return {
      currency: typeof settings.currency === 'string' ? settings.currency.toUpperCase() : 'USD',
      locale: typeof settings.locale === 'string' ? settings.locale : 'en-US',
      timezone: organizationTimeZone(organization?.settings),
      fiscalYearStartMonth: organizationFiscalYearStartMonth(organization?.settings),
      taxRate: defaultTaxRate(organization?.settings).toNumber(),
      defaultWarehouseId: await defaultWarehouseIdFor(db, ctx.user.orgId, organization?.settings ?? null),
      defaultPriceListId: await defaultPriceListIdFor(db, ctx.user.orgId, organization?.settings ?? null),
    };
  }),
});
