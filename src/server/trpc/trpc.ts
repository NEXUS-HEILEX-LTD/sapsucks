import { Prisma } from '@prisma/client';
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
  /** Names the accounts this browser has signed in to before; see known-device.ts. */
  deviceToken?: string | null;
  refreshToken?: string | null;
  requestId?: string;
  responseHeaders?: Headers;
  userAgent?: string | null;
}

const t = initTRPC.context<Context>().create({
  transformer: superjson,
  errorFormatter({ shape, error, ctx }) {
    // An unexpected error's message is the raw cause (for example a Prisma invocation naming
    // tables, columns and constraints). Production clients get a generic message and the request
    // id to quote instead; the full error is logged under that id by the tRPC route.
    if (error.code === 'INTERNAL_SERVER_ERROR' && process.env.NODE_ENV === 'production') {
      const data = { ...shape.data, requestId: ctx?.requestId, zodError: null };
      delete data.stack;
      return { ...shape, message: 'Internal server error', data };
    }
    return {
      ...shape,
      data: {
        ...shape.data,
        requestId: ctx?.requestId,
        zodError:
          error.cause instanceof ZodError ? error.cause.flatten() : null,
      },
    };
  },
});

export const createCallerFactory = t.createCallerFactory;
export const createTRPCRouter = t.router;

/** "A record with this SKU already exists" from a unique-constraint violation's target columns. */
export function uniqueViolationMessage(error: Prisma.PrismaClientKnownRequestError): string {
  const target = error.meta?.target;
  const columns = (Array.isArray(target) ? target.map(String) : typeof target === 'string' ? [target] : [])
    .filter((column) => !['org_id', 'orgId'].includes(column) && !column.endsWith('_key'))
    .map((column) => (column === 'sku' ? 'SKU' : column.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()));
  return columns.length
    ? `A record with this ${columns.join(' and ')} already exists`
    : 'A record with these values already exists';
}

/** Raw queries report a serialization failure under PostgreSQL's own code, not Prisma's P2034. */
function isSerializationFailure(error: Prisma.PrismaClientKnownRequestError): boolean {
  return error.code === 'P2034' || (error.code === 'P2010' && error.meta?.code === '40001');
}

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

  // Constraint errors the services do not handle themselves are client errors, not 500s.
  if (!result.ok && result.error.cause instanceof Prisma.PrismaClientKnownRequestError) {
    const error = result.error.cause;
    if (error.code === 'P2002') {
      throw new TRPCError({ code: 'CONFLICT', message: uniqueViolationMessage(error), cause: error });
    }
    if (error.code === 'P2025') {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Record not found', cause: error });
    }
    // A serializable transaction lost a race with a concurrent change: nothing was saved, and
    // trying again is safe.
    if (isSerializationFailure(error)) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'The data changed while this was being saved; nothing was saved. Please try again.',
        cause: error,
      });
    }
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
