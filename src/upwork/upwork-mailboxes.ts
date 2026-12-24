/**
 * The mailboxes an Upwork user sends proposal emails from (PLAN.md §1 part D, 2026-12-17), on My profile → Mail
 * or from the Proposal tab's Apply ▾:
 *
 *   - **App password** (SMTP): Gmail, Yahoo, iCloud, Zoho, Murena, or another server (host and port). The login is
 *     checked before the mailbox is saved, so a wrong password shows at once, not at Apply.
 *   - **Outlook**: the Microsoft sign-in romva already has for the Profiles' Outlook (the same app and redirect),
 *     with the Mail.Send permission. Graph sends the email under the account's own name.
 *   - **Gmail (Google sign-in)** (2026-12-19): no app password and no 2-Step Verification; the Gmail API sends
 *     the whole email (`mail/google.ts`), the List-Unsubscribe header too.
 *   - **Mail signed in in this browser** (phase 3, 2026-12-18): Gmail or Outlook on the web, sent by betaU in a
 *     window of the user's Chrome (`upwork-mail-tasks.ts`). No password; the account's own name.
 *
 * The password or refresh token is kept encrypted (`crypto/secret-box.ts`) and never sent back to the page.
 * `mailSenders` is how a mail goes out; tests swap it, so they never reach a real server.
 */
import nodemailer from 'nodemailer';
import { decryptSecret, encryptSecret } from '../crypto/secret-box.js';
import { BadRequestError, NotFoundError, ServiceUnavailableError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import * as graph from '../mail/graph.js';
import * as google from '../mail/google.js';
import { microsoftApp, safeOrigin } from '../mail/mail.service.js';
import { signState, type OAuthState } from '../mail/oauth-state.js';
import { checkDomain, newMessageId, sentLastDay, unsubscribeHeaders, warmupOf, type DomainCheck, type ReplyTo } from './mail-inbox.js';
import { connectedIn } from './betam.js';
import { refuseBanned } from './mail-ban.js';
import { BROWSER_NAMES, startMailTask, type BrowserProvider, type MailTaskView } from './upwork-mail-tasks.js';

/** The app-password services romva knows the server of. */
export const SMTP_PROVIDERS = {
  gmail: { name: 'Gmail', host: 'smtp.gmail.com', port: 465, secure: true },
  yahoo: { name: 'Yahoo', host: 'smtp.mail.yahoo.com', port: 465, secure: true },
  icloud: { name: 'iCloud', host: 'smtp.mail.me.com', port: 587, secure: false },
  zoho: { name: 'Zoho', host: 'smtp.zoho.com', port: 465, secure: true },
  // 2026-12-22: @murena.io and @e.email; the full address signs in, 587 with STARTTLS (465 does not answer).
  murena: { name: 'Murena', host: 'mail.ecloud.global', port: 587, secure: false },
} as const;
export type SmtpProvider = keyof typeof SMTP_PROVIDERS | 'other';
export const SMTP_PROVIDER_VALUES = ['gmail', 'yahoo', 'icloud', 'zoho', 'murena', 'other'] as const;

const PROVIDER_NAMES: Record<string, string> = {
  gmail: 'Gmail',
  yahoo: 'Yahoo',
  icloud: 'iCloud',
  zoho: 'Zoho',
  murena: 'Murena',
  other: 'Your mail server',
  outlook: 'Outlook',
  office: 'Outlook (work or school)',
  google: 'Gmail',
  aol: 'AOL Mail',
};

export interface MailboxView {
  id: string;
  /** `browser`: betaU sends from the mail signed in in the browser (phase 3). */
  kind: 'smtp' | 'outlook' | 'google' | 'browser';
  provider: string;
  address: string;
  fromName: string | null;
  isDefault: boolean;
  /** Why the last send or test failed (null: it worked). */
  lastError: string | null;
  /** A browser mailbox (PLAN.md §8B): the betaM browsers that report it signed in now (empty: none). */
  connected?: Array<{ name: string; seenAt: string }>;
  lastUsedAt: string | null;
  smtpHost: string | null;
  /** Warm-up (PLAN.md §6): day, today's limit, sent in the last 24 hours; null: off. */
  warmup: { day: number; limit: number; done: boolean; sent: number } | null;
  /** PLAN.md §7: the gap between two emails of this mailbox (minutes; 0: none), ±1 minute at random. */
  gap: { minutes: number; random: boolean };
  /** The auto follow-up of the proposals sent from this mailbox (2026-12-21). */
  autoFollow: boolean;
  /** PLAN.md §7: emails waiting for the gap, when the next one goes, and when the last one does (booked until then). */
  queue: { waiting: number; next: string | null; until: string | null };
  /** PLAN.md §9: an app-password mailbox's Inbox, read by the server (IMAP): when, and why not (null: not yet). */
  inbox?: { checkedAt: string | null; error: string | null };
}

/** The gaps the user picks from (minutes; 0: none). */
export const SEND_GAPS = [0, 1, 2, 3, 5, 10, 15, 20, 30, 45, 60] as const;

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
  /** A picture inside the HTML ("cid:…"). */
  cid?: string;
}

