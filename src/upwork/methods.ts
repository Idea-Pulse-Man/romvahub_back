/**
 * AI per method (Upwork → My profile → AI per method; UPWORK-PROPOSAL-PLAN.md
 * part B).
 *
 * Each thing romva asks an AI is a method: the quick find after each saved
 * job (and its backup, 2026-12-08), Find people, Find contact info with an AI,
 * and the four proposal steps.
 * For each, the user picks the AI and how it runs: `window` (betaU asks in the
 * user's own browser, free) or `key` (an API key, paid). They also pick the
 * key, the models, and, for proposal step 1, web search.
 *
 * The rule: **an API key runs only the methods the user put it on.** Until
 * 2026-12-06 a saved key, or one an admin shared, was used by every method of
 * its AI as soon as it existed. Now nothing paid runs unless a method names
 * the key. A method goes back to the window when its key is gone (removed, no
 * longer shared) or has reached its monthly cap (`monthlyCap` on the key, every
 * user's runs together).
 *
 * The AI of the quick find, Find people and contact search stays in the old
 * columns (`quickFind`, `preferredAi`, and `defaultService` when it is an AI),
 * because older pages still write them. `methods` keeps the rest. A method's
 * saved key and models count only while its AI is the one they were saved for.
 */
import { BadRequestError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AI_KEY_SERVICE, AI_NAMES, AI_SITES, AiError, AiKeyError, WEB_SEARCH_MODELS, type AiSite, type SearchLevel } from '../ai/web-search/index.js';
import { keysToTry, usableKeys, withFallback, type ResolvedKey, type UsableKey } from '../keys/key-access.js';
import { apiOf, obj, resolveModels, windowOf, type ApiEffort, type ApiPick, type WindowPick } from './ai-models.js';
import { reportProblem } from './problems.js';

export const METHODS = ['quickFind', 'quickFindBackup', 'findPeople', 'contactAi', 'proposal1', 'proposal2', 'proposal3', 'proposal4'] as const;
export type Method = (typeof METHODS)[number];

export const PROPOSAL_STEPS = [1, 2, 3, 4] as const;
export type ProposalStep = (typeof PROPOSAL_STEPS)[number];
export const stepMethod = (step: ProposalStep): Method => `proposal${step}` as Method;

export const METHOD_NAMES: Record<Method, string> = {
  quickFind: 'Quick find',
  quickFindBackup: 'Quick find · backup',
  findPeople: 'Find people',
  contactAi: 'Find contact info (AI)',
  proposal1: 'Proposal 1 · Reference work',
  proposal2: 'Proposal 2 · Write',
  proposal3: 'Proposal 3 · Hand-written',
  proposal4: 'Proposal 4 · Spam clean',
};

/** How hard each method's AI works unless the user chose models: the quick find and the spam clean are light. */
export const METHOD_LEVEL: Record<Method, SearchLevel> = {
  quickFind: 'light',
  quickFindBackup: 'light',
  findPeople: 'deep',
  contactAi: 'deep',
  proposal1: 'deep',
  proposal2: 'deep',
  proposal3: 'deep',
  proposal4: 'light',
};

/** The quick find's AI when the user chose none: Gemini (its own Google Search). */
const QUICK_FIND_DEFAULT: AiSite = 'gemini';
/** Every other method's AI when the user chose none. */
const FIRST_AI: AiSite = 'chatgpt';

export type MethodVia = 'window' | 'key';

/**
 * Proposal step 4 (spam clean), 2026-12-07: `rules` (romva takes the spam out by
 * itself, free and at once: the default), `ai` (the AI set here), or `with3` (in
 * step 3's run: its question gets step 4's prompt too, one run fewer; then the
 * rules on its answer).
 */
export const CLEAN_MODES = ['rules', 'ai', 'with3'] as const;
export type CleanMode = (typeof CLEAN_MODES)[number];

export interface MethodSetting {
  /** The AI; `off` only for the quick find and its backup. */
  site: AiSite | 'off';
  /** `window`: betaU asks in the user's browser (free). `key`: an API key (paid). */
  via: MethodVia;
  /** The key picked (own, provided by an admin, or an admin's user's). Null with `key`: the user's own. */
  keyId: string | null;
  /** What betaU picks in the AI's page. */
  window: WindowPick;
  /** The model and effort asked with the key. */
  api: ApiPick;
  /** Looks on the web: the searches always; proposal step 1 when switched on; steps 2–4 never. */
  webSearch: boolean;
  /** Proposal step 4 only: how it runs (`CleanMode`); every other method `ai`. */
  clean: CleanMode;
}
export type Methods = Record<Method, MethodSetting>;

