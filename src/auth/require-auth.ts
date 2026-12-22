import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ForbiddenError, UnauthorizedError } from '../http/errors.js';
import type { UserRole } from './auth.schemas.js';
import { ACCESS_COOKIE } from './cookies.js';
import { verifyAccessToken } from './tokens.js';
import { assertTokenRoute, isProfileToken, resolveProfileToken } from './profile-tokens.js';
import { assertUpworkTokenRoute, isBetauUpload, isUpworkToken, resolveUpworkToken } from '../upwork/upwork-tokens.js';
import { prisma } from '../prisma.js';
import { atLeast, openWithoutRemote, type Area, type AreaLevel } from './access.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by `requireAuth`; every route below it can rely on this existing. */
      user?: {
        id: string;
        email: string;
        role: UserRole;
        /** The account's level in each business area (`access.ts`). */
        remote: AreaLevel;
        upwork: AreaLevel;
        /** Signed in with a Profile token (the extension, the agent): it acts as this Profile only. */
        profileId?: string;
        tokenId?: string;
        /** Signed in with an Upwork token (betaU): it saves this user's Upwork jobs only. */
        upworkTokenId?: string;
      };
    }
  }
}

/**
 * Reads the access token from the httpOnly cookie, falling back to a Bearer
 * header so that curl and the Swagger UI "Try it out" button remain usable.
 */
function extractToken(req: Request): string | null {
  const cookieToken = req.cookies?.[ACCESS_COOKIE];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) return cookieToken;

  const header = req.get('authorization');
  if (header?.startsWith('Bearer ')) return header.slice('Bearer '.length).trim() || null;

  return null;
}

export const requireAuth: RequestHandler = (req: Request, _res: Response, next: NextFunction) => {
  // A Profile token first, before any cookie: the extension and the agent send
  // `Authorization: Bearer rmv_…`, and act as its Profile whoever is signed in.
  const header = req.get('authorization');
  const bearer = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  if (bearer && isProfileToken(bearer)) {
    resolveProfileToken(bearer)
      .then((identity) => {
        assertTokenRoute(req, identity.profileId);
        req.user = {
          id: identity.userId,
          email: identity.email,
          role: 'user',
          remote: 'user',
          upwork: 'none',
          profileId: identity.profileId,
          tokenId: identity.tokenId,
        };
        next();
      })
      .catch(next);
    return;
  }

  // An Upwork token (betaU), before any cookie too: User level in Upwork, whatever its account is,
  // except an Upwork Admin's token uploading betaU (upload.bat), which is Admin for that one route.
  if (bearer && isUpworkToken(bearer)) {
    resolveUpworkToken(bearer)
      .then((identity) => {
        assertUpworkTokenRoute(req, identity.upwork);
        req.user = {
          id: identity.userId,
          email: identity.email,
          role: 'user',
          remote: 'none',
          upwork: isBetauUpload(req) ? 'admin' : 'user',
          upworkTokenId: identity.tokenId,
        };
        next();
      })
      .catch(next);
    return;
  }

  const token = extractToken(req);
  if (!token) {
    next(new UnauthorizedError('Authentication required.'));
    return;
  }

  const payload = verifyAccessToken(token);
  req.user = { id: payload.sub, email: payload.email, role: payload.role, remote: payload.remote, upwork: payload.upwork };
  // No Remote access (an Upwork-only account, or a sign-up still waiting): the
  // Remote API is closed to it, whatever the route's own checks would say.
  if (payload.remote === 'none' && !openWithoutRemote(req.originalUrl)) {
    next(new ForbiddenError('This account has no Remote access.'));
    return;
  }
  next();
};

/**
 * An area's routes: the account must have at least `level` in `area`. Mount
 * below `requireAuth`. A Profile token is a Remote key and opens nothing else.
 */
export function requireArea(area: Area, level: AreaLevel = 'user'): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) {
      next(new UnauthorizedError('Authentication required.'));
      return;
    }
    if (!atLeast(req.user[area], level)) {
      const name = area === 'upwork' ? 'Upwork' : 'Remote';
      next(new ForbiddenError(level === 'admin' ? `This action is restricted to ${name} administrators.` : `This account has no ${name} access.`));
      return;
    }
    next();
  };
}

/**
 * Super Admin-only routes (the Profile tokens). Read from the database on
 * every call rather than from the access token, so taking the flag away takes
 * effect at once. Mount below `requireAuth`.
 */
export const requireSuperAdmin: RequestHandler = (req: Request, _res: Response, next: NextFunction) => {
  if (!req.user || req.user.profileId) {
    next(new UnauthorizedError('Authentication required.'));
    return;
  }
  prisma.user
    .findUnique({ where: { id: req.user.id }, select: { superAdmin: true, status: true } })
    .then((user) => {
      if (!user?.superAdmin || user.status !== 'ACTIVE') {
        next(new ForbiddenError('This action is restricted to the Super Admin.'));
        return;
      }
      next();
    })
    .catch(next);
};

/**
 * Admin-only routes. Mount below `requireAuth`, which is what puts the role on
 * the request — on its own this answers 401 rather than 403, because an
 * unauthenticated caller has no role to be forbidden by.
 */
export const requireAdmin: RequestHandler = (req: Request, _res: Response, next: NextFunction) => {
  if (!req.user) {
    next(new UnauthorizedError('Authentication required.'));
    return;
  }
  if (req.user.role !== 'admin') {
    next(new ForbiddenError('This action is restricted to administrators.'));
    return;
  }
  next();
};

/**
 * Narrows `req.user` for handlers mounted behind `requireAuth`. Throwing rather
 * than asserting keeps a routing mistake from silently leaking another user's
 * rows.
 */
export function currentUserId(req: Request): string {
  if (!req.user) throw new UnauthorizedError('Authentication required.');
  return req.user.id;
}

/** The same narrowing, for a handler that varies by role rather than refusing. */
export function currentUserRole(req: Request): UserRole {
  if (!req.user) throw new UnauthorizedError('Authentication required.');
  return req.user.role;
}
