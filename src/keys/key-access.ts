/**
 * Who may use which API key (plan 1.5).
 *
 * Every user, Remote and Upwork, saves their own keys (`upwork/service-keys.ts`
 * reads each service's account). On top of that:
 *
 * - **Shared by an admin.** A key's `shareWith` is `me` (the owner only),
 *   `remote`, `upwork` or `all`. Only an admin of an area shares with it, and
 *   only the Super Admin (or an admin of both areas) with `all`. It reaches a
 *   user only while its owner is still an active admin of that area, so taking
 *   admin away stops the sharing at once.
 * - **Controlled by an admin.** A Remote Admin or an Upwork Admin sees, manages
 *   and uses the keys of their area's users only when the Super Admin has
 *   turned on `canControlKeys` for them. The Super Admin always may.
 * - **The user's choice.** For each service the user picks the key used:
 *   their own, one provided by an admin, or (an admin) a user's. Without a
 *   choice: their own, else a provided one.
 * - **Several keys.** An owner may save several keys of one service, in an
 *   order (`position`): the first is the default. A search runs on the
 *   default key of the owner picked and, when that key fails (too many
 *   requests, no credits, refused), on the owner's next one (`withFallback`);
 *   the failed key moves to the end, so the next one is the default now.
 *
 * The key itself never leaves the server: callers get it only through
 * `keyToUse`, which hands it to a search or a generation.
 */
import { decryptSecret } from '../crypto/secret-box.js';
import { BadRequestError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { accessOf, type Area, type AreaLevel } from '../auth/access.js';

export const SHARE_WITH = ['me', 'remote', 'upwork', 'all'] as const;
export type ShareWith = (typeof SHARE_WITH)[number];

/** Prospeo: a search asks for the email only (1 credit) or the phone (10 credits, only when one is found; its email comes free). */
export const KEY_FINDS = ['email', 'phone'] as const;
export type KeyFinds = (typeof KEY_FINDS)[number];
export const keyFinds = (value: string | null | undefined): KeyFinds => (value === 'phone' ? 'phone' : 'email');

export const AREAS: Area[] = ['remote', 'upwork'];

export interface KeyPerson {
  id: string;
  email: string;
  name: string;
  superAdmin: boolean;
  canControlKeys: boolean;
  active: boolean;
  remote: AreaLevel;
  upwork: AreaLevel;
}

const personSelect = {
  id: true,
  email: true,
  role: true,
  remoteAccess: true,
  upworkRole: true,
  superAdmin: true,
  canControlKeys: true,
  status: true,
  profile: { select: { firstName: true, lastName: true } },
} as const;

type PersonRow = {
  id: string;
  email: string;
  role: 'USER' | 'ADMIN';
  remoteAccess: boolean;
  upworkRole: 'NONE' | 'USER' | 'ADMIN';
  superAdmin: boolean;
  canControlKeys: boolean;
  status: 'ACTIVE' | 'SUSPENDED';
  profile: { firstName: string; lastName: string } | null;
};

function toPerson(row: PersonRow): KeyPerson {
  const name = `${row.profile?.firstName ?? ''} ${row.profile?.lastName ?? ''}`.trim() || row.email;
  return {
    id: row.id,
    email: row.email,
    name,
    superAdmin: row.superAdmin,
    canControlKeys: row.canControlKeys,
    active: row.status === 'ACTIVE',
    ...accessOf(row),
  };
}

export async function loadPerson(id: string): Promise<KeyPerson | null> {
  const row = await prisma.user.findUnique({ where: { id }, select: personSelect });
  return row ? toPerson(row) : null;
}

async function loadPeople(ids: string[]): Promise<Map<string, KeyPerson>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: personSelect });
  return new Map(rows.map((row) => [row.id, toPerson(row)]));
}

/** The `shareWith` values this person may give their own keys. */
export function shareChoices(person: KeyPerson): ShareWith[] {
  const choices: ShareWith[] = ['me'];
  if (person.remote === 'admin') choices.push('remote');
  if (person.upwork === 'admin') choices.push('upwork');
  if (person.superAdmin || (person.remote === 'admin' && person.upwork === 'admin')) choices.push('all');
  return choices;
}