const isAi = (value: unknown): value is AiSite => typeof value === 'string' && (AI_SITES as readonly string[]).includes(value);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The quick find (and its backup), Find people and the contact search look on the web; the proposal steps write. */
const isSearch = (method: Method) => method === 'quickFind' || method === 'quickFindBackup' || method === 'findPeople' || method === 'contactAi';

/** The methods that may be off: the quick find, and its backup (off unless the user picks an AI). */
const canBeOff = (method: Method) => method === 'quickFind' || method === 'quickFindBackup';

/** A proposal step's models when the user chose none: some thinking to write, little to clean. */
function proposalModels(method: Method, site: AiSite): { window: WindowPick; api: ApiPick } {
  const light = METHOD_LEVEL[method] === 'light';
  const window: Record<AiSite, WindowPick> = {
    chatgpt: { model: 'GPT-6.2 Sol', effort: light ? 'low' : 'medium' },
    claude: { thinking: method === 'proposal2' },
    deepseek: { deepThink: false, search: false },
    gemini: {},
    grok: {},
  };
  const effort: Record<AiSite, ApiEffort> = {
    chatgpt: light ? 'low' : 'medium',
    gemini: light ? 'none' : 'low',
    claude: light ? 'low' : 'medium',
    deepseek: 'none',
    grok: 'low',
  };
  return { window: window[site], api: { model: WEB_SEARCH_MODELS[site][METHOD_LEVEL[method]], effort: effort[site] } };
}

/** The models a method asks `site` with when nothing is saved for it: a search's per-level choice (AI models), a proposal step's own. */
function baseModels(method: Method, site: AiSite, aiModels: unknown): { window: WindowPick; api: ApiPick } {
  return isSearch(method) ? resolveModels(aiModels)[METHOD_LEVEL[method]][site] : proposalModels(method, site);
}

const SELECT = { preferredAi: true, defaultService: true, quickFind: true, aiModels: true, methods: true } as const;
type SettingsRow = {
  preferredAi: string | null;
  defaultService: string | null;
  quickFind: string | null;
  aiModels: Prisma.JsonValue | null;
  methods: Prisma.JsonValue | null;
};

const settingsRow = (userId: string): Promise<SettingsRow | null> =>
  prisma.upworkUserSettings.findUnique({ where: { userId }, select: SELECT });

/** The AI a method asks: the old columns for the three searches, else what was saved, else the default. */
function siteOf(method: Method, row: SettingsRow | null, stored: Record<string, unknown>): AiSite | 'off' {
  const saved = isAi(stored['site']) ? stored['site'] : null;
  switch (method) {
    case 'quickFind':
      if (row?.quickFind === 'off') return 'off';
      return isAi(row?.quickFind) ? row.quickFind : (saved ?? QUICK_FIND_DEFAULT);
    case 'quickFindBackup':
      // 2026-12-08: the AI that takes a job while the quick find's own AI is busy with another
      // (or could not answer). Off until the user picks one.
      return saved ?? 'off';
    case 'findPeople':
      return isAi(row?.preferredAi) ? row.preferredAi : (saved ?? FIRST_AI);
    case 'contactAi':
      return isAi(row?.defaultService) ? row.defaultService : (saved ?? (isAi(row?.preferredAi) ? row.preferredAi : FIRST_AI));
    default:
      return saved ?? FIRST_AI;
  }
}