export interface OutgoingMail {
  from: { name: string | null; address: string };
  to: string;
  subject: string;
  html: string;
  text: string;
  /** The email's own Message-ID ("<uuid@domain>", PLAN.md §6). */
  messageId?: string;
  /** A follow-up: the email it answers, and all of the thread (PLAN.md §6). */
  inReplyTo?: string;
  references?: string[];
  /** Gmail's thread (a Google mailbox). */
  threadId?: string | null;
  /** List-Unsubscribe and List-Unsubscribe-Post (PLAN.md §6: one click). */
  headers?: Record<string, string>;
  /** A mailbox draft's files (PLAN.md §12), or the proposal's CV (2026-12-23). */
  attachments?: MailAttachment[];
}

/** The nodemailer fields of an email (SMTP, and the MIME Gmail and Outlook get). */
export const mimeFields = (mail: OutgoingMail) => ({
  from: mail.from.name ? { name: mail.from.name, address: mail.from.address } : mail.from.address,
  to: mail.to,
  subject: mail.subject,
  html: mail.html,
  text: mail.text,
  ...(mail.messageId ? { messageId: mail.messageId } : {}),
  ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}),
  ...(mail.references?.length ? { references: mail.references } : {}),
  ...(mail.headers && Object.keys(mail.headers).length ? { headers: mail.headers } : {}),
  ...(mail.attachments?.length ? { attachments: mail.attachments } : {}),
});

/** The whole email as RFC 822 bytes. */
export async function mimeOf(mail: OutgoingMail): Promise<Buffer> {
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  const info = await transport.sendMail(mimeFields(mail));
  return info.message as Buffer;
}

interface SmtpLogin {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

const transportOf = (login: SmtpLogin) =>
  nodemailer.createTransport({
    host: login.host,
    port: login.port,
    secure: login.secure,
    requireTLS: !login.secure,
    auth: { user: login.user, pass: login.pass },
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 60_000,
  });

/** How a mail goes out (tests swap these). */
export const mailSenders = {
  /** Logs in to the SMTP server, sends nothing. */
  smtpCheck: async (login: SmtpLogin): Promise<void> => {
    const transport = transportOf(login);
    try {
      await transport.verify();
    } finally {
      transport.close();
    }
  },
  smtp: async (login: SmtpLogin, mail: OutgoingMail): Promise<{ messageId: string | null }> => {
    const transport = transportOf(login);
    try {
      const info = await transport.sendMail(mimeFields(mail));
      // PLAN.md §12: where the service keeps no copy in Sent, romva adds it, in the background.
      void import('./mail-folders.js')
        .then((folders) => folders.keepSentCopy(login, mail))
        .catch((error: unknown) => logger.info({ err: error, host: login.host }, 'The copy in Sent could not be checked'));
      return { messageId: typeof info.messageId === 'string' ? info.messageId : (mail.messageId ?? null) };
    } finally {
      transport.close();
    }
  },
  /** The whole email (MIME, PLAN.md §6): the plain-text part and the reply headers go too. */
  outlook: async (accessToken: string, mail: OutgoingMail): Promise<{ messageId: string | null }> => {
    await graph.sendMime(accessToken, await mimeOf(mail));
    return { messageId: mail.messageId ?? null };
  },
};

type MailboxRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkMailbox.findUnique>>>;

const viewOf = (row: MailboxRow): MailboxView => ({
  id: row.id,
  kind: row.kind === 'outlook' || row.kind === 'google' || row.kind === 'browser' ? row.kind : 'smtp',
  provider: row.provider,
  address: row.address,
  fromName: row.fromName,
  isDefault: row.isDefault,
  lastError: row.lastError,
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  smtpHost: row.kind === 'smtp' ? row.smtpHost : null,
  warmup: null,
  gap: { minutes: row.sendGapMinutes, random: row.sendGapRandom },
  autoFollow: row.autoFollow,
  queue: { waiting: 0, next: null, until: null },
});

const EMAIL = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;
export const isEmail = (value: string) => EMAIL.test(value.trim());

/**
 * A browser mailbox whose address the user also has with a password (app password, Google or Microsoft sign-in):
 * the password one is used and shown, the browser one is hidden (user, 2026-12-21: "prefer with password, show
 * just only one").
 */
const shadowed = (row: { kind: string; address: string }, rows: Array<{ kind: string; address: string }>) =>
  row.kind === 'browser' && rows.some((other) => other.kind !== 'browser' && other.address === row.address);

/** A mailbox id as the lists show it: a hidden browser mailbox's id becomes its password twin's. */
export async function shownMailboxId(userId: string, id: string | null): Promise<string | null> {
  if (!id) return null;
  const row = await prisma.upworkMailbox.findUnique({ where: { id }, select: { userId: true, kind: true, address: true } });
  if (!row || row.userId !== userId || row.kind !== 'browser') return id;
  const twin = await prisma.upworkMailbox.findFirst({ where: { userId, address: row.address, kind: { not: 'browser' } }, select: { id: true } });
  return twin?.id ?? id;
}

/** The browser mailboxes the user removed on romva: betaM's report does not add them back. */
async function removedAddresses(userId: string): Promise<string[]> {
  const row = await prisma.upworkUserSettings.findUnique({ where: { userId }, select: { mailboxesRemoved: true } });
  return Array.isArray(row?.mailboxesRemoved) ? row.mailboxesRemoved.filter((v): v is string => typeof v === 'string') : [];
}

async function setRemoved(userId: string, address: string, removed: boolean): Promise<void> {
  const now = await removedAddresses(userId);
  if (now.includes(address) === removed) return;
  const next = removed ? [address, ...now].slice(0, 500) : now.filter((one) => one !== address);
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, mailboxesRemoved: next }, update: { mailboxesRemoved: next } });
}

