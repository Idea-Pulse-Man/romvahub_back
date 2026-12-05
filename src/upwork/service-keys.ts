/**
 * Each user's own keys (Remote → Settings → My API keys, Upwork → My profile):
 * for the contact services (Hunter, Tavily, Prospeo, Icypeas) and for the AIs'
 * APIs (OpenAI, Gemini, Anthropic, DeepSeek). Who else may use a key — one an
 * admin shares, or a user's key an admin controls — and which one a search
 * uses is decided in `keys/key-access.ts`.
 *
 * A key is encrypted (`crypto/secret-box.ts`) and never leaves the server: the
 * API shows its last 4 characters and what its account says — credits left,
 * the plan's amount, when they renew — read when it is saved, on Refresh and
 * after each use. A key the service refuses is not saved; one it cannot check
 * now is saved as "not checked yet".
 */
import { decryptSecret, encryptSecret } from '../crypto/secret-box.js';
import { BadRequestError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { AI_KEY_SERVICE, AiKeyError, checkAiKey, type AiKeyService, type AiSite } from '../ai/web-search/index.js';
import { effectiveShare, keyFinds, loadPerson, markUsed, shareChoices, type KeyFinds, type KeyPerson, type ShareWith } from '../keys/key-access.js';

export const CONTACT_SERVICES = ['hunter', 'tavily', 'prospeo', 'icypeas'] as const;
export type ContactService = (typeof CONTACT_SERVICES)[number];
export const AI_SERVICES = ['openai', 'gemini', 'anthropic', 'deepseek', 'xai'] as const satisfies readonly AiKeyService[];
export const KEY_SERVICES = [...CONTACT_SERVICES, ...AI_SERVICES] as const;
export type KeyService = (typeof KEY_SERVICES)[number];

export const SERVICE_NAMES: Record<KeyService, string> = {
  hunter: 'Hunter',
  tavily: 'Tavily',
  prospeo: 'Prospeo',
  icypeas: 'Icypeas',
  openai: 'OpenAI',
  gemini: 'Gemini',
  anthropic: 'Anthropic',
  deepseek: 'DeepSeek',
  xai: 'xAI (Grok)',
};

const SITE_OF_KEY = Object.fromEntries(Object.entries(AI_KEY_SERVICE).map(([site, key]) => [key, site])) as Record<AiKeyService, AiSite>;

/** Left of the plan at or below this share: "credits low" (Telegram, and the page). */
export const LOW_SHARE = 0.1;

const TIMEOUT_MS = 15_000;

/** The service refused the key (do not save it). */
export class KeyRefused extends Error {}
/** The service could not be reached (save it, not checked yet). */
export class ServiceDown extends Error {}

export interface Account {
  remaining: number | null;
  limit: number | null;
  unit: string | null;
  resetAt: Date | null;
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const num = (value: unknown): number | null => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const date = (value: unknown): Date | null => {
  if (typeof value !== 'string' || !value.trim()) return null;
  const at = new Date(value.trim().replace(' ', 'T'));
  return Number.isNaN(at.getTime()) ? null : at;
};

/** One account call. The key is in a header, never in the URL or an error. */
async function get(name: string, url: string, init: RequestInit): Promise<{ status: number; body: Json }> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new ServiceDown(`${name} could not be reached.`);
  }
  const body = obj(await response.json().catch(() => null));
  if (response.status >= 500) throw new ServiceDown(`${name} has a problem now (${response.status}).`);
  if (response.status === 429) throw new ServiceDown(`${name}: too many requests now.`);
  return { status: response.status, body };
}