/** Every method's setting from the saved row; what is missing or not allowed is the default (the window). */
export function resolveMethods(row: SettingsRow | null): Methods {
  const all = obj(row?.methods);
  const out = {} as Methods;
  for (const method of METHODS) {
    const stored = obj(all[method]);
    const site = siteOf(method, row, stored);
    const ai = site === 'off' ? QUICK_FIND_DEFAULT : site;
    const base = baseModels(method, ai, row?.aiModels ?? null);
    // What was kept for this method counts only for the AI it was saved with.
    const same = site !== 'off' && stored['site'] === site;
    out[method] = {
      site,
      via: same && stored['via'] === 'key' ? 'key' : 'window',
      keyId: same && stored['via'] === 'key' && typeof stored['keyId'] === 'string' && UUID.test(stored['keyId']) ? stored['keyId'] : null,
      window: same ? windowOf(ai, obj(stored['window']), base.window) : base.window,
      api: same ? apiOf(ai, obj(stored['api']), base.api) : base.api,
      // Proposal step 1 finds reference solutions on the web: it always searches (2026-12-07).
      webSearch: method === 'proposal1' || isSearch(method),
      clean: method === 'proposal4' ? cleanOf(stored) : 'ai',
    };
  }
  return out;
}

/**
 * Step 4's mode as saved. Saved before 2026-12-07 (no mode): the rules, unless a
 * key was put on it then (the user chose to pay for it: the AI stays).
 */
function cleanOf(stored: Record<string, unknown>): CleanMode {
  const mode = stored['clean'];
  if (typeof mode === 'string' && (CLEAN_MODES as readonly string[]).includes(mode)) return mode as CleanMode;
  return stored['via'] === 'key' ? 'ai' : 'rules';
}

export async function methodsOf(userId: string): Promise<Methods> {
  return resolveMethods(await settingsRow(userId));
}

// ------------------------------------------------------------------ saving

export interface MethodInput {
  site?: AiSite | 'off';
  via?: MethodVia;
  keyId?: string | null;
  window?: Record<string, unknown>;
  api?: Record<string, unknown>;
  webSearch?: boolean;
  /** Proposal step 4 only. Left out with an AI or a key given: `ai`. */
  clean?: CleanMode;
}

/**
 * Saves the methods given (each only what is given). Another AI starts in the
 * window with its own default models, until a key of that AI is picked. A key
 * must be one the user may use for that AI.
 */
export async function saveMethods(userId: string, input: Partial<Record<Method, MethodInput>>): Promise<Record<Method, MethodView>> {
  const row = await settingsRow(userId);
  const now = resolveMethods(row);
  const next: Record<string, unknown> = { ...obj(row?.methods) };
  const legacy: { preferredAi?: string; quickFind?: string; defaultService?: string } = {};
  for (const method of METHODS) {
    const change = input[method];
    if (!change) continue;
    const site = change.site ?? now[method].site;
    if (site === 'off' && !canBeOff(method)) throw new BadRequestError(`${METHOD_NAMES[method]} cannot be off.`);
    const moved = site !== now[method].site;
    const ai = site === 'off' ? null : site;
    let via: MethodVia = ai ? (change.via ?? (moved ? 'window' : now[method].via)) : 'window';
    let keyId = via === 'key' ? (change.keyId !== undefined ? change.keyId : moved ? null : now[method].keyId) : null;
    if (ai && via === 'key' && keyId) {
      const usable = await usableKeys(userId, 'upwork', AI_KEY_SERVICE[ai]);
      if (!usable.some((key) => key.id === keyId)) throw new BadRequestError(`That key cannot be used for ${AI_NAMES[ai]}.`);
    }
    if (!ai) {
      via = 'window';
      keyId = null;
    }
    const base = ai ? baseModels(method, ai, row?.aiModels ?? null) : null;
    // Only models the user picked are kept (for the same AI): the rest follow the defaults, and the searches' AI models.
    const prev = obj(obj(row?.methods)[method]);
    const keep = prev['site'] === site;
    const windowIn = change.window ?? (keep ? prev['window'] : undefined);
    const apiIn = change.api ?? (keep ? prev['api'] : undefined);
    next[method] = {
      site,
      via,
      keyId,
      ...(ai && base && windowIn !== undefined ? { window: windowOf(ai, obj(windowIn), base.window) } : {}),
      ...(ai && base && apiIn !== undefined ? { api: apiOf(ai, obj(apiIn), base.api) } : {}),
      ...(method === 'proposal1' ? { webSearch: change.webSearch ?? now[method].webSearch } : {}),
      // Step 4: an AI or a key picked for it means the AI.
      ...(method === 'proposal4'
        ? { clean: change.clean ?? (change.site !== undefined || change.via !== undefined || change.keyId !== undefined ? 'ai' : now[method].clean) }
        : {}),
    };
    // The searches' AI also stays in its old column, which older pages read.
    if (change.site !== undefined) {
      if (method === 'findPeople' && ai) legacy.preferredAi = ai;
      if (method === 'quickFind') legacy.quickFind = site;
      // Find contact info's one click uses an AI only when the user's default is an AI: a service stays.
      if (method === 'contactAi' && ai && isAi(row?.defaultService)) legacy.defaultService = ai;
    }
  }
  const data = { methods: next as Prisma.InputJsonObject, ...legacy };
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return methodsView(userId);
}

