import { createHash, randomBytes } from 'node:crypto';
import type { Request } from 'express';
import { accessOf } from '../auth/access.js';
import { BadRequestError, ForbiddenError, NotFoundError, UnauthorizedError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import type { CreateUpworkTokenInput } from './upwork.schemas.js';
import { copiesOfOthers, latestBuild } from './betau-builds.js';

/**
 * Upwork tokens: how the betaU extension signs in, with no email or password.
 *
 * An Upwork Admin makes one for an Upwork user (Upwork → Tokens). It is sent
 * as `Authorization: Bearer rmu_…`. The jobs it saves are that user's, and it
 * may call only the routes betaU uses (`TOKEN_ROUTES`), whatever the user's own
 * level is. It works until it expires or is revoked, and only while the user is
 * active and has Upwork access. Only its SHA-256 digest is stored.
 */
export const UPWORK_TOKEN_PREFIX = 'rmu_';

/** How often a token's "last used" time is written (not on every request). */
const TOUCH_EVERY_MS = 5 * 60_000;

/**
 * What betaU may call: saving jobs, the quick find's question before a save, and — for a search the user started on
 * romva or a quick find waits for — the next such task, reading it, handing its
 * answer in, saying why it failed, its watch's heartbeat, and (phase 3) an email the user's Apply asked it to send
 * from the browser's mail: reading it once, and saying it went or why not. Nothing else (no jobs list, no keys).
 */
const TOKEN_ROUTES: Array<{ method: string; path: RegExp }> = [
  { method: 'GET', path: /^\/api\/upwork\/token$/ },
  { method: 'GET', path: /^\/api\/upwork\/jobs\/ids$/ },
  { method: 'POST', path: /^\/api\/upwork\/jobs$/ },
  { method: 'POST', path: /^\/api\/upwork\/quick-find\/question$/ },
  { method: 'POST', path: /^\/api\/upwork\/quick-find\/run$/ },
  { method: 'POST', path: /^\/api\/upwork\/quick-find\/nobody$/ },
  { method: 'GET', path: /^\/api\/upwork\/quick-find\/run\/[0-9a-f-]{36}$/i },
  { method: 'GET', path: /^\/api\/upwork\/ai-tasks\/next$/ },
  { method: 'GET', path: /^\/api\/upwork\/ai-tasks\/[0-9a-f-]{36}$/i },
  { method: 'POST', path: /^\/api\/upwork\/ai-tasks\/[0-9a-f-]{36}\/(answer|failed)$/i },
  // Phase 3 (betaU 2.5.0): an email the user's Apply asked betaU to send from the browser's mail.
  { method: 'GET', path: /^\/api\/upwork\/mail-tasks\/[0-9a-f-]{36}$/i },
  { method: 'POST', path: /^\/api\/upwork\/mail-tasks\/[0-9a-f-]{36}\/(sent|failed)$/i },
  { method: 'POST', path: /^\/api\/upwork\/watch$/ },
  // betaU 3.1.0: the lines of its log (only written: a token reads none).
  { method: 'POST', path: /^\/api\/upwork\/betau-logs$/ },
  // betaM (PLAN.md §8): the next due email, and the browser mailboxes it finds.
  { method: 'GET', path: /^\/api\/upwork\/betam\/next$/ },
  { method: 'POST', path: /^\/api\/upwork\/betam\/browser$/ },
  { method: 'POST', path: /^\/api\/upwork\/betam\/mailboxes$/ },
  // PLAN.md §9: betaM hands in the Inbox emails from people romva emailed, and bounces.
  { method: 'POST', path: /^\/api\/upwork\/betam\/inbox$/ },
];

export const isUpworkToken = (token: string): boolean => token.startsWith(UPWORK_TOKEN_PREFIX);

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * betaU's upload.bat (2026-12-20): an Upwork Admin's token may also upload a betaU zip (POST /betau). The
 * owner's level is read from the database on each call, so it stops at once when they are no longer Admin.
 */
export function isBetauUpload(req: Request): boolean {
  return req.method === 'POST' && /^\/api\/upwork\/betau$/.test(req.originalUrl.split('?')[0]?.replace(/\/+$/, '') ?? '');
}

export function assertUpworkTokenRoute(req: Request, upwork: 'none' | 'user' | 'admin' = 'user'): void {
  if (isBetauUpload(req)) {
    if (upwork !== 'admin') throw new ForbiddenError('Only an Upwork Admin’s token may upload betaU.');
    return;
  }
  const path = req.originalUrl.split('?')[0]?.replace(/\/+$/, '') ?? '';
  if (!TOKEN_ROUTES.some((route) => route.method === req.method && route.path.test(path))) {
    throw new ForbiddenError('An Upwork token may only be used to save Upwork jobs.');
  }
}

/** Telegram's "betaU signed out" (this token was refused); set by `telegram/upwork-alerts.ts`. */
export const tokenHooks: { signedOut?: (event: { userId: string; reason: string }) => Promise<void> } = {};

/** Once per token: romva refused it, so betaU is signed out (it cannot say so itself). */
function signedOut(row: { id: string; signedOutAlertAt: Date | null; user: { id: string } }, reason: string) {
  if (row.signedOutAlertAt || !tokenHooks.signedOut) return;
  void prisma.upworkToken
    .updateMany({ where: { id: row.id, signedOutAlertAt: null }, data: { signedOutAlertAt: new Date(), watchingSince: null } })
    .then(({ count }) => (count === 1 ? tokenHooks.signedOut?.({ userId: row.user.id, reason }) : undefined))
    .catch(() => undefined);
}

/** The token's user; 401 when it is unknown, revoked or expired, or its user may not use Upwork now. */
export async function resolveUpworkToken(
  token: string,
): Promise<{ userId: string; email: string; tokenId: string; upwork: 'none' | 'user' | 'admin' }> {
  const row = await prisma.upworkToken.findUnique({
    where: { tokenHash: hash(token) },
    select: {
      id: true,
      revokedAt: true,
      expiresAt: true,
      lastUsedAt: true,
      signedOutAlertAt: true,
      user: {
        select: { id: true, email: true, status: true, role: true, remoteAccess: true, upworkRole: true, superAdmin: true },
      },
    },
  });
  if (!row) throw new UnauthorizedError('This Upwork token was revoked or does not exist. Ask an Upwork Admin for a new one.');
  if (row.revokedAt) {
    signedOut(row, 'its token was revoked');
    throw new UnauthorizedError('This Upwork token was revoked or does not exist. Ask an Upwork Admin for a new one.');
  }
  if (row.expiresAt <= new Date()) {
    signedOut(row, 'its token expired');
    throw new UnauthorizedError(
      `This Upwork token expired on ${row.expiresAt.toISOString().slice(0, 10)}. Ask an Upwork Admin for a new one.`,
    );
  }
  if (row.user.status !== 'ACTIVE' || accessOf(row.user).upwork === 'none') {
    signedOut(row, 'its account has no Upwork access now');
    throw new UnauthorizedError('This Upwork token’s account has no Upwork access now. Ask an Upwork Admin.');
  }
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
    void prisma.upworkToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  }
  return { userId: row.user.id, email: row.user.email, tokenId: row.id, upwork: accessOf(row.user).upwork };
}