/** What the service's account says about this key: credits left and the plan's amount. */
export async function readAccount(service: KeyService, key: string, accountEmail: string | null): Promise<Account> {
  const none: Account = { remaining: null, limit: null, unit: null, resetAt: null };
  switch (service) {
    case 'hunter': {
      const { status, body } = await get('Hunter', 'https://api.hunter.io/v2/account', { headers: { 'X-API-KEY': key } });
      if (status === 401 || status === 403) throw new KeyRefused('Hunter refused this key.');
      if (status !== 200) throw new ServiceDown(`Hunter answered ${status}.`);
      const data = obj(body['data']);
      const requests = obj(data['requests']);
      // One pool of credits on some plans, else searches (Domain Search and Email Finder use them).
      const pool = obj(requests['credits'] ?? requests['searches']);
      const used = num(pool['used']);
      const available = num(pool['available']);
      return {
        remaining: num(pool['remaining']) ?? (available !== null && used !== null ? available - used : null),
        limit: available,
        unit: null,
        resetAt: date(data['reset_date']),
      };
    }
    case 'tavily': {
      const { status, body } = await get('Tavily', 'https://api.tavily.com/usage', { headers: { authorization: `Bearer ${key}` } });
      if (status === 401 || status === 403) throw new KeyRefused('Tavily refused this key.');
      if (status !== 200) throw new ServiceDown(`Tavily answered ${status}.`);
      const own = obj(body['key']);
      const account = obj(body['account']);
      const keyLimit = num(own['limit']);
      if (keyLimit !== null) return { ...none, remaining: keyLimit - (num(own['usage']) ?? 0), limit: keyLimit };
      const planLimit = num(account['plan_limit']);
      if (planLimit === null) return none;
      return { ...none, remaining: planLimit - (num(account['plan_usage']) ?? 0), limit: planLimit };
    }
    case 'prospeo': {
      const { status, body } = await get('Prospeo', 'https://api.prospeo.io/account-information', { headers: { 'X-KEY': key } });
      if (status === 401 || status === 403 || body['error_code'] === 'INVALID_API_KEY') throw new KeyRefused('Prospeo refused this key.');
      if (status !== 200 || body['error'] === true) throw new ServiceDown(`Prospeo answered ${status}.`);
      const data = obj(body['response']);
      const remaining = num(data['remaining_credits']);
      const used = num(data['used_credits']);
      return {
        remaining,
        limit: remaining !== null && used !== null ? remaining + used : null,
        unit: null,
        resetAt: date(data['next_quota_renewal_date']),
      };
    }
    case 'icypeas': {
      const { status, body } = await get('Icypeas', 'https://app.icypeas.com/api/a/actions/subscription-information', {
        method: 'POST',
        headers: { authorization: key, 'content-type': 'application/json' },
        body: JSON.stringify({ email: accountEmail ?? '' }),
      });
      if (status === 401 || status === 403) throw new KeyRefused('Icypeas refused this key, or the email is not its account’s.');
      if (status !== 200 || body['success'] === false) throw new KeyRefused('Icypeas did not accept this key with this email.');
      // Credits bought or given never expire: no plan amount, so "low" is judged against the most seen.
      return { ...none, remaining: num(body['credits']) };
    }
    default: {
      try {
        const check = await checkAiKey(SITE_OF_KEY[service], key);
        return check.balance ? { ...none, remaining: check.balance.amount, unit: check.balance.currency } : none;
      } catch (error) {
        if (error instanceof AiKeyError) throw new KeyRefused(error.message);
        throw new ServiceDown(error instanceof Error ? error.message : `${SERVICE_NAMES[service]} could not be reached.`);
      }
    }
  }
}

// ------------------------------------------------------------------ the keys

type KeyRow = NonNullable<Awaited<ReturnType<typeof prisma.userServiceKey.findUnique>>>;

export interface KeyView {
  /** The saved key's id (to pick it), null when none is saved. */
  id: string | null;
  service: KeyService;
  name: string;
  kind: 'contact' | 'ai';
  saved: boolean;
  last4: string | null;
  accountEmail: string | null;
  /** Prospeo: what a search asks for (email: 1 credit; phone: 10, only when one is found). Null for the others. */
  finds: KeyFinds | null;
  remaining: number | null;
  limit: number | null;
  unit: string | null;
  resetAt: string | null;
  checkedAt: string | null;
  problem: string | null;
  /** 10% or less of the plan left, or none. */
  low: boolean;
  empty: boolean;
  /** Who else uses it (`key-access.ts`): me, remote, upwork or all — the one in force. */
  shareWith: ShareWith;
  /** Who used it last (the owner shows as themselves), and when. */
  lastUsedBy: string | null;
  lastUsedAt: string | null;
}

export const isLow = (row: Pick<KeyRow, 'remaining' | 'limit' | 'unit'>) =>
  row.remaining !== null && !row.unit && (row.remaining <= 0 || (row.limit !== null && row.limit > 0 && row.remaining <= row.limit * LOW_SHARE));

