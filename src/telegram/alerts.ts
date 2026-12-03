/**
 * Telegram alerts: one short line to the Profile's Telegram person (Edit Profile
 * → Telegram), from the Profile's own bot, when something needs them, with the
 * time (Eastern). An alert the Super Admin turned off is sent to nobody.
 *
 *   signout chatgpt · Dec 1 15:42 EST          an AI is signed out
 *   limited deepseek · Dec 1 15:42 EST         an AI is at its limit
 *   busy deepseek · Dec 1 15:42 EST            an AI said "busy" 3 times in a row
 *   verify human chatgpt · Dec 1 15:42 EST     a "verify you are human" check
 *   not working chatgpt · did not load · …     the AI page did not work, 3 times in a row
 *   need you auto-apply: #412 Acme · captcha · …   betaR left an application for the person
 *   need you resume: #412 Acme · maker stopped: … · …   the Resume maker stopped
 *   need you chatgpt sign-in: it asks for a code · …   the romva hub app's sign-in bot stopped
 *
 * An AI problem is sent once, not at every retry (`telegram_alerts` remembers
 * it per computer), and again only once it is over — that AI answered on that
 * computer — or nothing was heard of it for 12 hours. Nothing else is sent:
 * no "back" line, no buttons. Codes, links and contact details never go out.
 */
import type { Actor } from '../auth/actor.js';
import { assertBidAccess } from '../bids/bids.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { tokenOf } from './bots.js';
import { sendMessage, TelegramError } from './telegram.js';

// ---------------------------------------------------------------------------- the switches

/** Which alerts a Profile gets, and the defaults (Dry run / Submit-off: off, the user's choice 2026-12-01). */
export const ALERT_DEFAULTS = {
  /** An AI signed out. */
  signout: true,
  /** An AI at its limit, or busy 3 times in a row. */
  limited: true,
  /** An AI page that needs a look: "verify you are human", did not load, stuck. */
  page: true,
  /** Auto apply left an application for the person. */
  needYouApply: true,
  /** …also Dry run's "filled, press Submit yourself". */
  dryRun: false,
  /** …also "filled, Submit by itself is off". */
  submitOff: false,
  /** The Resume maker stopped (the Profile lacks its prompts). */
  needYouResume: true,
};
export type AlertSwitches = typeof ALERT_DEFAULTS;
export type AlertSwitch = keyof AlertSwitches;

/**
 * The Super Admin's switches (Super Admin → Telegram bots): what is turned off
 * for everybody, as { switch: false }. Missing: allowed.
 */
export async function remoteAllowed(): Promise<AlertSwitches> {
  const row = await prisma.serverSettings.findUnique({ where: { id: 1 }, select: { telegramRemoteAlerts: true } });
  const stored = (row?.telegramRemoteAlerts && typeof row.telegramRemoteAlerts === 'object' ? row.telegramRemoteAlerts : {}) as Record<string, unknown>;
  return Object.fromEntries(Object.keys(ALERT_DEFAULTS).map((key) => [key, stored[key] !== false])) as AlertSwitches;
}

/** The switches turned off for everybody. */
export const offSwitches = <T extends Record<string, boolean>>(allowed: T) =>
  (Object.keys(allowed) as Array<keyof T>).filter((key) => !allowed[key]);

export function switchesOf(saved: unknown): AlertSwitches {
  const stored = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>;
  const switches = { ...ALERT_DEFAULTS };
  for (const key of Object.keys(ALERT_DEFAULTS) as AlertSwitch[]) {
    if (typeof stored[key] === 'boolean') switches[key] = stored[key] as boolean;
  }
  return switches;
}

// ---------------------------------------------------------------------------- the time

const EASTERN = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'short',
});

/** "Dec 1 15:42 EST" (EDT in summer): when the alert goes out, in Eastern time (the user's choice). */
export function easternTime(date = new Date()): string {
  const part = Object.fromEntries(EASTERN.formatToParts(date).map((piece) => [piece.type, piece.value]));
  return `${part.month} ${part.day} ${part.hour}:${part.minute} ${part.timeZoneName}`;
}

// ---------------------------------------------------------------------------- AI problems

export type AiKind = 'signout' | 'limited' | 'busy' | 'verify' | 'notWorking';
export type AiSite = 'chatgpt' | 'claude' | 'gemini' | 'deepseek' | 'grok';