/**
 * betaM's report (betam.ts): which reported addresses become browser mailboxes. Not one the user removed on romva,
 * and not one the user has with a password already.
 */
export async function browserAddable(userId: string, addresses: string[]): Promise<Set<string>> {
  const [removed, owned] = await Promise.all([
    removedAddresses(userId),
    prisma.upworkMailbox.findMany({ where: { userId, kind: { not: 'browser' }, address: { in: addresses } }, select: { address: true } }),
  ]);
  return new Set(addresses.filter((one) => !removed.includes(one) && !owned.some((box) => box.address === one)));
}

/** The user's mailboxes, the ★ one first, then the newest. */
export async function listMailboxes(userId: string): Promise<MailboxView[]> {
  const all = await prisma.upworkMailbox.findMany({ where: { userId }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }] });
  const rows = all.filter((row) => !shadowed(row, all));
  if (!rows.length) return [];
  const [settings, waiting] = await Promise.all([
    rows.some((row) => row.warmupFrom) ? prisma.upworkUserSettings.findUnique({ where: { userId }, select: { mailDailyLimit: true } }) : null,
    prisma.upworkMailQueue.groupBy({ by: ['mailboxId'], where: { userId, status: { in: ['waiting', 'sending'] } }, _count: { _all: true }, _min: { sendAfter: true }, _max: { sendAfter: true } }),
  ]);
  const limit = settings?.mailDailyLimit ?? 50;
  const where = rows.some((row) => row.kind === 'browser') ? await connectedIn(userId) : new Map<string, Array<{ name: string; seenAt: string }>>();
  return Promise.all(
    rows.map(async (row) => {
      const warm = warmupOf(row.warmupFrom, limit);
      const queue = waiting.find((one) => one.mailboxId === row.id);
      return {
        ...viewOf(row),
        warmup: warm ? { ...warm, sent: (await sentLastDay(row.id)).length } : null,
        queue: { waiting: queue?._count._all ?? 0, next: queue?._min.sendAfter?.toISOString() ?? null, until: queue?._max.sendAfter?.toISOString() ?? null },
        ...(row.kind === 'browser' ? { connected: where.get(row.address) ?? [] } : {}),
        ...(row.kind === 'smtp' ? { inbox: { checkedAt: row.inboxCheckedAt?.toISOString() ?? null, error: row.inboxError } } : {}),
      };
    }),
  );
}