/** The share in force: what was saved, or `me` when the owner may no longer share that way. */
export function effectiveShare(owner: KeyPerson, shareWith: string): ShareWith {
  const wanted = (SHARE_WITH as readonly string[]).includes(shareWith) ? (shareWith as ShareWith) : 'me';
  return owner.active && shareChoices(owner).includes(wanted) ? wanted : 'me';
}

/** Whether a key shared by `owner` with `shareWith` reaches the users of `area`. */
export function reaches(owner: KeyPerson, shareWith: string, area: Area): boolean {
  const share = effectiveShare(owner, shareWith);
  return (share === area || share === 'all') && owner[area] === 'admin';
}

/** Whether `actor` controls `target`'s keys for work in `area`. */
export function controls(actor: KeyPerson, target: KeyPerson, area: Area): boolean {
  if (!actor.active || actor.id === target.id || target[area] === 'none') return false;
  if (actor.superAdmin) return true;
  if (target.superAdmin) return false;
  return actor.canControlKeys && actor[area] === 'admin';
}

/** Whether `actor` may see and manage `target`'s keys (the admin Keys page). */
export function controlsAnyArea(actor: KeyPerson, target: KeyPerson): boolean {
  if (actor.superAdmin && actor.active && actor.id !== target.id) return true;
  return AREAS.some((area) => controls(actor, target, area));
}

/** Whether `actor` has the admin Keys page at all. */
export function hasKeysPage(actor: KeyPerson): boolean {
  if (!actor.active) return false;
  return actor.superAdmin || (actor.canControlKeys && (actor.remote === 'admin' || actor.upwork === 'admin'));
}

// ------------------------------------------------------------------ the keys a person may use

export type UsableKind = 'own' | 'provided' | 'user';

export interface UsableKey {
  id: string;
  service: string;
  kind: UsableKind;
  ownerId: string;
  ownerName: string;
  last4: string;
  remaining: number | null;
  limit: number | null;
  unit: string | null;
  problem: string | null;
  /** Prospeo: email or phone (`KEY_FINDS`). */
  finds: KeyFinds;
  /** The owner's order of their keys of this service: the lowest is their default. */
  position: number;
}

const KIND_ORDER: Record<UsableKind, number> = { own: 0, provided: 1, user: 2 };

type KeyRow = {
  id: string;
  userId: string;
  service: string;
  last4: string;
  remaining: number | null;
  limit: number | null;
  unit: string | null;
  problem: string | null;
  shareWith: string;
  finds: string;
  position: number;
  updatedAt: Date;
};

const keySelect = {
  id: true,
  userId: true,
  service: true,
  last4: true,
  remaining: true,
  limit: true,
  unit: true,
  problem: true,
  shareWith: true,
  finds: true,
  position: true,
  updatedAt: true,
} as const;

/** An owner's keys of one service in their order: the default first. */
export const KEY_ORDER = [{ position: 'asc' as const }, { createdAt: 'asc' as const }];

/**
 * The keys `actorId` may use for work in `area` (one service, or all): their
 * own, those an admin shares with the area, and (an admin with the switch, or
 * the Super Admin) the keys of the users they control. Own first, then the
 * provided ones, then users' keys; each owner's keys in the owner's order.
 */
