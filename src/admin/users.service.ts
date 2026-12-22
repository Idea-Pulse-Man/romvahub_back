/**
 * User management, for an administrator.
 *
 * A User is a platform login (Admin or User). Profiles — candidate identities
 * for US remote applications — are a separate concept; this module still
 * creates an empty legacy Resume stub so existing Resume routes keep working
 * until Profiles are remodelled.
 *
 * Rules:
 * - Accounts are created here (or via `yarn admin`), or by the public sign-up,
 *   which starts with no access ("waiting").
 * - Two areas, each none / user / admin: Remote and Upwork (`auth/access.ts`).
 *   The Super Admin sets any level. A Remote Admin or an Upwork Admin sees the
 *   accounts of their own area and the waiting ones, and gives or takes User in
 *   their area only. Nobody changes their own access or the Super Admin's.
 * - An account in both areas has its email, password and status changed only
 *   by an admin of both (or the Super Admin).
 * - An admin cannot delete or suspend their own account, and an admin account
 *   (of either area) is made a User before it can be suspended or deleted.
 * - Only the Super Admin deletes an account. An area admin suspends one (and
 *   makes it active again), never deletes it.
 * - Only the Super Admin turns on "Can control users' API keys" for an admin
 *   (`keys/key-access.ts`); it is off for every admin at first.
 */
import { prisma } from '../prisma.js';
import { hashPassword } from '../auth/password.js';
import type { UserRole } from '../auth/auth.schemas.js';
import { formatDateOnly } from '../domain/dates.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../http/errors.js';
import { signPhotoUrl } from '../storage/s3.client.js';
import type { Profile } from '../domain/types.js';
import * as profileService from '../profile/profile.service.js';
import type { CreateUserInput, UpdateUserInput, UserAccountStatus } from './users.schemas.js';
import { buildLocationLabel } from '../auth/login-enrichment.js';
import { accessOf, remoteColumns, upworkColumn, type Area, type AreaLevel } from '../auth/access.js';
import { normalizeShares } from '../keys/key-access.js';
import { effectivePages, pageArea, pagesOf, type PageKey } from '../auth/pages.js';

/** One row in the admin's user list, and the shape the profile switcher reads. */
export interface AdminUserSummary {
  id: string;
  email: string;
  role: UserRole;
  /** The Super Admin (always an admin): also makes Profile tokens. */
  superAdmin: boolean;
  /** An admin the Super Admin allowed to see, manage and use their users' API keys. */
  canControlKeys: boolean;
  /** Access per area. Both `none`: a sign-up waiting for access. */
  remote: AreaLevel;
  upwork: AreaLevel;
  /** Pages still being built that are turned on for this account (`auth/pages.ts`). */
  pages: PageKey[];
  /** Upwork: sees only their own finds on shared jobs, and no live updates from other users (`upwork/activity.ts`). */
  restricted: boolean;
  status: UserAccountStatus;
  createdAt: string;
  /** Most recent successful sign-in, if any. */
  lastLoginAt: string | null;
  /** IP from that last sign-in, when recorded. */
  lastLoginIp: string | null;
  /** Place line from that last sign-in, when GeoIP resolved. */
  lastLoginLocation: string | null;
  firstName: string;
  lastName: string;
  /** `"First Last"`, or the email when the profile has no name yet. */
  displayName: string;
  photoUrl?: string;
  dateOfBirth: string;
  /** How many applications are filed under this account. */
  bidCount: number;
  /** How many Upwork jobs this account has scraped. */
  upworkJobCount: number;
}

export interface AdminUserDetail extends AdminUserSummary {
  profile: Profile;
}

/** One successful sign-in, newest first from `listLoginHistory`. */
export interface LoginHistoryEntry {
  id: string;
  ip: string | null;
  userAgent: string | null;
  acceptLanguage: string | null;
  country: string | null;
  countryCode: string | null;
  region: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  timezone: string | null;
  isp: string | null;
  org: string | null;
  locationLabel: string | null;
  browser: string | null;
  os: string | null;
  deviceType: string | null;
  createdAt: string;
}

const LOGIN_HISTORY_LIMIT = 50;

function toApiRole(role: 'USER' | 'ADMIN'): UserRole {
  return role === 'ADMIN' ? 'admin' : 'user';
}

function toApiStatus(status: 'ACTIVE' | 'SUSPENDED'): UserAccountStatus {
  return status === 'SUSPENDED' ? 'suspended' : 'active';
}