/** The gap between two emails of one mailbox (PLAN.md §7): minutes (0: none) and ±1 minute at random. */
export async function setSendGap(userId: string, id: string, input: { minutes?: number | null; random?: boolean | null }): Promise<MailboxView[]> {
  const row = await ownMailbox(userId, id);
  const data: { sendGapMinutes?: number; sendGapRandom?: boolean } = {};
  if (typeof input.minutes === 'number') data.sendGapMinutes = Math.max(0, Math.min(120, Math.round(input.minutes)));
  if (typeof input.random === 'boolean') data.sendGapRandom = input.random;
  await prisma.upworkMailbox.update({ where: { id: row.id }, data });
  return listMailboxes(userId);
}

/** Why a job has no auto follow-up: its proposal went from a mailbox with it off. */
export const mailboxOffNote = (address: string) => `off for ${address} (My profile → Mail).`;

/**
 * The auto follow-up of one mailbox's proposals on or off (2026-12-21). Off also stops those planned already for a
 * proposal last sent from it; on is for proposals sent from now on.
 */
export async function setMailboxAutoFollow(userId: string, id: string, on: boolean): Promise<MailboxView[]> {
  const row = await ownMailbox(userId, id);
  await prisma.upworkMailbox.update({ where: { id: row.id }, data: { autoFollow: on } });
  if (!on) {
    const planned = await prisma.upworkJobUser.findMany({
      where: { userId, autoFollowState: 'waiting' },
      select: { id: true, mailSent: { where: { kind: { not: 'followup' } }, orderBy: { sentAt: 'desc' }, take: 1, select: { mailboxId: true } } },
    });
    await prisma.upworkJobUser.updateMany({
      where: { id: { in: planned.filter((one) => one.mailSent[0]?.mailboxId === row.id).map((one) => one.id) }, autoFollowState: 'waiting' },
      data: { autoFollowState: 'stopped', autoFollowNote: mailboxOffNote(row.address) },
    });
  }
  return listMailboxes(userId);
}

/** Warm-up on (from today) or off for one mailbox (PLAN.md §6). */
export async function setWarmup(userId: string, id: string, on: boolean): Promise<MailboxView[]> {
  const row = await ownMailbox(userId, id);
  await prisma.upworkMailbox.update({ where: { id: row.id }, data: { warmupFrom: on ? (row.warmupFrom ?? new Date()) : null } });
  return listMailboxes(userId);
}

/** The DNS of the mailbox's domain: SPF, DKIM, DMARC, MX (PLAN.md §6). */
export async function mailboxDomain(userId: string, id: string): Promise<DomainCheck> {
  const row = await ownMailbox(userId, id);
  const provider = row.kind === 'google' ? 'google' : row.kind === 'outlook' ? 'outlook' : row.provider;
  return checkDomain(row.address, provider);
}

/** One of the user's own mailboxes (another user's is "not found"). */
export async function ownMailbox(userId: string, id: string): Promise<MailboxRow> {
  const row = await prisma.upworkMailbox.findUnique({ where: { id } });
  if (!row || row.userId !== userId) throw new NotFoundError('No such mailbox on your account.');
  return row;
}

/**
 * Adds (or keeps) a mailbox betaU sends from in the browser (phase 3): Gmail, Outlook.com or Outlook for work or
 * school, signed in as `address` in the user's Chrome. Nothing to check here: betaU sees the account when it sends.
 */
export async function addBrowserMailbox(userId: string, input: { provider: BrowserProvider; address: string }): Promise<MailboxView[]> {
  const address = input.address.trim().toLowerCase();
  if (!isEmail(address)) throw new BadRequestError('That is not an email address.');
  const any = await prisma.upworkMailbox.count({ where: { userId } });
  await prisma.upworkMailbox.upsert({
    where: { userId_kind_address: { userId, kind: 'browser', address } },
    create: { userId, kind: 'browser', address, provider: input.provider, secret: '', isDefault: any === 0, warmupFrom: new Date() },
    update: { provider: input.provider, lastError: null },
  });
  // Added by hand: betaM's report may keep it again.
  await setRemoved(userId, address, false);
  return listMailboxes(userId);
}

/** What an SMTP server's refusal means, in a line. */
function smtpReason(error: unknown): string {
  const e = error as { code?: string; responseCode?: number; response?: string; message?: string };
  if (e?.code === 'EAUTH' || e?.responseCode === 535 || e?.responseCode === 534) return 'the address or the app password was refused';
  if (e?.code === 'ETIMEDOUT' || e?.code === 'ECONNECTION' || e?.code === 'ESOCKET' || e?.code === 'EDNS') return 'the mail server could not be reached';
  const text = String(e?.response ?? e?.message ?? 'the server said no').replace(/\s+/g, ' ').trim();
  return text.slice(0, 200);
}