export interface AiProblem {
  kind: AiKind;
  site: AiSite;
  /** A page that did not work: what happened, in a few words ("did not load"). */
  detail?: string;
}

const SITES: Array<[AiSite, RegExp]> = [
  ['chatgpt', /chatgpt|openai/i],
  ['claude', /claude/i],
  ['gemini', /gemini/i],
  ['deepseek', /deepseek/i],
  ['grok', /grok/i],
];

const SITE_NAME = /\b(?:the\s+)?(?:chatgpt(?:\.com)?|claude(?:\.ai)?|gemini(?:\.google\.com)?|deepseek(?:\.com)?|chat\.deepseek\.com|grok(?:\.com)?|AI)\b\s*/gi;

/**
 * What the browser's (or the agent's) words say the AI's problem is: signed
 * out, its limit, busy, a "verify you are human" check, or a page that did not
 * work. Null when it is not about an AI site.
 */
export function classifyAiProblem(reason: string, givenSite?: string | null): AiProblem | null {
  const text = String(reason ?? '').trim();
  if (!text) return null;
  const site = (SITES.find(([id]) => id === givenSite)?.[0] ?? SITES.find(([, words]) => words.test(text))?.[0]) as AiSite | undefined;
  if (!site) return null;
  if (/not signed in|signed out|is not logged in|logged out|sign in to (chatgpt|claude|gemini|deepseek|grok)/i.test(text)) {
    return { kind: 'signout', site };
  }
  if (/(usage|daily|message|rate|request)s?\s.{0,20}limit|reached.{0,30}limit|limit.{0,20}reached|hit.{0,20}limit|too many (requests|messages)/i.test(text)) {
    return { kind: 'limited', site };
  }
  if (/server(s)? (is|are) busy|try again later|\bbusy\b/i.test(text)) return { kind: 'busy', site };
  if (/wants a "?verify you are human"? check/i.test(text)) return { kind: 'verify', site };
  // The first sentence, without the AI's name: "did not load", "tab was closed", "got stuck: no answer after 30 minutes".
  const first = (text.split(/(?<=[.!?])\s/)[0] ?? text).replace(/[.!?]+$/, '');
  const detail = /^could not work in/i.test(first) ? 'could not work in its tab' : first.replace(SITE_NAME, '').trim();
  return { kind: 'notWorking', site, ...(detail ? { detail: detail.slice(0, 80) } : {}) };
}

/** What a `telegram_alerts` row is about: an AI's problem, the Resume maker stopping, the sign-in bot stopping. */
type AlertKind = AiKind | 'stopped' | 'signin';

/** How many times in a row a problem is seen before it is sent: busy and a page that did not work can pass by themselves. */
const SEND_AT: Record<AlertKind, number> = { signout: 1, limited: 1, verify: 1, busy: 3, notWorking: 3, stopped: 1, signin: 1 };

const SWITCH_FOR: Record<AlertKind, AlertSwitch> = {
  signout: 'signout',
  limited: 'limited',
  busy: 'limited',
  verify: 'page',
  notWorking: 'page',
  stopped: 'needYouResume',
  // The sign-in bot stopping is the rest of a sign-out.
  signin: 'signout',
};

function aiLine(problem: AiProblem): string {
  switch (problem.kind) {
    case 'signout':
      return `signout ${problem.site}`;
    case 'limited':
      return `limited ${problem.site}`;
    case 'busy':
      return `busy ${problem.site}`;
    case 'verify':
      return `verify human ${problem.site}`;
    default:
      return `not working ${problem.site}${problem.detail ? ` · ${problem.detail}` : ''}`;
  }
}

// ---------------------------------------------------------------------------- sending

export interface Recipient {
  profileId: string;
  chatId: string;
  /** The Profile's bot's token. */
  token: string;
  switches: AlertSwitches;
}

/** The Profile's Telegram person, when connected (and the server has a bot). */
async function recipient(profileId: string | null | undefined): Promise<Recipient | null> {
  if (!profileId) return null;
  const row = await prisma.profile.findUnique({
    where: { id: profileId },
    select: { telegramChatId: true, telegramAlerts: true, telegramBot: true },
  });
  if (!row?.telegramChatId || !row.telegramBot?.enabled) return null;
  const token = tokenOf(row.telegramBot);
  if (!token) return null;
  const own = switchesOf(row.telegramAlerts);
  const allowed = await remoteAllowed();
  const switches = Object.fromEntries((Object.keys(own) as AlertSwitch[]).map((key) => [key, own[key] && allowed[key]])) as AlertSwitches;
  return { profileId, chatId: row.telegramChatId, token, switches };
}