function toDbStatus(status: UserAccountStatus): 'ACTIVE' | 'SUSPENDED' {
  return status === 'suspended' ? 'SUSPENDED' : 'ACTIVE';
}

const summarySelect = {
  id: true,
  email: true,
  role: true,
  remoteAccess: true,
  upworkRole: true,
  superAdmin: true,
  canControlKeys: true,
  pageAccess: true,
  upworkRestricted: true,
  status: true,
  createdAt: true,
  profile: {
    select: { firstName: true, lastName: true, dateOfBirth: true, photoKey: true },
  },
  loginHistory: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      createdAt: true,
      ip: true,
      locationLabel: true,
      city: true,
      region: true,
      country: true,
      countryCode: true,
    },
  },
  _count: { select: { bids: true, upworkJobs: true } },
} as const;

type SummaryRow = {
  id: string;
  email: string;
  role: 'USER' | 'ADMIN';
  remoteAccess: boolean;
  upworkRole: 'NONE' | 'USER' | 'ADMIN';
  superAdmin: boolean;
  canControlKeys: boolean;
  pageAccess: string[];
  upworkRestricted: boolean;
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt: Date;
  profile: {
    firstName: string;
    lastName: string;
    dateOfBirth: Date | null;
    photoKey: string | null;
  } | null;
  loginHistory: Array<{
    createdAt: Date;
    ip: string | null;
    locationLabel: string | null;
    city: string | null;
    region: string | null;
    country: string | null;
    countryCode: string | null;
  }>;
  _count: { bids: number; upworkJobs: number };
};

async function toSummary(row: SummaryRow): Promise<AdminUserSummary> {
  const firstName = row.profile?.firstName ?? '';
  const lastName = row.profile?.lastName ?? '';
  const photoUrl = await signPhotoUrl(row.profile?.photoKey);
  const last = row.loginHistory[0];
  const lastLoginLocation = last
    ? buildLocationLabel({
        city: last.city,
        region: last.region,
        regionCode: null,
        country: last.country,
        countryCode: last.countryCode,
      }) || last.locationLabel
    : null;

  return {
    id: row.id,
    email: row.email,
    role: toApiRole(row.role),
    superAdmin: row.superAdmin,
    canControlKeys: row.superAdmin || row.canControlKeys,
    ...accessOf(row),
    pages: effectivePages(row),
    restricted: row.upworkRestricted,
    status: toApiStatus(row.status),
    createdAt: row.createdAt.toISOString(),
    lastLoginAt: last?.createdAt.toISOString() ?? null,
    lastLoginIp: last?.ip ?? null,
    lastLoginLocation,
    firstName,
    lastName,
    // The switcher has to label every account, including one whose profile has
    // not been filled in yet — an empty entry in that list is unpickable.
    displayName: `${firstName} ${lastName}`.trim() || row.email,
    ...(photoUrl ? { photoUrl } : {}),
    dateOfBirth: row.profile?.dateOfBirth ? formatDateOnly(row.profile.dateOfBirth) : '',
    bidCount: row._count.bids,
    upworkJobCount: row._count.upworkJobs,
  };
}

/** The admin making a request, read from the database (a level taken away counts at once). */
export interface AdminActor {
  id: string;
  superAdmin: boolean;
  remote: AreaLevel;
  upwork: AreaLevel;
}

export async function loadAdminActor(id: string): Promise<AdminActor> {
  const row = await prisma.user.findUnique({
    where: { id },
    select: { id: true, role: true, remoteAccess: true, upworkRole: true, superAdmin: true, status: true },
  });
  if (!row || row.status !== 'ACTIVE') throw new ForbiddenError('This action is restricted to administrators.');
  const actor = { id: row.id, superAdmin: row.superAdmin, ...accessOf(row) };
  if (actor.remote !== 'admin' && actor.upwork !== 'admin') {
    throw new ForbiddenError('This action is restricted to administrators.');
  }
  return actor;
}

type Access = { superAdmin: boolean; remote: AreaLevel; upwork: AreaLevel };

const AREAS: Area[] = ['remote', 'upwork'];
const AREA_NAME: Record<Area, string> = { remote: 'Remote', upwork: 'Upwork' };