// ------------------------------------------------------------------ which key, and the monthly cap

/**
 * The keys a user means by "my key" for one AI: the owner they picked for
 * that AI, else their own — the owner's keys in order, the default first.
 * Never an admin's key nobody picked.
 */
async function ownKeys(userId: string, service: string): Promise<ResolvedKey[]> {
  const usable = await usableKeys(userId, 'upwork', service);
  const choice = await prisma.userKeyChoice.findUnique({ where: { userId_service: { userId, service } }, select: { keyId: true } });
  const chosen = choice?.keyId ? usable.find((key) => key.id === choice.keyId) : undefined;
  const pick = chosen ?? usable.find((key) => key.kind === 'own');
  if (!pick) return [];
  // The owner's default first (not the very key the choice was saved with).
  const first = usable.find((key) => key.ownerId === pick.ownerId && key.kind === pick.kind) ?? pick;
  return keysToTry(userId, 'upwork', service, first.id);
}

/** The keys after the first that are not at their monthly cap: the backups of a run. */
async function backupsOf(keys: ResolvedKey[]): Promise<ResolvedKey[]> {
  const out: ResolvedKey[] = [];
  for (const key of keys.slice(1)) if (!(await capOf(key.id)).reached) out.push(key);
  return out;
}

/** "2026-12": the month a run counts in (UTC). */
export const monthOf = (at = new Date()) => at.toISOString().slice(0, 7);

const monthName = (at = new Date()) => at.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });

export interface KeyCap {
  cap: number | null;
  /** This month's runs on the key, by every user. */
  runs: number;
  reached: boolean;
}

export async function capOf(keyId: string): Promise<KeyCap> {
  const row = await prisma.userServiceKey.findUnique({ where: { id: keyId }, select: { monthlyCap: true } });
  if (row?.monthlyCap === null || row?.monthlyCap === undefined) return { cap: null, runs: 0, reached: false };
  const sum = await prisma.upworkKeyUse.aggregate({ where: { keyId, month: monthOf() }, _sum: { runs: true } });
  const runs = sum._sum.runs ?? 0;
  return { cap: row.monthlyCap, runs, reached: runs >= row.monthlyCap };
}

const capText = (site: AiSite, cap: number) => `${AI_KEY_SERVICE[site]} · ${cap} runs (${monthName()})`;

// ------------------------------------------------------------------ the route of one run

export interface Route {
  method: Method;
  site: AiSite;
  /** `tab`: betaU's window; `api`: the key. */
  via: 'tab' | 'api';
  /** With `api`: the key (null: none, and the caller says so). */
  key: ResolvedKey | null;
  /** With `api`: the same owner's next keys of the AI, each used when the one before fails (`withFallback`). */
  backups: ResolvedKey[];
  level: SearchLevel;
  window: WindowPick;
  api: ApiPick;
  webSearch: boolean;
  /** The method is set to a key that cannot be used now: `gone` (removed, no longer shared) or at its monthly `cap`. */
  fellBack: 'gone' | 'cap' | null;
}

/** A run's choice for this once (the ▾ menu): another AI, the window, or a key. Left out: the method's own. */
export interface RouteInput {
  site?: AiSite | null;
  via?: 'api' | 'tab' | null;
  keyId?: string | null;
}

/**
 * How one run of `method` asks: its AI, the window or a key, and the models.
 * The method's key only when the method is set to it and the run is on the
 * method's own AI; another AI picked for one run asks in the window unless a
 * key is picked with it. Null: the quick find is off.
 */