// ------------------------------------------------------------------ the Tokens page

const select = {
  id: true,
  label: true,
  prefix: true,
  createdAt: true,
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
  copyId: true,
  user: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
  createdBy: { select: { email: true } },
} as const;

async function rows(where: { id?: string }) {
  const found = await prisma.upworkToken.findMany({
    where,
    orderBy: [{ revokedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
    select,
  });
  // PLAN.md §3 C: a token used with a betaU copy another user downloaded.
  const others = await copiesOfOthers(found.map((row) => ({ id: row.id, userId: row.user.id, copyId: row.copyId })));
  return found.map((row) => ({
    copyOf: others[row.id] ?? null,
    id: row.id,
    label: row.label,
    prefix: row.prefix,
    user: {
      id: row.user.id,
      email: row.user.email,
      name: [row.user.profile?.firstName, row.user.profile?.lastName].filter(Boolean).join(' ') || row.user.email,
    },
    createdBy: row.createdBy?.email ?? null,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  }));
}

export const listTokens = () => rows({});

/** For betaU: whose token it is, until when it works, and (PLAN.md §3 C) the newest betaU on romva. */
export async function describeToken(id: string) {
  const [item] = await rows({ id });
  if (!item) throw new UnauthorizedError('This Upwork token was revoked or does not exist.');
  const latest = await latestBuild();
  return { label: item.label, expiresAt: item.expiresAt, user: item.user, latestBetaU: latest?.version ?? null };
}

/** A new token for an Upwork user. The token itself is in this answer only. */
export async function createToken(createdById: string, input: CreateUpworkTokenInput) {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { status: true, role: true, remoteAccess: true, upworkRole: true, superAdmin: true },
  });
  if (!user) throw new NotFoundError('No such user.');
  if (user.status !== 'ACTIVE' || accessOf(user).upwork === 'none') {
    throw new BadRequestError('This account has no Upwork access. Give it access on the Users page first.');
  }
  const token = `${UPWORK_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const { id } = await prisma.upworkToken.create({
    data: {
      userId: input.userId,
      label: input.label,
      tokenHash: hash(token),
      prefix: token.slice(0, 10),
      createdById,
      expiresAt: new Date(Date.now() + input.expiresInDays * 86_400_000),
    },
    select: { id: true },
  });
  const [item] = await rows({ id });
  return { token, item };
}

/** Stops working at once. */
export async function revokeToken(id: string): Promise<void> {
  const { count } = await prisma.upworkToken.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
  if (count === 0 && !(await prisma.upworkToken.findUnique({ where: { id }, select: { id: true } }))) {
    throw new NotFoundError('No such token.');
  }
}