/** Whether `actor` sees `target` on the Users page: its own areas, the waiting sign-ups, and the Super Admin. */
export function canSee(actor: AdminActor, target: Access): boolean {
  if (actor.superAdmin || target.superAdmin) return true;
  if (target.remote === 'none' && target.upwork === 'none') return true;
  return AREAS.some((area) => target[area] !== 'none' && actor[area] === 'admin');
}

/** Whether `actor` may change `target`'s email, password or status, or delete it. */
export function canManage(actor: AdminActor, target: Access): boolean {
  if (actor.superAdmin) return true;
  if (target.superAdmin) return false;
  return AREAS.every((area) => target[area] === 'none' || actor[area] === 'admin');
}

async function accessOrThrow(userId: string): Promise<Access & { id: string }> {
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, remoteAccess: true, upworkRole: true, superAdmin: true },
  });
  if (!row) throw new NotFoundError('No such account.');
  return { id: row.id, superAdmin: row.superAdmin, ...accessOf(row) };
}

/** 404 rather than 403 for an account outside the admin's areas: it is not theirs to know of. */
export async function assertVisible(actor: AdminActor, userId: string): Promise<void> {
  if (!canSee(actor, await accessOrThrow(userId))) throw new NotFoundError('No such account.');
}

/** A full-access actor, for scripts and older callers that pass only an id. */
function asActor(actorOrId: string | AdminActor): AdminActor {
  return typeof actorOrId === 'string' ? { id: actorOrId, superAdmin: true, remote: 'admin', upwork: 'admin' } : actorOrId;
}

export async function listUsers(actor?: AdminActor): Promise<AdminUserSummary[]> {
  const rows = await prisma.user.findMany({
    select: summarySelect,
    orderBy: [{ createdAt: 'asc' }],
  });

  const visible = actor ? rows.filter((row) => canSee(actor, { superAdmin: row.superAdmin, ...accessOf(row) })) : rows;
  return Promise.all(visible.map(toSummary));
}

async function findSummaryOrThrow(userId: string): Promise<AdminUserSummary> {
  const row = await prisma.user.findUnique({ where: { id: userId }, select: summarySelect });
  if (!row) throw new NotFoundError('No such account.');
  return toSummary(row);
}

export async function getUser(userId: string): Promise<AdminUserDetail> {
  const [summary, profile] = await Promise.all([
    findSummaryOrThrow(userId),
    profileService.getProfile(userId),
  ]);

  return { ...summary, profile };
}

/**
 * Recent successful sign-ins for one account (newest first). Cap keeps the
 * modal light; older rows remain in the table for later export if needed.
 */
export async function listLoginHistory(userId: string): Promise<LoginHistoryEntry[]> {
  const exists = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!exists) throw new NotFoundError('No such account.');

  const rows = await prisma.loginHistory.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: LOGIN_HISTORY_LIMIT,
    select: {
      id: true,
      ip: true,
      userAgent: true,
      acceptLanguage: true,
      country: true,
      countryCode: true,
      region: true,
      city: true,
      latitude: true,
      longitude: true,
      timezone: true,
      isp: true,
      org: true,
      locationLabel: true,
      browser: true,
      os: true,
      deviceType: true,
      createdAt: true,
    },
  });

  return rows.map(row => ({
    id: row.id,
    ip: row.ip,
    userAgent: row.userAgent,
    acceptLanguage: row.acceptLanguage,
    country: row.country,
    countryCode: row.countryCode,
    region: row.region,
    city: row.city,
    latitude: row.latitude,
    longitude: row.longitude,
    timezone: row.timezone,
    isp: row.isp,
    org: row.org,
    locationLabel:
      buildLocationLabel({
        city: row.city,
        region: row.region,
        regionCode: null,
        country: row.country,
        countryCode: row.countryCode,
      }) || row.locationLabel,
    browser: row.browser,
    os: row.os,
    deviceType: row.deviceType,
    createdAt: row.createdAt.toISOString(),
  }));
}

/**
 * Creates a platform account (an Admin or a User) with credentials only.
 *
 * An empty legacy Resume stub and default settings are attached so existing
 * Resume / settings routes do not 404. The stub does **not** copy the login
 * email — application Profile contact email is set when an admin creates a
 * Profile and shares it.
 */