function view(service: KeyService, row: KeyRow | undefined, owner?: KeyPerson | null, usedBy?: string | null): KeyView {
  const kind = (CONTACT_SERVICES as readonly string[]).includes(service) ? 'contact' : 'ai';
  if (!row) {
    return {
      id: null, service, name: SERVICE_NAMES[service], kind, saved: false, last4: null, accountEmail: null,
      finds: service === 'prospeo' ? 'email' : null, remaining: null,
      limit: null, unit: null, resetAt: null, checkedAt: null, problem: null, low: false, empty: false,
      shareWith: 'me', lastUsedBy: null, lastUsedAt: null,
    };
  }
  return {
    id: row.id,
    service,
    name: SERVICE_NAMES[service],
    kind,
    saved: true,
    last4: row.last4,
    accountEmail: row.accountEmail,
    finds: service === 'prospeo' ? keyFinds(row.finds) : null,
    remaining: row.remaining,
    limit: row.limit,
    unit: row.unit,
    resetAt: row.resetAt?.toISOString() ?? null,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    problem: row.problem,
    low: isLow(row),
    empty: row.remaining !== null && !row.unit && row.remaining <= 0,
    shareWith: owner ? effectiveShare(owner, row.shareWith) : 'me',
    lastUsedBy: usedBy ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

/** The names of the people who used these keys last. */
async function usersOf(rows: KeyRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((row) => row.lastUsedById).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map();
  const users = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } },
  });
  return new Map(users.map((u) => [u.id, `${u.profile?.firstName ?? ''} ${u.profile?.lastName ?? ''}`.trim() || u.email]));
}

async function viewOne(userId: string, service: KeyService, row: KeyRow | null): Promise<KeyView> {
  if (!row) return view(service, undefined);
  const [owner, names] = await Promise.all([loadPerson(userId), usersOf([row])]);
  return view(service, row, owner, row.lastUsedById ? names.get(row.lastUsedById) : null);
}

export async function keysView(userId: string): Promise<KeyView[]> {
  const rows = await prisma.userServiceKey.findMany({ where: { userId } });
  const [owner, names] = await Promise.all([loadPerson(userId), usersOf(rows)]);
  return KEY_SERVICES.map((service) => {
    const row = rows.find((r) => r.service === service);
    return view(service, row, owner, row?.lastUsedById ? names.get(row.lastUsedById) : null);
  });
}

/** Called after each account read (Telegram's "credits low"); set by `telegram/upwork-alerts.ts`. */
export const keyHooks: { creditsRead?: (row: KeyRow) => Promise<void> } = {};

async function stored(userId: string, service: KeyService, data: Partial<KeyRow>) {
  const row = await prisma.userServiceKey.update({ where: { userId_service: { userId, service } }, data });
  if (keyHooks.creditsRead) {
    await keyHooks.creditsRead(row).catch((error: unknown) =>
      logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Credits alert failed'),
    );
  }
  return row;
}

const cleanKey = (key: string) => key.trim().replace(/^Bearer\s+/i, '');

/** Checks that the owner may share this way (an admin of the area; the Super Admin or an admin of both for all). */
async function checkShare(userId: string, shareWith: ShareWith): Promise<void> {
  if (shareWith === 'me') return;
  const owner = await loadPerson(userId);
  if (!owner || !shareChoices(owner).includes(shareWith)) {
    const area = shareWith === 'remote' ? 'Remote' : 'Upwork';
    throw new BadRequestError(
      shareWith === 'all'
        ? 'Only the Super Admin, or an admin of both areas, can share a key with everyone.'
        : `Only a ${area} Admin can share a key with ${area} users.`,
    );
  }
}

/**
 * Saves (or replaces) a key, after asking its service. Refused: not saved, and the service's reason.
 * `shareWith`: who else uses it (left out: unchanged, or "Only me" for a new key).
 */