/** The line, with the time, to the person. A chat that blocked the bot is disconnected. */
export async function deliver(to: Recipient, line: string): Promise<void> {
  try {
    await sendMessage(to.token, to.chatId, `${line} · ${easternTime()}`);
  } catch (error) {
    if (error instanceof TelegramError && (error.status === 403 || /chat not found/i.test(error.message))) {
      await prisma.profile
        .updateMany({ where: { id: to.profileId, telegramChatId: to.chatId }, data: { telegramChatId: null, telegramName: null } })
        .catch(() => undefined);
      logger.warn({ profileId: to.profileId, why: error.message }, 'Telegram: the person blocked the bot or left; Profile disconnected');
    }
    throw error;
  }
}

let lastPrune = 0;
/** Problems nothing was heard of for 12 hours: forgotten, so a new one is sent again. */
async function prune(): Promise<void> {
  if (Date.now() - lastPrune < 10 * 60_000) return;
  lastPrune = Date.now();
  await prisma.telegramAlert.deleteMany({ where: { updatedAt: { lt: new Date(Date.now() - 12 * 60 * 60_000) } } });
}

/** One more sighting of a problem; true when this one is to be sent now (its count reached, not sent before). */
async function sighting(key: string, row: { profileId: string; worker: string; site: string; kind: AlertKind }): Promise<boolean> {
  await prune().catch(() => undefined);
  let seen: { count: number; sentAt: Date | null };
  try {
    seen = await prisma.telegramAlert.upsert({
      where: { key },
      create: { key, ...row },
      update: { count: { increment: 1 } },
      select: { count: true, sentAt: true },
    });
  } catch (error) {
    // Two at once (several Resumes at once, all signed out): the other one made the row.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
    seen = await prisma.telegramAlert.update({ where: { key }, data: { count: { increment: 1 } }, select: { count: true, sentAt: true } });
  }
  if (seen.sentAt || seen.count < SEND_AT[row.kind]) return false;
  // Only one of several at once sends it.
  const claimed = await prisma.telegramAlert.updateMany({ where: { key, sentAt: null }, data: { sentAt: new Date() } });
  return claimed.count === 1;
}

async function sendOnce(to: Recipient, row: { worker: string; site: string; kind: AlertKind }, line: string): Promise<boolean> {
  const key = `${to.profileId}|${row.worker}|${row.site}|${row.kind}`;
  if (!(await sighting(key, { profileId: to.profileId, ...row }))) return false;
  try {
    await deliver(to, line);
  } catch (error) {
    // Not sent: the next sighting tries again.
    await prisma.telegramAlert.updateMany({ where: { key }, data: { sentAt: null } }).catch(() => undefined);
    throw error;
  }
  logger.info({ profileId: to.profileId, worker: row.worker, site: row.site, kind: row.kind }, 'Telegram: alert sent');
  return true;
}

/**
 * The browser (or the agent) could not use an AI: `reason` is its words. Sent
 * to the Profile's person once per problem and computer. `limitsOnly`: an
 * application's own failure, which says something only when it is the AI's
 * limit or "busy" (the agent hands those back as failures).
 */
export async function aiProblem(input: {
  profileId: string | null | undefined;
  worker: string;
  reason: string;
  site?: string | null;
  limitsOnly?: boolean;
}): Promise<boolean> {
  const problem = classifyAiProblem(input.reason, input.site);
  if (!problem) return false;
  if (input.limitsOnly && problem.kind !== 'limited' && problem.kind !== 'busy') return false;
  const to = await recipient(input.profileId);
  if (!to || !to.switches[SWITCH_FOR[problem.kind]]) return false;
  return sendOnce(to, { worker: input.worker, site: problem.site, kind: problem.kind }, aiLine(problem));
}

/**
 * That AI answered on that computer: its problems there are over (the next one
 * is sent again), and the maker stopping too. `profileId`: only that Profile's.
 */
export async function aiWorks(worker: string, site: string, profileId?: string): Promise<void> {
  await prisma.telegramAlert.deleteMany({ where: { worker, ...(profileId ? { profileId } : {}), OR: [{ site }, { kind: 'stopped' }] } });
}

/**
 * The agent handed a Resume in: it waits until the AI it could not use works
 * again before going on, so that computer's sign-outs and pages are over.
 * (Limits and "busy" are left to the 12 hours: the agent does not say which AI answered.)
 */
