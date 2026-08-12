import { type NextRequest } from 'next/server';
import { verifyAccessToken } from '@/core/auth/jwt';
import { type Context } from './trpc';

export async function createContext(req: NextRequest): Promise<Context> {
  // Get token from Authorization header
  const authHeader = req.headers.get('authorization');
  const token = authHeader?.replace('Bearer ', '');

  if (!token) {
    return { user: null };
  }

  // Verify token and extract user
  const payload = verifyAccessToken(token);

  if (!payload) {
    return { user: null };
  }

  return {
    user: {
      id: payload.sub,
      email: payload.email,
      orgId: payload.orgId,
      role: payload.role,
      permissions: payload.permissions,
    },
  };
}