export async function usableKeys(actorId: string, area: Area, service?: string): Promise<UsableKey[]> {
  const actor = await loadPerson(actorId);
  // No access to the area: no work in it, so no key for it either.
  if (!actor || !actor.active || actor[area] === 'none') return [];
  const where = service ? { service } : {};

  const own = await prisma.userServiceKey.findMany({ where: { ...where, userId: actorId }, select: keySelect, orderBy: KEY_ORDER });
  const mayControl = actor.superAdmin || (actor.canControlKeys && actor[area] === 'admin');
  const others: KeyRow[] = await prisma.userServiceKey.findMany({
    where: {
      ...where,
      userId: { not: actorId },
      ...(mayControl ? {} : { shareWith: { in: [area, 'all'] } }),
    },
    select: keySelect,
    orderBy: KEY_ORDER,
  });
  const owners = await loadPeople([actorId, ...others.map((row) => row.userId)]);

  const out: UsableKey[] = own.map((row) => entry(row, 'own', actor));
  for (const row of others) {
    const owner = owners.get(row.userId);
    if (!owner) continue;
    if (reaches(owner, row.shareWith, area)) out.push(entry(row, 'provided', owner));
    else if (controls(actor, owner, area)) out.push(entry(row, 'user', owner));
  }
  return out.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

function entry(row: KeyRow, kind: UsableKind, owner: KeyPerson): UsableKey {
  return {
    id: row.id,
    service: row.service,
    kind,
    ownerId: row.userId,
    ownerName: owner.name,
    last4: row.last4,
    remaining: row.remaining,
    limit: row.limit,
    unit: row.unit,
    problem: row.problem,
    finds: keyFinds(row.finds),
    position: row.position,
  };
}

// ------------------------------------------------------------------ choosing one

export interface ResolvedKey {
  id: string;
  ownerId: string;
  kind: UsableKind;
  key: string;
  last4: string;
  accountEmail: string | null;
  /** Prospeo: what a search asks for. */
  finds: KeyFinds;
  /** Why it failed last (cleared once it is read or works again). */
  problem: string | null;
}

/**
 * The keys a search or a generation by `actorId` tries, in order: `keyId`
 * when one was picked for this one time (it must be usable, or 400), else
 * the user's choice for the service, else their own, else a provided one —
 * then the other keys of that same owner, in the owner's order (the default
 * first). A user's key (an admin's control) is used only when picked or
 * chosen. Empty: no key at all.
 */
export async function keysToTry(actorId: string, area: Area, service: string, keyId?: string | null): Promise<ResolvedKey[]> {
  const usable = await usableKeys(actorId, area, service);
  let start: UsableKey | undefined;
  if (keyId) {
    start = usable.find((key) => key.id === keyId);
    if (!start) throw new BadRequestError('That key cannot be used here.');
  } else {
    const choice = await prisma.userKeyChoice.findUnique({ where: { userId_service: { userId: actorId, service } } });
    start =
      (choice?.keyId ? usable.find((key) => key.id === choice.keyId) : undefined) ??
      usable.find((key) => key.kind === 'own') ??
      usable.find((key) => key.kind === 'provided');
  }
  if (!start) return [];
  // A choice means its owner's keys (the default first); a key picked for one run goes first.
  const group = usable.filter((key) => key.ownerId === start.ownerId && key.kind === start.kind);
  const ordered = keyId ? [start, ...group.filter((key) => key.id !== start.id)] : group;
  const rows = await prisma.userServiceKey.findMany({
    where: { id: { in: ordered.map((key) => key.id) } },
    select: { id: true, keyEncrypted: true, accountEmail: true, finds: true },
  });
  const out: ResolvedKey[] = [];
  for (const pick of ordered) {
    const row = rows.find((r) => r.id === pick.id);
    const key = decryptSecret(row?.keyEncrypted);
    if (!row || !key) continue;
    out.push({ id: pick.id, ownerId: pick.ownerId, kind: pick.kind, key, last4: pick.last4, accountEmail: row.accountEmail, finds: keyFinds(row.finds), problem: pick.problem });
  }
  return out;
}

/** The first key `keysToTry` gives (the one a search starts with). Null: no key at all. */
export async function keyToUse(actorId: string, area: Area, service: string, keyId?: string | null): Promise<ResolvedKey | null> {
  return (await keysToTry(actorId, area, service, keyId))[0] ?? null;
}

/**
 * A key failed (too many requests, no credits, refused): the problem is noted
 * on it, and it moves to the end of its owner's order, so their next key of
 * the service is the default now. Alone, it stays where it is.
 */
export async function keyFailedOver(keyId: string, problem: string): Promise<void> {
  const row = await prisma.userServiceKey.findUnique({ where: { id: keyId }, select: { userId: true, service: true, position: true } });
  if (!row) return;
  const last = await prisma.userServiceKey.aggregate({ where: { userId: row.userId, service: row.service }, _max: { position: true } });
  const end = last._max.position ?? row.position;
  const alone = (await prisma.userServiceKey.count({ where: { userId: row.userId, service: row.service } })) < 2;
  await prisma.userServiceKey.update({ where: { id: keyId }, data: { problem, ...(alone ? {} : { position: end + 1 }) } });
}

/**
 * Runs `work` on the first key and, while it fails with a key problem
 * (`problemOf` gives its words; null: not the key's fault, so no other key
 * is tried), on the next one. Every key that failed is noted (its owner's
 * page says why) and, when another one took over, moves to the end of its
 * owner's order. The last failure is thrown as it was.
 */
export async function withFallback<T>(
  keys: ResolvedKey[],
  work: (key: ResolvedKey) => Promise<T>,
  problemOf: (error: unknown) => string | null,
): Promise<{ result: T; key: ResolvedKey; failed: ResolvedKey[] }> {
  const failed: ResolvedKey[] = [];
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    try {
      return { result: await work(key), key, failed };
    } catch (error) {
      const problem = problemOf(error);
      if (problem === null) throw error;
      failed.push(key);
      if (i === keys.length - 1) {
        await prisma.userServiceKey.updateMany({ where: { id: key.id }, data: { problem } });
        throw error;
      }
      await keyFailedOver(key.id, problem);
    }
  }
  throw new BadRequestError('No key to use.');
}

