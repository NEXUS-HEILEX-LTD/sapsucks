import { randomUUID } from 'node:crypto';
import { type NextRequest } from 'next/server';
import { getRefreshCookieName } from '@/core/auth/cookies';
import { verifyAccessToken } from '@/core/auth/jwt';
import { getEffectivePermissions } from '@/core/permissions';
import { db } from '@/shared/db/client';
import { type Context } from './trpc';

function getBearerToken(authorization: string | null): string | null {
  if (!authorization) return null;
  const match = /^Bearer ([^\s]+)$/.exec(authorization);
  return match?.[1] ?? null;
}

function getClientIp(req: NextRequest): string {
  if (process.env.TRUST_PROXY !== 'true') return 'unknown';

  const forwarded = req.headers.get('x-forwarded-for');
  return forwarded?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
}

function getRequestId(req: NextRequest): string {
  const provided = req.headers.get('x-request-id');
  if (provided && /^[A-Za-z0-9_-]{8,64}$/.test(provided)) return provided;
  return randomUUID();
}

export async function createContext(req: NextRequest): Promise<Context> {
  const context: Context = {
    user: null,
    clientIp: getClientIp(req),
    refreshToken: req.cookies.get(getRefreshCookieName())?.value ?? null,
    requestId: getRequestId(req),
    responseHeaders: new Headers(),
    userAgent: req.headers.get('user-agent'),
  };

  const token = getBearerToken(req.headers.get('authorization'));
  if (!token) return context;

  const payload = verifyAccessToken(token);
  if (!payload) return context;

  const liveSession = await db.refreshToken.findFirst({
    where: {
      userId: payload.sub,
      family: payload.sid,
      revokedAt: null,
      expiresAt: { gt: new Date() },
      user: { is: { isActive: true, deletedAt: null } },
    },
    select: {
      user: {
        select: {
          id: true,
          email: true,
          name: true,
          orgId: true,
          permissions: true,
          role: true,
          mustChangePassword: true,
        },
      },
    },
  });

  if (!liveSession) return context;

  const user = liveSession.user;
  context.user = {
    id: user.id,
    email: user.email,
    name: user.name,
    orgId: user.orgId,
    role: user.role,
    permissions: getEffectivePermissions(user.role, user.permissions),
    mustChangePassword: user.mustChangePassword,
  };

  return context;
}