export async function createUser(input: CreateUserInput, actor?: AdminActor): Promise<AdminUserDetail> {
  const email = input.email.trim().toLowerCase();

  // Left out: a User of the creator's area (Remote for an admin of both, as before).
  const creatorArea: Area = actor && actor.remote !== 'admin' ? 'upwork' : 'remote';
  const named = input.remote !== undefined || input.upwork !== undefined || input.role !== undefined;
  const remote: AreaLevel = input.remote ?? input.role ?? (named || creatorArea !== 'remote' ? 'none' : 'user');
  const upwork: AreaLevel = input.upwork ?? (named || creatorArea !== 'upwork' ? 'none' : 'user');
  if (actor && !actor.superAdmin) {
    for (const [area, level] of [['remote', remote], ['upwork', upwork]] as const) {
      if (level === 'none') continue;
      if (actor[area] !== 'admin') {
        throw new ForbiddenError(`Only a ${AREA_NAME[area]} Admin can give ${AREA_NAME[area]} access.`);
      }
      if (level === 'admin') throw new ForbiddenError('Only the Super Admin can make an admin.');
    }
  }

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) throw new ConflictError('An account with that email already exists.');

  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword(input.password),
      ...remoteColumns(remote),
      upworkRole: upworkColumn(upwork),
      profile: {
        create: {},
      },
      settings: { create: {} },
    },
    select: { id: true },
  });

  return getUser(user.id);
}

/** Telegram's "restricted by admin" line to that user; set by `telegram/upwork-alerts.ts`. */
export const userHooks: { restrictChanged?: (userId: string, restricted: boolean) => Promise<void> } = {};

export async function updateUser(
  actorOrId: string | AdminActor,
  userId: string,
  input: UpdateUserInput,
): Promise<AdminUserDetail> {
  const actor = asActor(actorOrId);
  const actorId = actor.id;
  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, remoteAccess: true, upworkRole: true, status: true, superAdmin: true, canControlKeys: true, pageAccess: true, upworkRestricted: true },
  });
  if (!existing) throw new NotFoundError('No such account.');
  const current = { superAdmin: existing.superAdmin, ...accessOf(existing) };

  if (input.canControlKeys !== undefined && input.canControlKeys !== existing.canControlKeys) {
    if (!actor.superAdmin) throw new ForbiddenError('Only the Super Admin can let an admin control users’ API keys.');
    if (existing.superAdmin) throw new BadRequestError('The Super Admin always controls users’ API keys.');
  }
  if (!canSee(actor, current)) throw new NotFoundError('No such account.');
  if (input.restricted !== undefined) {
    if (!actor.superAdmin && actor.upwork !== 'admin') throw new ForbiddenError('Only the Super Admin or an Upwork Admin can restrict a user.');
    if (current.upwork !== 'user' || existing.superAdmin) throw new BadRequestError('Only an Upwork User can be restricted.');
  }

  // Page access: the Super Admin, or an admin of each changed page's area; set on that area's Users only
  // (its admins always have the page).
  let pages: PageKey[] | undefined;
  if (input.pages !== undefined) {
    const before = pagesOf(existing);
    const after = [...new Set(input.pages)];
    const touched = [...after.filter((key) => !before.includes(key)), ...before.filter((key) => !after.includes(key))];
    for (const key of touched) {
      const area = pageArea(key);
      if (!actor.superAdmin && actor[area] !== 'admin') {
        throw new ForbiddenError(`Only the Super Admin or a ${AREA_NAME[area]} Admin can turn this page on or off.`);
      }
      if (current[area] !== 'user') {
        throw new BadRequestError(
          current[area] === 'admin'
            ? `A ${AREA_NAME[area]} Admin always has this page.`
            : `This account has no ${AREA_NAME[area]} access.`,
        );
      }
    }
    pages = after;
  }

  const wanted: Record<Area, AreaLevel> = {
    remote: input.remote ?? input.role ?? current.remote,
    upwork: input.upwork ?? current.upwork,
  };
  const changed = AREAS.filter((area) => wanted[area] !== current[area]);
  if (input.canControlKeys === true && wanted.remote !== 'admin' && wanted.upwork !== 'admin') {
    throw new BadRequestError('Only an admin can control users’ API keys. Make this account an admin first.');
  }
  for (const area of changed) {
    if (userId === actorId) throw new BadRequestError('You cannot change your own access.');
    if (existing.superAdmin) throw new BadRequestError('The Super Admin keeps full access.');
    if (!actor.superAdmin) {
      if (actor[area] !== 'admin') {
        throw new ForbiddenError(`Only a ${AREA_NAME[area]} Admin can change ${AREA_NAME[area]} access.`);
      }
      if (wanted[area] === 'admin' || current[area] === 'admin') {
        throw new ForbiddenError('Only the Super Admin can make or unmake admins.');
      }
    }
  }

  const touchesAccount = Boolean(input.email || input.password || input.status);
  if (touchesAccount && !canManage(actor, current)) {
    throw new ForbiddenError(
      existing.superAdmin
        ? 'Only the Super Admin can change the Super Admin account.'
        : 'This account is also in an area you are not an admin of. Ask the Super Admin.',
    );
  }

  if (input.status === 'suspended') {
    if (userId === actorId) {
      throw new BadRequestError('You cannot suspend your own account.');
    }
    if (wanted.remote === 'admin' || wanted.upwork === 'admin') {
      throw new BadRequestError('An admin account cannot be suspended. Make it a User first.');
    }
  }

  const email = input.email?.trim().toLowerCase();
  if (email) {
    const clash = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (clash && clash.id !== userId) {
      throw new ConflictError('Another account already uses that email.');
    }
  }

  await prisma.user.update({
    where: { id: userId },
    data: {
      ...(email ? { email } : {}),
      ...(input.password ? { passwordHash: await hashPassword(input.password) } : {}),
      ...(input.status ? { status: toDbStatus(input.status) } : {}),
      ...(changed.includes('remote') ? remoteColumns(wanted.remote) : {}),
      ...(changed.includes('upwork') ? { upworkRole: upworkColumn(wanted.upwork) } : {}),
      ...(input.canControlKeys !== undefined && !existing.superAdmin ? { canControlKeys: input.canControlKeys } : {}),
      ...(pages ? { pageAccess: pages } : {}),
      ...(input.restricted !== undefined ? { upworkRestricted: input.restricted } : {}),
      // No longer an Upwork User (an admin, or no Upwork access): not restricted any more.
      ...(changed.includes('upwork') && wanted.upwork !== 'user' ? { upworkRestricted: false } : {}),
      // Not an admin of any area any more: the switch goes off with it.
      ...(wanted.remote !== 'admin' && wanted.upwork !== 'admin' ? { canControlKeys: false } : {}),
    },
  });

  // No longer an admin of an area: the keys this account shared with it go back to "Only me".
  if (changed.length > 0) await normalizeShares(userId);

  // Restrict turned on or off: the user hears it on their Upwork Telegram (sent in the background).
  const restrictedNow = changed.includes('upwork') && wanted.upwork !== 'user' ? false : (input.restricted ?? existing.upworkRestricted);
  if (restrictedNow !== existing.upworkRestricted && userHooks.restrictChanged) {
    void userHooks.restrictChanged(userId, restrictedNow).catch(() => undefined);
  }

  // Password change, suspend or new access: end live sessions so a stolen/open
  // browser cannot keep using the account, and the access is read again at the
  // next sign-in (the access token carries it).
  if (input.password || input.status === 'suspended' || changed.length > 0) {
    await prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  return getUser(userId);
}