export async function routeFor(userId: string, method: Method, given: RouteInput = {}): Promise<Route | null> {
  const row = await settingsRow(userId);
  const setting = resolveMethods(row)[method];
  const site = given.site ?? (setting.site === 'off' ? null : setting.site);
  if (!site) return null;
  const same = site === setting.site;
  const models = same ? setting : baseModels(method, site, row?.aiModels ?? null);
  const base = {
    method,
    site,
    level: METHOD_LEVEL[method],
    window: windowFor(method, site, models.window, setting.webSearch),
    api: models.api,
    webSearch: setting.webSearch,
    fellBack: null,
  };
  const service = AI_KEY_SERVICE[site];
  if (given.via === 'tab') return { ...base, via: 'tab', key: null, backups: [] };
  if (given.via === 'api' || given.keyId) {
    // Picked for this one run: that key, else the user's own. A key at its cap is not used.
    const keys = given.keyId ? await keysToTry(userId, 'upwork', service, given.keyId) : await ownKeys(userId, service);
    const key = keys[0] ?? null;
    if (key) {
      const cap = await capOf(key.id);
      if (cap.reached) throw new BadRequestError(`This ${AI_NAMES[site]} key has used its ${cap.cap} runs for this month. Use the window, or raise its cap on My profile → Keys.`);
    }
    return { ...base, via: 'api', key, backups: await backupsOf(keys) };
  }
  if (!same || setting.via !== 'key') return { ...base, via: 'tab', key: null, backups: [] };
  const keys = setting.keyId ? await keysToTry(userId, 'upwork', service, setting.keyId).catch(() => []) : await ownKeys(userId, service);
  // The first key not at its cap: the method's own, else the next of the same owner.
  let start = -1;
  let capped: KeyCap | null = null;
  for (let i = 0; i < keys.length; i += 1) {
    const cap = await capOf(keys[i]!.id);
    if (!cap.reached) {
      start = i;
      break;
    }
    capped ??= cap;
  }
  if (keys.length === 0) return { ...base, via: 'tab', key: null, backups: [], fellBack: 'gone' };
  if (start < 0) {
    // Once per month and key (the problems alert), then the window until the month ends.
    await reportProblem(userId, 'key cap', capText(site, capped?.cap ?? 0));
    return { ...base, via: 'tab', key: null, backups: [], fellBack: 'cap' };
  }
  const rest = keys.slice(start);
  return { ...base, via: 'api', key: rest[0]!, backups: await backupsOf(rest) };
}

/** DeepSeek's window has a Search switch: a proposal step searches only when the method says so. */
function windowFor(method: Method, site: AiSite, window: WindowPick, webSearch: boolean): WindowPick {
  return site === 'deepseek' && !isSearch(method) ? { ...window, search: webSearch } : window;
}

/** What betaU picks in the AI's window for one run of `method` on `site` (a task's `choice`), and whether it searches. */
export async function windowChoice(userId: string, method: Method, site: AiSite): Promise<{ window: WindowPick; webSearch: boolean }> {
  const row = await settingsRow(userId);
  const setting = resolveMethods(row)[method];
  const window = site === setting.site ? setting.window : baseModels(method, site, row?.aiModels ?? null).window;
  return { window: windowFor(method, site, window, setting.webSearch), webSearch: setting.webSearch };
}

/** An AI's API failure that another key may not have: the key refused, no credits, too many requests. */
export function aiKeyProblem(error: unknown): string | null {
  if (error instanceof AiKeyError) return error.message;
  if (error instanceof AiError && error.limited) return error.message;
  return null;
}

/**
 * Runs `work` on the route's key and, while a key fails (`aiKeyProblem`), on
 * its backups in turn: each run is counted on the key it ran on, and
 * `route.key` is always the key in use (the one that answered, or failed last).
 */
export async function onRouteKeys<T>(route: Route & { key: ResolvedKey }, userId: string, work: (key: ResolvedKey) => Promise<T>): Promise<T> {
  const keys = [route.key, ...route.backups];
  const { result } = await withFallback(
    keys,
    async (key) => {
      route.key = key;
      await countRun(route, userId);
      return work(key);
    },
    aiKeyProblem,
  );
  return result;
}