/** Murena's or an own server's exact answer to a refused login (2026-12-22): "refused" alone hid why. */
function serverWords(provider: SmtpProvider, error: unknown): string {
  const said = (error as { response?: string })?.response?.replace(/\s+/g, ' ').trim();
  return said && (provider === 'murena' || provider === 'other') ? ` (the server said: “${said.slice(0, 160)}”)` : '';
}

const HINTS: Record<string, string> = {
  gmail:
    'Gmail needs 2-Step Verification on, then an app password from myaccount.google.com/apppasswords (16 letters, not your Gmail password). Or choose “Gmail (sign in with Google)”.',
  yahoo: 'Yahoo: Account security → Generate app password.',
  icloud: 'iCloud: appleid.apple.com → Sign-In and Security → App-Specific Passwords.',
  zoho: 'Zoho: an app-specific password when 2-factor sign-in is on.',
  // Murena's mail server takes the account's main password only, with two-factor sign-in on too (2026-12-22).
  murena: 'Use the main password you sign in to murena.io with, also when two-factor sign-in is on. Murena’s mail does not take its app passwords.',
  other: 'Check the server, the port and the password.',
};

const loginOf = (row: MailboxRow): SmtpLogin => {
  const pass = decryptSecret(row.secret);
  if (!pass || !row.smtpHost || !row.smtpPort) throw new BadRequestError(`${row.address}: add the mailbox again (its password could not be read).`);
  return { host: row.smtpHost, port: row.smtpPort, secure: row.smtpSecure ?? row.smtpPort === 465, user: row.address, pass };
};

/**
 * Adds (or updates) an app-password mailbox. The login is checked first: a wrong password is said now.
 * The first mailbox is the ★ one.
 */
export async function addSmtpMailbox(
  userId: string,
  input: { provider: SmtpProvider; address: string; password: string; host?: string | null; port?: number | null; secure?: boolean | null },
): Promise<MailboxView[]> {
  const address = input.address.trim().toLowerCase();
  if (!isEmail(address)) throw new BadRequestError('That is not an email address.');
  const preset = input.provider === 'other' ? null : SMTP_PROVIDERS[input.provider];
  const host = preset?.host ?? input.host?.trim() ?? '';
  const port = preset?.port ?? input.port ?? 0;
  const secure = preset?.secure ?? (typeof input.secure === 'boolean' ? input.secure : port === 465);
  if (!host || !port) throw new BadRequestError('Give the mail server (SMTP) and its port.');
  // Gmail shows its app passwords in groups of four: "abcd efgh ijkl mnop".
  const pass = input.provider === 'gmail' ? input.password.replace(/\s+/g, '') : input.password.trim();
  if (!pass) throw new BadRequestError('Give the app password.');
  try {
    await mailSenders.smtpCheck({ host, port, secure, user: address, pass });
  } catch (error) {
    throw new BadRequestError(`${PROVIDER_NAMES[input.provider] ?? 'The server'}: ${input.provider === 'murena' ? smtpReason(error).replace('app password', 'password') : smtpReason(error)}${serverWords(input.provider, error)}. ${HINTS[input.provider] ?? ''}`.trim());
  }
  const any = await prisma.upworkMailbox.count({ where: { userId } });
  const data = { provider: input.provider, smtpHost: host, smtpPort: port, smtpSecure: secure, secret: encryptSecret(pass), lastError: null };
  await prisma.upworkMailbox.upsert({
    where: { userId_kind_address: { userId, kind: 'smtp', address } },
    create: { userId, kind: 'smtp', address, ...data, isDefault: any === 0, warmupFrom: new Date() },
    update: data,
  });
  return listMailboxes(userId);
}

export async function setDefaultMailbox(userId: string, id: string): Promise<MailboxView[]> {
  await ownMailbox(userId, id);
  await prisma.$transaction([
    prisma.upworkMailbox.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } }),
    prisma.upworkMailbox.update({ where: { id }, data: { isDefault: true } }),
  ]);
  return listMailboxes(userId);
}

