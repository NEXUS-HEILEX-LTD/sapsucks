import { initTRPC, TRPCError } from '@trpc/server';
import superjson from 'superjson';
import { ZodError } from 'zod';
import { getEffectivePermissions, hasPermission } from '@/core/permissions';
import { DomainError } from '@/shared/domain';

export interface Context {
  user: {
    id: string;
    email: string;
    name?: string;
    orgId: string;
    role: string;
    permissions: string[];
    mustChangePassword?: boolean;
  } | null;
  clientIp?: string;
  refreshToken?: string | null;
  requestId?: string;
  responseHeaders?: Headers;
  userAgent?: string | null;
}

const t = initTRPC.context<Context>().create({
  transformer: superjson,
  errorFormatter({ shape, error }) {
    return {
      ...shape,
      data: {
        ...shape.data,
        zodError:
          error.cause instanceof ZodError ? error.cause.flatten() : null,
      },
    };
  },
});

export const createCallerFactory = t.createCallerFactory;
export const createTRPCRouter = t.router;

const domainErrorMiddleware = t.middleware(async ({ next }) => {
  const result = await next();

  if (!result.ok && result.error.cause instanceof DomainError) {
    const error = result.error.cause;
    throw new TRPCError({
      code: error.code,
      message: error.message,
      cause: error,
    });
  }

  return result;
});

const baseProcedure = t.procedure.use(domainErrorMiddleware);

// Public procedure - no auth required
export const publicProcedure = baseProcedure;

// Authenticated procedure - permits the narrow account-recovery lifecycle.
export const authenticatedProcedure = baseProcedure.use(({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: 'UNAUTHORIZED' });
  }
  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

// Protected procedure - requires auth and a fully initialized credential.
export const protectedProcedure = authenticatedProcedure.use(({ ctx, next }) => {
  if (ctx.user.mustChangePassword) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Password change required before accessing this resource',
    });
  }
  return next({ ctx });
});

/** Allows a caller holding any one of the listed permissions. */
export function anyPermissionProcedure(requiredPermissions: string[]) {
  return protectedProcedure.use(({ ctx, next }) => {
    const effectivePermissions = getEffectivePermissions(ctx.user.role, ctx.user.permissions);
    if (!requiredPermissions.some((permission) => hasPermission(effectivePermissions, permission))) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Insufficient permissions',
      });
    }

    return next({ ctx });
  });
}

export function permissionProcedure(requiredPermission: string) {
  return protectedProcedure.use(({ ctx, next }) => {
    const effectivePermissions = getEffectivePermissions(ctx.user.role, ctx.user.permissions);
    if (!hasPermission(effectivePermissions, requiredPermission)) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Insufficient permissions',
      });
    }

    return next({ ctx });
  });
}