export async function agentWorks(worker: string): Promise<void> {
  await prisma.telegramAlert.deleteMany({ where: { worker, kind: { in: ['signout', 'signin', 'verify', 'notWorking', 'stopped'] } } });
}

/**
 * The romva hub app's ChatGPT sign-in bot stopped signing an AI back in: it
 * asks for a password, a code, a "verify you are human" check… Sent once,
 * until that AI works on that computer again.
 */
export async function signInStopped(input: { profileId: string | null | undefined; worker: string; site: AiSite; reason: string }): Promise<boolean> {
  const to = await recipient(input.profileId);
  if (!to || !to.switches[SWITCH_FOR.signin]) return false;
  return sendOnce(to, { worker: input.worker, site: input.site, kind: 'signin' }, `need you ${input.site} sign-in: ${shortReason(input.reason, 120)}`);
}

/** The Profile a computer makes Resumes for: its Romva Apply token's, else the one its Start window chose. */
export async function computerProfile(worker: string): Promise<string | null> {
  const computer = await prisma.makerComputer.findUnique({ where: { worker }, select: { tokenProfileId: true, profileId: true } });
  return computer?.tokenProfileId ?? computer?.profileId ?? null;
}

/** The Profile of an application (else the fallback: the token's, the computer's). */
export async function profileOfBid(bidId: string, fallback?: string | null): Promise<string | null> {
  const bid = await prisma.bid.findUnique({ where: { id: bidId }, select: { profileId: true } });
  return bid?.profileId ?? fallback ?? null;
}

// ---------------------------------------------------------------------------- need you

/** A reason for Telegram: no emailed code, no link, one line, short. */
export function shortReason(reason: string, max = 160): string {
  const line = String(reason ?? '')
    .replace(/\s+/g, ' ')
    .replace(/https?:\/\/\S+/gi, '(link hidden)')
    .replace(/\b(code is)\s+[A-Za-z0-9-]+/gi, '$1 (hidden)')
    .replace(/[“”]/g, '"')
    .trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** Why the application was left: Dry run and Submit-off are sent only when their switch is on. */
export type NeedYouWhy = 'dry-run' | 'submit-off';

/** betaR's auto apply left an application for the person: one line, every time. */
export async function needYouApply(actor: Actor, input: { bidId: string; reason: string; why?: NeedYouWhy | null }): Promise<boolean> {
  await assertBidAccess(actor, input.bidId);
  const bid = await prisma.bid.findUnique({ where: { id: input.bidId }, select: { profileId: true, number: true, company: true } });
  if (!bid) return false;
  const to = await recipient(bid.profileId ?? actor.profileId);
  if (!to || !to.switches.needYouApply) return false;
  if (input.why === 'dry-run' && !to.switches.dryRun) return false;
  if (input.why === 'submit-off' && !to.switches.submitOff) return false;
  await deliver(to, `need you auto-apply: #${bid.number} ${bid.company} · ${shortReason(input.reason)}`);
  logger.info({ profileId: to.profileId, bidId: input.bidId }, 'Telegram: need-you sent');
  return true;
}

/** The Resume maker stopped on this application (its Profile lacks the prompts): once, until that computer makes one again. */
export async function needYouResume(input: { worker: string; bidId: string; reason: string }): Promise<boolean> {
  const bid = await prisma.bid.findUnique({ where: { id: input.bidId }, select: { profileId: true, number: true, company: true } });
  const to = await recipient(bid?.profileId);
  if (!bid || !to || !to.switches.needYouResume) return false;
  const first = (input.reason.split(/(?<=[.!?])\s/)[0] ?? input.reason).replace(/[.!?]+$/, '');
  return sendOnce(
    to,
    { worker: input.worker, site: '', kind: 'stopped' },
    `need you resume: #${bid.number} ${bid.company} · maker stopped: ${shortReason(first, 120)}`,
  );
}

// ---------------------------------------------------------------------------- in the background

const pending = new Set<Promise<unknown>>();

/** An alert sent without holding up the request that caused it (Telegram may be slow); a failure is only logged. */
export function inBackground(work: () => Promise<unknown>): void {
  const running: Promise<unknown> = work()
    .catch((error) => logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Telegram: an alert was not sent'))
    .finally(() => pending.delete(running));
  pending.add(running);
}

/** Tests: until every alert started in the background is done. */
export async function settled(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