/** Removes a mailbox (the emails it sent stay listed); the ★ goes to the newest one left. */
export async function removeMailbox(userId: string, id: string): Promise<MailboxView[]> {
  const row = await ownMailbox(userId, id);
  accessCache.delete(id);
  // Its hidden browser twin goes too (one address, one line on the lists).
  const twins = row.kind === 'browser' ? [] : await prisma.upworkMailbox.findMany({ where: { userId, kind: 'browser', address: row.address }, select: { id: true } });
  await prisma.upworkMailbox.deleteMany({ where: { id: { in: [id, ...twins.map((one) => one.id)] } } });
  // A browser mailbox (or its twin) removed: betaM's 5-minute report does not add it back.
  if (row.kind === 'browser' || twins.length) await setRemoved(userId, row.address, true);
  if (row.isDefault) {
    const next = await prisma.upworkMailbox.findFirst({ where: { userId }, orderBy: { createdAt: 'desc' } });
    if (next) await prisma.upworkMailbox.update({ where: { id: next.id }, data: { isDefault: true } });
  }
  return listMailboxes(userId);
}

// ------------------------------------------------------------------ Outlook (Microsoft sign-in, Mail.Send)

async function requireApp(): Promise<graph.MicrosoftApp> {
  const app = await microsoftApp();
  if (!app) throw new ServiceUnavailableError('Outlook is not set up yet: an admin must save the Microsoft app (Client ID and secret) in Edit Profile → Email.');
  return app;
}

const accessCache = new Map<string, graph.Tokens>();

/** A fresh access token for an Outlook mailbox; Microsoft's newer refresh token is kept. */
async function outlookAccess(row: MailboxRow): Promise<string> {
  const cached = accessCache.get(row.id);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.accessToken;
  const refresh = decryptSecret(row.secret);
  if (!refresh) throw new BadRequestError(`${row.address}: sign in to Outlook again (My profile → Mail).`);
  try {
    const tokens = await graph.tokensFromRefresh(await requireApp(), refresh, graph.SEND_SCOPES);
    accessCache.set(row.id, tokens);
    if (tokens.refreshToken && tokens.refreshToken !== refresh) {
      await prisma.upworkMailbox.update({ where: { id: row.id }, data: { secret: encryptSecret(tokens.refreshToken) } });
    }
    return tokens.accessToken;
  } catch (error) {
    if (error instanceof graph.SignInExpiredError) throw new BadRequestError(`${row.address}: the Outlook sign-in expired. Sign in again on My profile → Mail.`);
    throw error;
  }
}

/** The Microsoft sign-in for a mailbox to send from: its link (the page opens it). */
export async function outlookConnectUrl(userId: string, origin: string | undefined, returnPath: string | undefined): Promise<{ url: string }> {
  const app = await requireApp();
  const state = signState({
    kind: 'upwork',
    profileId: '',
    userId,
    origin: safeOrigin(origin),
    returnPath: returnPath && /^\/[^/\\]/.test(returnPath) ? returnPath : '/upwork/profile/mail',
  });
  return { url: graph.authorizeUrl(app, state, undefined, graph.SEND_SCOPES) };
}

/** Microsoft's redirect back (`mail.service.ts` hands it here): the mailbox saved. Answers where to send the browser. */
export async function finishOutlookConnect(state: OAuthState, query: Record<string, unknown>): Promise<string> {
  const back = (outcome: string, message = '') =>
    `${state.origin}${state.returnPath}${state.returnPath.includes('?') ? '&' : '?'}mail=${outcome}${message ? `&message=${encodeURIComponent(message)}` : ''}`;
  if (query.error) return back('error', String(query.error_description ?? query.error).split(/\r?\n/)[0]!.slice(0, 300));
  const code = String(query.code ?? '');
  if (!code) return back('error', 'Microsoft sent no sign-in code.');
  try {
    const tokens = await graph.tokensFromCode(await requireApp(), code, graph.SEND_SCOPES);
    if (!tokens.refreshToken) return back('error', 'Microsoft gave no lasting sign-in (offline access). Try again.');
    const who = await graph.me(tokens.accessToken);
    const address = who.address.trim().toLowerCase();
    if (!address) return back('error', 'Microsoft did not say the mailbox’s address.');
    const any = await prisma.upworkMailbox.count({ where: { userId: state.userId } });
    const data = { provider: 'outlook', fromName: who.displayName || null, secret: encryptSecret(tokens.refreshToken), lastError: null };
    const row = await prisma.upworkMailbox.upsert({
      where: { userId_kind_address: { userId: state.userId, kind: 'outlook', address } },
      create: { userId: state.userId, kind: 'outlook', address, ...data, isDefault: any === 0, warmupFrom: new Date() },
      update: data,
    });
    accessCache.set(row.id, tokens);
    logger.info({ userId: state.userId, address }, 'Upwork mail: Outlook connected');
    return back('connected');
  } catch (error) {
    logger.warn({ err: error, userId: state.userId }, 'Upwork mail: connecting Outlook failed');
    return back('error', error instanceof Error ? error.message : 'Connecting failed.');
  }
}