/** Whether `actorId` has any key for `service` in `area` (own, provided or chosen). */
export async function hasKey(actorId: string, area: Area, service: string): Promise<boolean> {
  return (await keyToUse(actorId, area, service).catch(() => null)) !== null;
}

export interface KeyChoiceView {
  /** The key picked; null: none picked (own, else the newest provided one), or it went away. */
  keyId: string | null;
  /** The picked key was removed or stopped being shared: another one is used now. */
  fellBack: boolean;
}

/** The user's picks, for each service they picked one for. */
export async function choicesView(userId: string): Promise<Record<string, KeyChoiceView>> {
  const rows = await prisma.userKeyChoice.findMany({ where: { userId } });
  if (rows.length === 0) return {};
  const usable = [...(await usableKeys(userId, 'remote')), ...(await usableKeys(userId, 'upwork'))];
  const out: Record<string, KeyChoiceView> = {};
  for (const row of rows) {
    const there = row.keyId ? usable.some((key) => key.id === row.keyId) : false;
    out[row.service] = { keyId: there ? row.keyId : null, fellBack: !there };
  }
  return out;
}

/** Picks the key for one service (null: back to the default order). It must be one the user may use. */
export async function chooseKey(userId: string, service: string, keyId: string | null): Promise<Record<string, KeyChoiceView>> {
  if (keyId === null) {
    await prisma.userKeyChoice.deleteMany({ where: { userId, service } });
    return choicesView(userId);
  }
  const usable = [...(await usableKeys(userId, 'remote', service)), ...(await usableKeys(userId, 'upwork', service))];
  if (!usable.some((key) => key.id === keyId)) throw new BadRequestError('That key cannot be chosen.');
  await prisma.userKeyChoice.upsert({
    where: { userId_service: { userId, service } },
    create: { userId, service, keyId },
    update: { keyId },
  });
  return choicesView(userId);
}

/** A key was used: by whom and when (the owner's keys page shows it). */
export async function markUsed(keyId: string, byUserId: string): Promise<void> {
  await prisma.userServiceKey.updateMany({ where: { id: keyId }, data: { lastUsedById: byUserId, lastUsedAt: new Date() } });
}

/**
 * After an account lost admin access: its keys shared with an area it no
 * longer administers go back to "Only me" (`reaches` already stops them).
 */
export async function normalizeShares(userId: string): Promise<void> {
  const owner = await loadPerson(userId);
  if (!owner) return;
  const rows = await prisma.userServiceKey.findMany({ where: { userId, shareWith: { not: 'me' } }, select: { id: true, shareWith: true } });
  for (const row of rows) {
    const share = effectiveShare(owner, row.shareWith);
    if (share !== row.shareWith) await prisma.userServiceKey.update({ where: { id: row.id }, data: { shareWith: share } });
  }
}
