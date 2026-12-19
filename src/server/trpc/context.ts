import { type NextRequest } from 'next/server';
import { getDeviceCookieName, getRefreshCookieName } from '@/core/auth/cookies';
import { verifyAccessToken } from '@/core/auth/jwt';
import { requestIdFor } from '@/core/logging/request-id';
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

export async function createContext(
  req: NextRequest,
  requestId: string = requestIdFor(req)
): Promise<Context> {
  const context: Context = {
    user: null,
    clientIp: getClientIp(req),
    deviceToken: req.cookies.get(getDeviceCookieName())?.value ?? null,
    refreshToken: req.cookies.get(getRefreshCookieName())?.value ?? null,
    requestId,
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
      // Closing an organization revokes its sessions; this also covers a sign-in at that moment.
      user: { is: { isActive: true, deletedAt: null, org: { is: { closedAt: null } } } },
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
