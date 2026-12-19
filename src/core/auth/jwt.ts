import { createHash, createHmac, randomBytes } from 'node:crypto';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { ConfigurationError } from '@/shared/errors';

const JWT_ALGORITHM = 'HS256' as const;
const JWT_ISSUER = 'sapsucks';
const JWT_AUDIENCE = 'sapsucks-web';
const MINIMUM_SECRET_LENGTH = 32;
const DEFAULT_ACCESS_TOKEN_TTL = '15m';

const KNOWN_UNSAFE_SECRETS = new Set([
  'development-secret-change-in-production',
  'change-this-in-production-to-a-long-random-string',
  'your-super-secret-jwt-key-change-in-production',
]);

export class AuthConfigurationError extends ConfigurationError {
  constructor(message: string) {
    super(message);
    this.name = 'AuthConfigurationError';
  }
}

export interface JwtPayload {
  sub: string;
  sid: string;
}

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();

  if (!secret) {
    throw new AuthConfigurationError('JWT_SECRET is required');
  }

  if (
    secret.length < MINIMUM_SECRET_LENGTH ||
    KNOWN_UNSAFE_SECRETS.has(secret)
  ) {
    throw new AuthConfigurationError(
      `JWT_SECRET must be at least ${MINIMUM_SECRET_LENGTH} characters and must not use an example value`
    );
  }

  return secret;
}

export function validateAuthConfiguration(): void {
  getJwtSecret();
}

export function signAccessToken(payload: JwtPayload): string {
  const expiresIn = (process.env.JWT_EXPIRES_IN ||
    DEFAULT_ACCESS_TOKEN_TTL) as SignOptions['expiresIn'];

  return jwt.sign(payload, getJwtSecret(), {
    algorithm: JWT_ALGORITHM,
    audience: JWT_AUDIENCE,
    issuer: JWT_ISSUER,
    expiresIn,
  });
}

export function verifyAccessToken(token: string): JwtPayload | null {
  if (!token) return null;

  // Resolve configuration outside the catch block so a server
  // misconfiguration fails closed as a server error, not as anonymous access.
  const secret = getJwtSecret();

  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: [JWT_ALGORITHM],
      audience: JWT_AUDIENCE,
      issuer: JWT_ISSUER,
    });

    if (
      typeof decoded !== 'object' ||
      typeof decoded.sub !== 'string' ||
      decoded.sub.length === 0 ||
      typeof decoded.sid !== 'string' ||
      decoded.sid.length === 0
    ) {
      return null;
    }

    return { sub: decoded.sub, sid: decoded.sid };
  } catch {
    return null;
  }
}

/** A digest only this server can make. The purpose keeps its different uses apart. */
export function keyedDigest(purpose: string, value: string): string {
  return createHmac('sha256', getJwtSecret())
    .update(`sapsucks:${purpose}\0${value}`)
    .digest('base64url');
}

export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function generateTokenFamily(): string {
  return randomBytes(18).toString('base64url');
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