// ------------------------------------------------------------------ Gmail (Google sign-in, gmail.send; 2026-12-19)

async function requireGoogle(): Promise<google.GoogleApp> {
  const app = await google.googleApp();
  if (!app) throw new ServiceUnavailableError('Sign in with Google is not set up yet: an admin must save the Google app (Client ID and secret) on My profile → Mail.');
  return app;
}

const googleCache = new Map<string, google.GoogleTokens>();

/** A fresh access token for a Gmail (Google sign-in) mailbox. */
async function googleAccess(row: MailboxRow): Promise<string> {
  const cached = googleCache.get(row.id);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.accessToken;
  const refresh = decryptSecret(row.secret);
  if (!refresh) throw new BadRequestError(`${row.address}: sign in with Google again (My profile → Mail).`);
  try {
    const tokens = await google.googleCalls.tokensFromRefresh(await requireGoogle(), refresh);
    googleCache.set(row.id, tokens);
    if (tokens.refreshToken && tokens.refreshToken !== refresh) {
      await prisma.upworkMailbox.update({ where: { id: row.id }, data: { secret: encryptSecret(tokens.refreshToken) } });
    }
    return tokens.accessToken;
  } catch (error) {
    if (error instanceof google.GoogleSignInExpiredError) {
      throw new BadRequestError(`${row.address}: the Google sign-in expired. Remove the mailbox and sign in with Google again on My profile → Mail.`);
    }
    throw error;
  }
}

/** Google's sign-in for a Gmail mailbox to send from: its link (the page opens it). */
export async function googleConnectUrl(userId: string, origin: string | undefined, returnPath: string | undefined): Promise<{ url: string }> {
  const app = await requireGoogle();
  const state = signState({
    kind: 'upwork',
    profileId: '',
    userId,
    origin: safeOrigin(origin),
    returnPath: returnPath && /^\/[^/\\]/.test(returnPath) ? returnPath : '/upwork/profile/mail',
  });
  return { url: google.authorizeUrl(app, state) };
}

/** Google's redirect back (`/api/mail/google/callback`): the mailbox saved. Answers where to send the browser. */
export async function finishGoogleConnect(state: OAuthState, query: Record<string, unknown>): Promise<string> {
  const back = (outcome: string, message = '') =>
    `${state.origin}${state.returnPath}${state.returnPath.includes('?') ? '&' : '?'}mail=${outcome}&service=Gmail${message ? `&message=${encodeURIComponent(message)}` : ''}`;
  if (query.error) return back('error', query.error === 'access_denied' ? 'You did not allow romva to send mail.' : String(query.error).slice(0, 300));
  const code = String(query.code ?? '');
  if (!code) return back('error', 'Google sent no sign-in code.');
  if (!String(query.scope ?? '').includes('gmail.send')) return back('error', 'Tick “Send email on your behalf” on Google’s page, then try again.');
  try {
    const tokens = await google.googleCalls.tokensFromCode(await requireGoogle(), code);
    if (!tokens.refreshToken) return back('error', 'Google gave no lasting sign-in. Try again.');
    const who = await google.googleCalls.me(tokens.accessToken);
    const address = who.address.trim().toLowerCase();
    if (!isEmail(address)) return back('error', 'Google did not say the mailbox’s address.');
    const any = await prisma.upworkMailbox.count({ where: { userId: state.userId } });
    const data = { provider: 'gmail', fromName: who.displayName, secret: encryptSecret(tokens.refreshToken), lastError: null };
    const row = await prisma.upworkMailbox.upsert({
      where: { userId_kind_address: { userId: state.userId, kind: 'google', address } },
      create: { userId: state.userId, kind: 'google', address, ...data, isDefault: any === 0, warmupFrom: new Date() },
      update: data,
    });
    googleCache.set(row.id, tokens);
    logger.info({ userId: state.userId, address }, 'Upwork mail: Gmail (Google sign-in) connected');
    return back('connected');
  } catch (error) {
    logger.warn({ err: error, userId: state.userId }, 'Upwork mail: connecting Gmail failed');
    return back('error', error instanceof Error ? error.message : 'Connecting failed.');
  }
}

// ------------------------------------------------------------------ sending

