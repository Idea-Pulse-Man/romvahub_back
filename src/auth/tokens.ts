import { createHash, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../env.js';
import { UnauthorizedError } from '../http/errors.js';
import type { UserRole } from './auth.schemas.js';
import type { AreaLevel } from './access.js';

const ISSUER = 'remote-ops-backend';
const AUDIENCE = 'remote-ops-app';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  /** The account's level in each area (see `access.ts`). */
  remote: AreaLevel;
  upwork: AreaLevel;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.ACCESS_TOKEN_TTL as jwt.SignOptions['expiresIn'],
    issuer: ISSUER,
    audience: AUDIENCE,
  });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      issuer: ISSUER,
      audience: AUDIENCE,
    });

    if (typeof decoded === 'string' || typeof decoded.sub !== 'string') {
      throw new UnauthorizedError('Malformed access token.');
    }
    // A token minted before roles existed carries none. Reading that as `user`
    // rather than rejecting it keeps sessions alive across the deploy, and the
    // safe default is the one with fewer screens.
    const claims = decoded as jwt.JwtPayload;
    const role = claims.role === 'admin' ? 'admin' : 'user';
    const level = (value: unknown): AreaLevel | null =>
      value === 'none' || value === 'user' || value === 'admin' ? value : null;
    return {
      sub: decoded.sub,
      email: String(claims.email ?? ''),
      role,
      // A token from before the Upwork area: a Remote account, nothing of Upwork.
      remote: level(claims.remote) ?? role,
      upwork: level(claims.upwork) ?? 'none',
    };
  } catch (error) {
    if (error instanceof UnauthorizedError) throw error;
    if (error instanceof jwt.TokenExpiredError) {
      throw new UnauthorizedError('Access token expired.');
    }
    throw new UnauthorizedError('Invalid access token.');
  }
}

/**
 * Refresh tokens are opaque random strings, not JWTs — they are looked up in
 * the database on every use so they can be revoked, which a self-contained
 * token cannot be. Only the SHA-256 digest is stored, so a database leak does
 * not hand over usable tokens.
 */
export function createRefreshToken(): { token: string; tokenHash: string; expiresAt: Date } {
  const token = randomBytes(48).toString('base64url');
  const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  return { token, tokenHash: hashRefreshToken(token), expiresAt };
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