/**
 * Deletes an account and everything it owns — bids, interviews, commitments,
 * profile, settings, sessions — through the schema's cascades.
 *
 * The photo objects in the bucket are deliberately *not* chased down here. A
 * bucket delete can fail, and half-deleting an account because S3 was briefly
 * unreachable is worse than leaving an orphan object behind.
 *
 * An admin account cannot be deleted; make it a User first. Only the Super Admin
 * deletes: an area admin suspends instead. The account's keys and key picks go
 * with it; users who picked a key it provided fall back to another one.
 */
export async function deleteUser(actorOrId: string | AdminActor, userId: string): Promise<void> {
  const actor = asActor(actorOrId);
  if (!actor.superAdmin) {
    throw new ForbiddenError('Only the Super Admin can delete an account. Suspend it instead.');
  }
  if (userId === actor.id) {
    throw new BadRequestError('You cannot delete your own account.');
  }

  const target = await accessOrThrow(userId);
  if (!canSee(actor, target)) throw new NotFoundError('No such account.');
  if (target.remote === 'admin' || target.upwork === 'admin') {
    throw new BadRequestError('An admin account cannot be deleted. Make it a User first.');
  }
  if (!canManage(actor, target)) {
    throw new ForbiddenError('This account is also in an area you are not an admin of. Ask the Super Admin.');
  }

  const { count } = await prisma.user.deleteMany({ where: { id: userId } });
  if (count === 0) throw new NotFoundError('No such account.');
}
