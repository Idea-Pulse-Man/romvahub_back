import { z } from 'zod';

/**
 * Two business areas share one sign-in:
 *
 * - **Remote** (romva: applications, Profiles, Resumes): `users.role` gives the
 *   level and `users.remoteAccess` turns it off altogether.
 * - **Upwork** (the Upwork jobs the betaU extension scrapes): `users.upworkRole`.
 *
 * Each is `none`, `user` or `admin`. The Super Admin is `admin` of both. A new
 * sign-up is `none` of both: it may sign in, and is told to wait for access.
 */
export const AreaLevelSchema = z.enum(['none', 'user', 'admin']);
export type AreaLevel = z.infer<typeof AreaLevelSchema>;
export type Area = 'remote' | 'upwork';

export interface AccessRow {
  role: 'USER' | 'ADMIN';
  remoteAccess: boolean;
  upworkRole: 'NONE' | 'USER' | 'ADMIN';
  superAdmin: boolean;
}

export function remoteLevel(row: Pick<AccessRow, 'role' | 'remoteAccess' | 'superAdmin'>): AreaLevel {
  if (row.superAdmin || row.role === 'ADMIN') return 'admin';
  return row.remoteAccess ? 'user' : 'none';
}

export function upworkLevel(row: Pick<AccessRow, 'upworkRole' | 'superAdmin'>): AreaLevel {
  if (row.superAdmin) return 'admin';
  return row.upworkRole === 'ADMIN' ? 'admin' : row.upworkRole === 'USER' ? 'user' : 'none';
}

export function accessOf(row: AccessRow): { remote: AreaLevel; upwork: AreaLevel } {
  return { remote: remoteLevel(row), upwork: upworkLevel(row) };
}

/** The columns that hold a Remote level. */
export function remoteColumns(level: AreaLevel): { role: 'USER' | 'ADMIN'; remoteAccess: boolean } {
  return { role: level === 'admin' ? 'ADMIN' : 'USER', remoteAccess: level !== 'none' };
}

export function upworkColumn(level: AreaLevel): 'NONE' | 'USER' | 'ADMIN' {
  return level === 'admin' ? 'ADMIN' : level === 'user' ? 'USER' : 'NONE';
}

const RANK: Record<AreaLevel, number> = { none: 0, user: 1, admin: 2 };

export function atLeast(level: AreaLevel | undefined, needed: AreaLevel): boolean {
  return RANK[level ?? 'none'] >= RANK[needed];
}

/**
 * The API paths an account without Remote access may still call: signing in
 * and out, the Upwork area, its own settings (theme), notifications and name
 * and photo (`/api/profile`), and —
 * for an Upwork Admin — the Users page (which checks the area itself).
 */
const OPEN_WITHOUT_REMOTE = [
  '/api/auth',
  '/api/upwork',
  '/api/settings',
  '/api/notifications',
  '/api/admin/users',
  // The account's own name and photo (the account menu), not a Profile's.
  '/api/profile',
  // The account's own API keys, and (an admin the Super Admin allowed) the keys of their users.
  '/api/me',
  '/api/admin/keys',
];

export function openWithoutRemote(path: string): boolean {
  const clean = path.split('?')[0] ?? '';
  return OPEN_WITHOUT_REMOTE.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`));
}