/**
 * Sends one email from the user's mailbox; the mailbox notes when, or why it failed. `unsubscribe`: a
 * List-Unsubscribe header to the mailbox itself (the US cold-email style; Graph cannot set it). Never to an address
 * that bounced or unsubscribed (`anyway`: a reply by hand to someone who unsubscribed).
 */
export async function sendFrom(
  userId: string,
  mailboxId: string,
  mail: Pick<OutgoingMail, 'to' | 'subject' | 'html' | 'text' | 'attachments'> & { fromName: string | null; unsubscribe?: boolean; reply?: ReplyTo | null; anyway?: boolean },
): Promise<{ messageId: string | null; threadId: string | null; from: string; mailboxId: string }> {
  const row = await ownMailbox(userId, mailboxId);
  if (row.kind === 'browser') throw new BadRequestError(`${row.address} sends through betaU in your browser, not from romva.`);
  const { fromName, unsubscribe, reply, anyway, ...rest } = mail;
  await refuseBanned(userId, mail.to, { anyway });
  const outgoing: OutgoingMail = {
    ...rest,
    from: { name: fromName ?? row.fromName, address: row.address },
    messageId: newMessageId(row.address),
    ...(reply ? { inReplyTo: reply.inReplyTo, references: reply.references, threadId: reply.threadId } : {}),
    ...(unsubscribe ? { headers: unsubscribeHeaders({ u: userId, m: row.id, t: rest.to }, row.address) } : {}),
  };
  try {
    const sent =
      row.kind === 'outlook'
        ? await mailSenders.outlook(await outlookAccess(row), outgoing)
        : row.kind === 'google'
          ? await google.googleCalls.send(await googleAccess(row), outgoing)
          : await mailSenders.smtp(loginOf(row), outgoing);
    await prisma.upworkMailbox.update({ where: { id: row.id }, data: { lastUsedAt: new Date(), lastError: null } });
    return { messageId: sent.messageId, threadId: 'threadId' in sent && typeof sent.threadId === 'string' ? sent.threadId : null, from: row.address, mailboxId: row.id };
  } catch (error) {
    const reason =
      error instanceof BadRequestError
        ? error.message
        : row.kind === 'outlook' || row.kind === 'google'
          ? error instanceof Error
            ? error.message
            : `${row.kind === 'google' ? 'Gmail' : 'Outlook'} did not send it.`
          : smtpReason(error);
    await prisma.upworkMailbox.update({ where: { id: row.id }, data: { lastError: reason.slice(0, 300) } }).catch(() => undefined);
    throw new BadRequestError(`Not sent from ${row.address}: ${reason}.`.replace(/\.\.$/, '.'));
  }
}

/**
 * Test: a short email to the mailbox itself. A browser mailbox's goes through betaU: `mailTask` is the task the
 * page hands it (the outcome comes later, on the task and the mailbox).
 */
export async function testMailbox(userId: string, id: string): Promise<{ mailboxes: MailboxView[]; mailTask?: MailTaskView }> {
  const row = await ownMailbox(userId, id);
  const test = {
    subject: 'romva: this mailbox can send',
    text: 'romva sent this test from My profile → Mail. Proposal emails go out from this mailbox.',
    html: '<p>romva sent this test from My profile → Mail. Proposal emails go out from this mailbox.</p>',
  };
  if (row.kind === 'browser') {
    const mailTask = await startMailTask({ userId, jobUserId: null, mailbox: row, to: row.address, ...test });
    return { mailboxes: await listMailboxes(userId), mailTask };
  }
  await sendFrom(userId, id, { fromName: null, to: row.address, ...test });
  return { mailboxes: await listMailboxes(userId) };
}

/** The name of a browser mailbox's site ("Gmail"), for messages. */
export const browserName = (provider: string) => BROWSER_NAMES[provider as BrowserProvider] ?? provider;

/**
 * Who sends a browser email, for messages: betaM when the From is connected in a betaM browser (or Yahoo/AOL, which only
 * betaM sends), else betaU. "in Office PC" when one betaM browser has it, else "in your browser".
 */
export function browserSender(provider: string, from: string, mailboxes: MailboxView[]): string {
  const connected = mailboxes.find((box) => box.kind === 'browser' && box.address === from.toLowerCase())?.connected ?? [];
  const betam = connected.length > 0 || provider === 'yahoo' || provider === 'aol';
  const where = connected.length === 1 && connected[0]!.name ? `in ${connected[0]!.name}` : 'in your browser';
  return `${betam ? 'betaM' : 'betaU'} is sending this email from ${browserName(provider)} ${where}.`;
}