/** One run on a key: counted for its month (My profile → Keys, and the cap). Never fails the run. */
export async function countRun(route: Pick<Route, 'via' | 'key' | 'method'>, userId: string): Promise<void> {
  if (route.via !== 'api' || !route.key) return;
  const where = { keyId: route.key.id, userId, method: route.method, month: monthOf() };
  try {
    await prisma.upworkKeyUse.upsert({ where: { keyId_userId_method_month: where }, create: { ...where, runs: 1 }, update: { runs: { increment: 1 } } });
  } catch {
    // Made at the same moment by another run: count on it.
    await prisma.upworkKeyUse
      .update({ where: { keyId_userId_method_month: where }, data: { runs: { increment: 1 } } })
      .catch((error: unknown) => logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Upwork: a key run was not counted'));
  }
}

// ------------------------------------------------------------------ what the page shows

export interface MethodKey {
  id: string;
  service: string;
  last4: string;
  kind: UsableKey['kind'];
  ownerName: string;
}

export interface MethodView extends MethodSetting {
  name: string;
  /** The key the method runs on now; null: the window. */
  key: MethodKey | null;
  /** Set to a key that cannot be used now: `gone`, or at its monthly `cap`. It runs in the window meanwhile. */
  fellBack: 'gone' | 'cap' | null;
}

const keyView = (key: UsableKey): MethodKey => ({ id: key.id, service: key.service, last4: key.last4, kind: key.kind, ownerName: key.ownerName });

/** Every method as My profile shows it: the setting, the key in use, and why a key is not used. */
export async function methodsView(userId: string): Promise<Record<Method, MethodView>> {
  const methods = await methodsOf(userId);
  const usable = await usableKeys(userId, 'upwork');
  const choices = await prisma.userKeyChoice.findMany({ where: { userId }, select: { service: true, keyId: true } });
  const caps = new Map<string, KeyCap>();
  const out = {} as Record<Method, MethodView>;
  for (const method of METHODS) {
    const setting = methods[method];
    let key: MethodKey | null = null;
    let fellBack: MethodView['fellBack'] = null;
    if (setting.via === 'key' && setting.site !== 'off') {
      const service = AI_KEY_SERVICE[setting.site];
      const ofAi = usable.filter((k) => k.service === service);
      const chosen = choices.find((c) => c.service === service)?.keyId;
      const found = setting.keyId
        ? ofAi.find((k) => k.id === setting.keyId)
        : ((chosen ? ofAi.find((k) => k.id === chosen) : undefined) ?? ofAi.find((k) => k.kind === 'own'));
      if (!found) fellBack = 'gone';
      else {
        const cap = caps.get(found.id) ?? (await capOf(found.id));
        caps.set(found.id, cap);
        if (cap.reached) fellBack = 'cap';
        else key = keyView(found);
      }
    }
    out[method] = { ...setting, name: METHOD_NAMES[method], key, fellBack };
  }
  return out;
}

/** My profile → Keys: each AI key the user may use, its cap, this month's runs (every user), and the user's own runs per method. */
export async function keyUsesView(userId: string) {
  const month = monthOf();
  const usable = (await usableKeys(userId, 'upwork')).filter((key) => (Object.values(AI_KEY_SERVICE) as string[]).includes(key.service));
  const ids = usable.map((key) => key.id);
  const [rows, keys] = await Promise.all([
    prisma.upworkKeyUse.findMany({ where: { keyId: { in: ids }, month } }),
    prisma.userServiceKey.findMany({ where: { id: { in: ids } }, select: { id: true, monthlyCap: true } }),
  ]);
  return {
    month,
    keys: usable.map((key) => {
      const own = rows.filter((row) => row.keyId === key.id);
      const mine: Partial<Record<Method, number>> = {};
      for (const row of own) if (row.userId === userId) mine[row.method as Method] = (mine[row.method as Method] ?? 0) + row.runs;
      return {
        ...keyView(key),
        monthlyCap: keys.find((row) => row.id === key.id)?.monthlyCap ?? null,
        runs: own.reduce((sum, row) => sum + row.runs, 0),
        mine,
      };
    }),
  };
}

/** The owner sets (or, null, removes) the monthly cap of their own key (`keyId`; left out: every key of the service). */
export async function setMonthlyCap(userId: string, service: string, monthlyCap: number | null, keyId?: string | null): Promise<void> {
  const { count } = await prisma.userServiceKey.updateMany({ where: { userId, service, ...(keyId ? { id: keyId } : {}) }, data: { monthlyCap } });
  if (count === 0) throw new BadRequestError('No such key is saved.');
}
