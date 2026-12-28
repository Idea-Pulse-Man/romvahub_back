import { z } from 'zod';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { prisma } from '../prisma.js';
import { ForbiddenError, UnauthorizedError } from '../http/errors.js';
import { accessOf, type AccessRow, type Area } from './access.js';

/**
 * Page access (user, 2026-12-20): pages still being built are hidden from every account until an admin turns
 * them on for it on the Users page (`users.pageAccess`). A new page: add it here and in the website's
 * `lib/pages.ts`; its routes take `requirePage(key)`.
 *
 * Who may turn a page on or off for an account: the Super Admin, or an admin of the page's area. Admins of the
 * page's area (and the Super Admin) always have it (user, 2026-12-20): it is turned on for that area's Users only.
 */
export const PAGES = [
  { key: 'htmlStyle', label: 'HTML Style', where: 'A job’s HTML Style tab, the HTML prompts, Brand styles and Compose (Upwork)', area: 'upwork' },
] as const satisfies ReadonlyArray<{ key: string; label: string; where: string; area: Area }>;

export type PageKey = (typeof PAGES)[number]['key'];
export const PAGE_KEYS = PAGES.map((page) => page.key) as [PageKey, ...PageKey[]];
export const PageKeySchema = z.enum(PAGE_KEYS);

export function pageArea(key: PageKey): Area {
  return PAGES.find((page) => page.key === key)!.area;
}

/** The known pages in a stored list (a page taken out of `PAGES` drops out). */
export function pagesOf(row: { pageAccess?: string[] | null }): PageKey[] {
  const stored = new Set(row.pageAccess ?? []);
  return PAGE_KEYS.filter((key) => stored.has(key));
}

/** The pages this account sees: the ones turned on for it, and every page of an area it is Admin of. */
export function effectivePages(row: AccessRow & { pageAccess?: string[] | null }): PageKey[] {
  const stored = pagesOf(row);
  const access = accessOf(row);
  return PAGE_KEYS.filter((key) => stored.includes(key) || access[pageArea(key)] === 'admin');
}

/** Whether this account has the page now, read from the database. */
export async function seesPage(userId: string, key: PageKey): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { pageAccess: true, role: true, remoteAccess: true, upworkRole: true, superAdmin: true },
  });
  return Boolean(user && effectivePages(user).includes(key));
}

/**
 * A page's routes: the account must have the page turned on. Read from the database on every call, so an admin's
 * change counts at once. Mount below `requireAuth`.
 */
export function requirePage(key: PageKey): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      next(new UnauthorizedError('Authentication required.'));
      return;
    }
    seesPage(req.user.id, key)
      .then((sees) => {
        if (!sees) {
          const label = PAGES.find((page) => page.key === key)!.label;
          next(new ForbiddenError(`${label} is not turned on for this account. Ask an admin.`));
          return;
        }
        next();
      })
      .catch(next);
  };
}