export async function saveKey(
  userId: string,
  service: KeyService,
  input: { key: string; accountEmail?: string | null; shareWith?: ShareWith | null },
): Promise<KeyView> {
  if (input.shareWith) await checkShare(userId, input.shareWith);
  const key = cleanKey(input.key);
  const accountEmail = service === 'icypeas' ? input.accountEmail?.trim().toLowerCase() || null : null;
  if (service === 'icypeas' && !accountEmail) throw new BadRequestError('Icypeas also needs the email of its account.');
  let account: Account | null = null;
  let problem: string | null = null;
  try {
    account = await readAccount(service, key, accountEmail);
  } catch (error) {
    if (error instanceof KeyRefused) throw new BadRequestError(error.message);
    problem = `Not checked yet: ${error instanceof Error ? error.message : 'the service could not be reached.'}`;
  }
  const previous = await prisma.userServiceKey.findUnique({ where: { userId_service: { userId, service } } });
  const data = {
    keyEncrypted: encryptSecret(key),
    last4: key.slice(-4),
    accountEmail,
    remaining: account?.remaining ?? null,
    limit: account ? (service === 'icypeas' ? account.remaining : account.limit) : null,
    unit: account?.unit ?? null,
    resetAt: account?.resetAt ?? null,
    checkedAt: account ? new Date() : null,
    problem,
    // A new key: its credits are new too.
    lowSentAt: previous && previous.keyEncrypted && decryptSecret(previous.keyEncrypted) === key ? previous.lowSentAt : null,
  };
  const share = input.shareWith ? { shareWith: input.shareWith } : {};
  await prisma.userServiceKey.upsert({
    where: { userId_service: { userId, service } },
    create: { userId, service, ...data, ...share },
    update: { ...data, ...share },
  });
  const row = await stored(userId, service, {});
  logger.info({ userId, service, checked: Boolean(account) }, 'A service key was saved');
  return viewOne(userId, service, row);
}

/** Changes who else uses a saved key. */
export async function shareKey(userId: string, service: KeyService, shareWith: ShareWith): Promise<KeyView> {
  await checkShare(userId, shareWith);
  const { count } = await prisma.userServiceKey.updateMany({ where: { userId, service }, data: { shareWith } });
  if (count === 0) throw new BadRequestError(`No ${SERVICE_NAMES[service]} key is saved.`);
  return viewOne(userId, service, await prisma.userServiceKey.findUnique({ where: { userId_service: { userId, service } } }));
}

/** Prospeo: what a search with this key asks for. */
export async function setFinds(userId: string, service: KeyService, finds: KeyFinds): Promise<KeyView> {
  if (service !== 'prospeo') throw new BadRequestError('Only a Prospeo key finds the email or the phone.');
  const { count } = await prisma.userServiceKey.updateMany({ where: { userId, service }, data: { finds } });
  if (count === 0) throw new BadRequestError(`No ${SERVICE_NAMES[service]} key is saved.`);
  return viewOne(userId, service, await prisma.userServiceKey.findUnique({ where: { userId_service: { userId, service } } }));
}

export async function removeKey(userId: string, service: KeyService): Promise<void> {
  await prisma.userServiceKey.deleteMany({ where: { userId, service } });
}

/** Reads the account again (Refresh, and after a use). */
export async function refreshKey(userId: string, service: KeyService): Promise<KeyView> {
  const row = await prisma.userServiceKey.findUnique({ where: { userId_service: { userId, service } } });
  const key = decryptSecret(row?.keyEncrypted);
  if (!row || !key) throw new BadRequestError(`No ${SERVICE_NAMES[service]} key is saved.`);
  try {
    const account = await readAccount(service, key, row.accountEmail);
    const limit = service === 'icypeas' ? Math.max(row.limit ?? 0, account.remaining ?? 0) || null : account.limit;
    return viewOne(userId, service, await stored(userId, service, { ...account, limit, checkedAt: new Date(), problem: null }));
  } catch (error) {
    const problem = error instanceof KeyRefused ? error.message : `Not checked: ${error instanceof Error ? error.message : 'unknown'}`;
    return viewOne(userId, service, await stored(userId, service, { problem }));
  }
}

/** The key a search used (`keyToUse`): whose it is. */
export interface UsedKey {
  id: string;
  ownerId: string;
}

/**
 * After a search by `byUserId` used the key: who used it is noted, and its
 * credits are read again in the background (on the owner's key).
 */
export function afterUse(key: UsedKey, service: KeyService, byUserId: string): void {
  void markUsed(key.id, byUserId)
    .then(() => refreshKey(key.ownerId, service))
    .catch((error: unknown) =>
      logger.warn({ service, why: error instanceof Error ? error.message : String(error) }, 'Credits could not be read after a search'),
    );
}

/** A search found the key refused, or its credits gone: noted on the key, so its owner's page says so. */
export async function keyProblem(key: UsedKey, problem: string): Promise<void> {
  await prisma.userServiceKey.updateMany({ where: { id: key.id }, data: { problem } });
}
