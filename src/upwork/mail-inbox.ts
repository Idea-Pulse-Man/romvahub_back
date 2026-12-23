/**
 * Emails reach the Inbox (PLAN.md §6, 2026-12-20).
 *
 *   - Message-IDs romva gives each email, and the reply headers a follow-up carries (In-Reply-To/References).
 *   - Warm-up: a new mailbox sends 10 emails a day, 5 more every second day, up to the daily limit.
 *   - Working hours: Compose sends 8:00–17:00 Monday to Friday in the reader's country.
 *   - One-click unsubscribe: a signed link (`/api/mail/u/<token>`) and the List-Unsubscribe(-Post) headers.
 *   - Domain check: SPF, DKIM, DMARC and MX of a mailbox's domain.
 */
import { createHmac, hkdfSync, randomUUID, timingSafeEqual } from 'node:crypto';
import { promises as dns } from 'node:dns';
import { env } from '../env.js';
import { BadRequestError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { mailPublic } from './mail-images.js';

// ------------------------------------------------------------------ Message-IDs and replies

/** A new Message-ID on the sender's own domain: "<uuid@example.com>". */
export function newMessageId(from: string): string {
  const domain = from.split('@')[1]?.trim().toLowerCase() || 'romva.space';
  return `<${randomUUID()}@${domain}>`;
}

/** What a reply carries: In-Reply-To (the newest), References (all, oldest first) and Gmail's thread. */
export interface ReplyTo {
  inReplyTo: string;
  references: string[];
  threadId: string | null;
}

/** The reply headers for an email answering `rows` (oldest first); null: none of them has a Message-ID. */
export function replyOf(rows: Array<{ messageId: string | null; threadId?: string | null }>): ReplyTo | null {
  const ids = rows.map((row) => row.messageId?.trim() ?? '').filter((id) => /^<[^<>\s]+@[^<>\s]+>$/.test(id));
  if (!ids.length) return null;
  const threadId = [...rows].reverse().find((row) => row.threadId)?.threadId ?? null;
  return { inReplyTo: ids[ids.length - 1]!, references: [...new Set(ids)].slice(-10), threadId };
}

/** The emails a follow-up of this job answers: those sent to any of `to`, oldest first. */
export async function threadOf(jobUserId: string, to: string[]): Promise<ReplyTo | null> {
  const rows = await prisma.upworkMailSent.findMany({
    where: { jobUserId },
    orderBy: { sentAt: 'asc' },
    select: { toAddress: true, messageId: true, threadId: true },
    take: 50,
  });
  const wanted = new Set(to.map((one) => one.trim().toLowerCase()));
  return replyOf(rows.filter((row) => row.toAddress.split(/[,;]/).some((one) => wanted.has(one.trim().toLowerCase()))));
}

// ------------------------------------------------------------------ warm-up

const DAY = 86_400_000;

/** Emails a day on warm-up day `day` (1 = the first day): 10, 10, 15, 15, 20, … up to `limit`. */
export function warmupLimitOn(day: number, limit: number): number {
  return Math.min(limit, 10 + 5 * Math.floor((Math.max(1, day) - 1) / 2));
}

export interface Warmup {
  /** Warm-up day (1 = the first). */
  day: number;
  /** Emails it may send in 24 hours now. */
  limit: number;
  /** Done: the warm-up limit has reached the daily limit. */
  done: boolean;
}

/** The mailbox's warm-up now; null: no warm-up. */
export function warmupOf(warmupFrom: Date | null, dailyLimit: number, now = new Date()): Warmup | null {
  if (!warmupFrom) return null;
  const day = Math.floor((now.getTime() - warmupFrom.getTime()) / DAY) + 1;
  const limit = warmupLimitOn(day, dailyLimit);
  return { day, limit, done: limit >= dailyLimit };
}

/** The emails a mailbox sent in the last 24 hours (Apply, Follow up, Compose), oldest first. */
export async function sentLastDay(mailboxId: string, now = new Date()): Promise<Date[]> {
  const rows = await prisma.upworkMailSent.findMany({
    where: { mailboxId, sentAt: { gt: new Date(now.getTime() - DAY) } },
    orderBy: { sentAt: 'asc' },
    select: { sentAt: true },
  });
  return rows.map((row) => row.sentAt);
}

/** Apply and Follow up: refused once today's warm-up limit is reached (no warm-up: never). */
export async function checkWarmup(box: { id: string; address: string; warmupFrom: Date | null }, dailyLimit: number): Promise<void> {
  const warm = warmupOf(box.warmupFrom, dailyLimit);
  if (!warm || warm.done) return;
  const sent = await sentLastDay(box.id);
  if (sent.length < warm.limit) return;
  const next = new Date(sent[0]!.getTime() + DAY + 60_000);
  throw new BadRequestError(
    `${box.address} is warming up (day ${warm.day}: ${warm.limit} emails a day) and sent ${sent.length} in the last 24 hours. ` +
      `Next one after ${next.toISOString().slice(11, 16)} UTC, or turn warm-up off on My profile → Mail.`,
  );
}

// ------------------------------------------------------------------ the gap between two emails (PLAN.md §7)

export interface SendGap {
  sendGapMinutes: number;
  sendGapRandom: boolean;
}

const MINUTE = 60_000;

/** The gap before the next email, in ms: the mailbox's minutes, ±1 minute at random when it says so (0: none). */
export function gapMs(box: SendGap, random: () => number = Math.random): number {
  const base = Math.max(0, box.sendGapMinutes) * MINUTE;
  if (!base || !box.sendGapRandom) return base;
  return Math.max(30_000, Math.round(base - MINUTE + random() * 2 * MINUTE));
}

/** The shortest gap the mailbox allows (the gap, or the gap less 1 minute when random). */
export function gapFloorMs(box: SendGap): number {
  const base = Math.max(0, box.sendGapMinutes) * MINUTE;
  return box.sendGapRandom && base ? Math.max(30_000, base - MINUTE) : base;
}

/** When the mailbox's last email went (any kind), or null. */
export async function lastSentAt(mailboxId: string): Promise<Date | null> {
  const [row, task] = await Promise.all([
    prisma.upworkMailSent.findFirst({ where: { mailboxId }, orderBy: { sentAt: 'desc' }, select: { sentAt: true } }),
    // A browser mailbox's email being sent now (betaM/betaU, PLAN.md §8): it counts as going out now.
    prisma.upworkMailTask.findFirst({ where: { mailboxId, status: { in: ['waiting', 'sending'] } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
  ]);
  const newest = Math.max(row?.sentAt.getTime() ?? 0, task?.createdAt.getTime() ?? 0);
  return newest ? new Date(newest) : null;
}

/**
 * When the mailbox's next email may go: the newest email sent or waiting, plus the gap; `now` when that time has
 * passed (or the mailbox has no gap and nothing waits).
 */
export async function nextSlot(box: SendGap & { id: string }, now = new Date()): Promise<Date> {
  const [sent, waiting] = await Promise.all([
    lastSentAt(box.id),
    prisma.upworkMailQueue.findFirst({ where: { mailboxId: box.id, status: { in: ['waiting', 'sending'] } }, orderBy: { sendAfter: 'desc' }, select: { sendAfter: true } }),
  ]);
  const newest = Math.max(sent?.getTime() ?? 0, waiting?.sendAfter.getTime() ?? 0);
  if (!newest) return now;
  // Something waits with no gap: right after it, so the order stays.
  const slot = newest + (gapMs(box) || (waiting ? 1_000 : 0));
  return new Date(Math.max(now.getTime(), slot));
}

/** One send at a time per mailbox (Apply's own send and the queue's), so two never slip past the gap together. */
const turns = new Map<string, Promise<unknown>>();

export function inMailboxTurn<T>(mailboxId: string, work: () => Promise<T>): Promise<T> {
  const before = turns.get(mailboxId) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(work);
  const settled = mine.catch(() => undefined);
  turns.set(mailboxId, settled);
  void settled.then(() => {
    if (turns.get(mailboxId) === settled) turns.delete(mailboxId);
  });
  return mine;
}

// ------------------------------------------------------------------ working hours

/** A country's main time zone (Upwork's country names). Not listed: no wait. */
const ZONES: Record<string, string> = {
  'united states': 'America/Chicago',
  usa: 'America/Chicago',
  canada: 'America/Toronto',
  mexico: 'America/Mexico_City',
  brazil: 'America/Sao_Paulo',
  argentina: 'America/Argentina/Buenos_Aires',
  chile: 'America/Santiago',
  colombia: 'America/Bogota',
  peru: 'America/Lima',
  'united kingdom': 'Europe/London',
  uk: 'Europe/London',
  ireland: 'Europe/Dublin',
  portugal: 'Europe/Lisbon',
  spain: 'Europe/Madrid',
  france: 'Europe/Paris',
  belgium: 'Europe/Brussels',
  netherlands: 'Europe/Amsterdam',
  germany: 'Europe/Berlin',
  switzerland: 'Europe/Zurich',
  austria: 'Europe/Vienna',
  italy: 'Europe/Rome',
  denmark: 'Europe/Copenhagen',
  norway: 'Europe/Oslo',
  sweden: 'Europe/Stockholm',
  finland: 'Europe/Helsinki',
  poland: 'Europe/Warsaw',
  'czech republic': 'Europe/Prague',
  czechia: 'Europe/Prague',
  romania: 'Europe/Bucharest',
  greece: 'Europe/Athens',
  ukraine: 'Europe/Kyiv',
  turkey: 'Europe/Istanbul',
  israel: 'Asia/Jerusalem',
  'united arab emirates': 'Asia/Dubai',
  'saudi arabia': 'Asia/Riyadh',
  qatar: 'Asia/Qatar',
  egypt: 'Africa/Cairo',
  nigeria: 'Africa/Lagos',
  kenya: 'Africa/Nairobi',
  'south africa': 'Africa/Johannesburg',
  india: 'Asia/Kolkata',
  pakistan: 'Asia/Karachi',
  bangladesh: 'Asia/Dhaka',
  singapore: 'Asia/Singapore',
  malaysia: 'Asia/Kuala_Lumpur',
  indonesia: 'Asia/Jakarta',
  philippines: 'Asia/Manila',
  vietnam: 'Asia/Ho_Chi_Minh',
  thailand: 'Asia/Bangkok',
  'hong kong': 'Asia/Hong_Kong',
  china: 'Asia/Shanghai',
  taiwan: 'Asia/Taipei',
  japan: 'Asia/Tokyo',
  'south korea': 'Asia/Seoul',
  australia: 'Australia/Sydney',
  'new zealand': 'Pacific/Auckland',
};

export function zoneOf(country: string | null | undefined): string | null {
  return country ? (ZONES[country.trim().toLowerCase()] ?? null) : null;
}

const WORK_FROM = 8;
const WORK_TO = 17;

function localHourDay(at: Date, zone: string): { hour: number; weekday: string } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(at);
  return { hour: Number(parts.find((p) => p.type === 'hour')?.value ?? 0), weekday: parts.find((p) => p.type === 'weekday')?.value ?? 'Mon' };
}

/** `at`, or the first moment after it that is 8:00–17:00 Monday to Friday in `zone` (null zone: `at`). */
export function nextWorkTime(at: Date, zone: string | null): Date {
  if (!zone) return at;
  const open = (t: Date) => {
    const { hour, weekday } = localHourDay(t, zone);
    return weekday !== 'Sat' && weekday !== 'Sun' && hour >= WORK_FROM && hour < WORK_TO;
  };
  if (open(at)) return at;
  const hour = Math.floor(at.getTime() / 3_600_000) * 3_600_000;
  for (let k = 1; k <= 24 * 8; k++) {
    // The first working hour's start, plus a few random minutes so emails don't all go at :00.
    if (open(new Date(hour + k * 3_600_000))) return new Date(hour + k * 3_600_000 + Math.floor(Math.random() * 20) * 60_000);
  }
  return at;
}

// ------------------------------------------------------------------ one-click unsubscribe

let unsubscribeKey: Buffer | null = null;
const keyOf = () =>
  (unsubscribeKey ??= Buffer.from(hkdfSync('sha256', Buffer.from(env.JWT_ACCESS_SECRET, 'utf8'), 'romva-mail', 'unsubscribe', 32)));

export interface UnsubscribeClaim {
  /** The user and the mailbox the email came from. */
  u: string;
  m: string;
  /** Who it went to ("a@x.com, b@y.com"). */
  t: string;
}

export function unsubscribeToken(claim: UnsubscribeClaim): string {
  const payload = Buffer.from(JSON.stringify(claim), 'utf8').toString('base64url');
  return `${payload}.${createHmac('sha256', keyOf()).update(payload).digest('base64url').slice(0, 32)}`;
}

export function readUnsubscribeToken(token: string): UnsubscribeClaim | null {
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const want = Buffer.from(createHmac('sha256', keyOf()).update(payload).digest('base64url').slice(0, 32));
  const got = Buffer.from(signature);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const claim = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as UnsubscribeClaim;
    return typeof claim.u === 'string' && typeof claim.m === 'string' && typeof claim.t === 'string' ? claim : null;
  } catch {
    return null;
  }
}

/** The List-Unsubscribe headers: the one-click link (when romva has a public address) and the mailto. */
export function unsubscribeHeaders(claim: UnsubscribeClaim, mailbox: string): Record<string, string> {
  const base = mailPublic.base();
  const mailto = `<mailto:${mailbox}?subject=unsubscribe>`;
  if (!base) return { 'List-Unsubscribe': mailto };
  return {
    'List-Unsubscribe': `<${base}/api/mail/u/${unsubscribeToken(claim)}>, ${mailto}`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

/** Someone clicked unsubscribe: a bell notification for the user (nothing is added to a list by itself). */
export async function noteUnsubscribe(claim: UnsubscribeClaim): Promise<boolean> {
  const box = await prisma.upworkMailbox.findUnique({ where: { id: claim.m }, select: { userId: true, address: true } });
  if (!box || box.userId !== claim.u) return false;
  // One a day per person is enough (mail apps may send the one-click twice).
  const title = `Unsubscribe: ${claim.t}`.slice(0, 200);
  const recent = await prisma.notification.findFirst({ where: { recipientId: claim.u, title, createdAt: { gt: new Date(Date.now() - DAY) } }, select: { id: true } });
  if (recent) return true;
  await prisma.notification.create({
    data: {
      recipientId: claim.u,
      title,
      message: `${claim.t} asked not to get emails from ${box.address} again. Mark them “No more emails” on My profile → Mail.`.slice(0, 1000),
      link: '/upwork/profile/mail',
    },
  });
  return true;
}

// ------------------------------------------------------------------ domain check

const FREE_MAIL =
  /^((gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|zoho|zohomail|proton|protonmail|pm|gmx|yandex|mail|fastmail)\.[a-z.]+|murena\.io|e\.email)$/i;

const DKIM_SELECTORS = ['google', 'selector1', 'selector2', 'default', 'k1', 'k2', 's1', 's2', 'dkim', 'mail', 'smtp', 'zoho', 'zmail', 'mxvault', 'fm1', 'protonmail', 'mailo'];

/** What SPF should name for the service a mailbox sends through. */
const SPF_OF: Record<string, { include: RegExp; name: string }> = {
  gmail: { include: /include:_spf\.google\.com/i, name: 'include:_spf.google.com' },
  google: { include: /include:_spf\.google\.com/i, name: 'include:_spf.google.com' },
  outlook: { include: /include:spf\.protection\.outlook\.com/i, name: 'include:spf.protection.outlook.com' },
  office: { include: /include:spf\.protection\.outlook\.com/i, name: 'include:spf.protection.outlook.com' },
  zoho: { include: /include:(zoho\.com|zohomail\.com|zoho\.eu)/i, name: 'include:zohomail.com' },
};

export interface DomainCheck {
  domain: string;
  /** Free mail (gmail.com, outlook.com…): the provider looks after SPF, DKIM and DMARC. */
  free: boolean;
  mx: boolean;
  spf: string | null;
  dkim: string | null;
  dmarc: string | null;
  /** What to fix, in plain words (none: all good). */
  problems: string[];
  checkedAt: string;
}

/** DNS lookups; tests swap them. */
export const dnsCalls = {
  txt: async (name: string): Promise<string[]> => (await dns.resolveTxt(name).catch(() => [] as string[][])).map((parts) => parts.join('')),
  mx: async (name: string): Promise<number> => (await dns.resolveMx(name).catch(() => [])).length,
};

const cache = new Map<string, { at: number; check: DomainCheck }>();

export async function checkDomain(address: string, provider: string | null = null): Promise<DomainCheck> {
  const domain = address.split('@')[1]?.trim().toLowerCase() ?? '';
  const key = `${domain}|${provider ?? ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.check;
  const checkedAt = new Date().toISOString();
  if (!domain) return { domain, free: false, mx: false, spf: null, dkim: null, dmarc: null, problems: ['No domain in the address.'], checkedAt };
  if (FREE_MAIL.test(domain)) {
    const check = { domain, free: true, mx: true, spf: null, dkim: null, dmarc: null, problems: [], checkedAt };
    cache.set(key, { at: Date.now(), check });
    return check;
  }
  const [mx, txt, dmarcTxt, dkims] = await Promise.all([
    dnsCalls.mx(domain),
    dnsCalls.txt(domain),
    dnsCalls.txt(`_dmarc.${domain}`),
    Promise.all(DKIM_SELECTORS.map(async (sel) => ((await dnsCalls.txt(`${sel}._domainkey.${domain}`)).some((v) => /p=/i.test(v)) ? sel : null))),
  ]);
  const spf = txt.find((v) => /^v=spf1\b/i.test(v.trim())) ?? null;
  const dmarc = dmarcTxt.find((v) => /^v=DMARC1\b/i.test(v.trim())) ?? null;
  const dkim = dkims.find(Boolean) ?? null;
  const problems: string[] = [];
  if (!mx) problems.push(`${domain} has no MX record: replies cannot come back, and mail apps distrust it.`);
  if (!spf) problems.push(`No SPF record: add a TXT record on ${domain} starting "v=spf1" that names your mail service.`);
  else {
    const want = provider ? SPF_OF[provider] : undefined;
    if (want && !want.include.test(spf)) problems.push(`SPF does not name your mail service: add ${want.name} to it.`);
    if (/\+all\b/i.test(spf)) problems.push('SPF ends with +all, which lets anyone send as you: end it with ~all.');
    else if (!/[-~?]all\b/i.test(spf) && !/redirect=/i.test(spf)) problems.push('SPF has no "all" ending: end it with ~all.');
  }
  if (!dkim) problems.push('No DKIM key found under the usual names: turn DKIM signing on in your mail service and add its record.');
  if (!dmarc) problems.push(`No DMARC record: add a TXT record "_dmarc.${domain}" with "v=DMARC1; p=none; rua=mailto:you@${domain}".`);
  const check = { domain, free: false, mx: mx > 0, spf, dkim, dmarc, problems, checkedAt };
  cache.set(key, { at: Date.now(), check });
  return check;
}
