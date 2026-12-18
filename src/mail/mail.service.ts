/**
 * Each Profile's Outlook, read by the server.
 *
 *   - Connect: an admin (or a User the Profile is shared with) signs in to the
 *     Profile's Microsoft account once; the refresh token is kept encrypted.
 *   - Every couple of minutes (`mail-sync.ts`) new mail in the Inbox and Junk
 *     is read and sorted (`classify.ts`):
 *       next step  → the application moves to Screening (Round 1) (from Draft,
 *                    Applied, Expired or Other), the email to "Ongoing", and
 *                    the application's people get a bell notification;
 *       rejection  → the application moves to Failed, the email to "Failed";
 *       code/link  → kept for betaR (`takeCode`), the email left alone;
 *       auto-reply and everything else → left alone.
 *   - betaR asks for an emailed code (`GET /api/mail/code`): the mailbox is
 *     read right then, and again every few seconds while it waits.
 *
 * Only an email's facts are stored (sender, subject, what it was, what was
 * done), not its text. Codes and links are cleared after a day.
 */
import { z } from 'zod';
import { isAdmin, type Actor } from '../auth/actor.js';
import { decryptSecret, encryptSecret } from '../crypto/secret-box.js';
import { env } from '../env.js';
import { BadRequestError, NotFoundError, ServiceUnavailableError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { generateStructured } from '../ai/generate.js';
import { assertProfileAccess } from '../profiles/profile-prompts.service.js';
import { filesFollowStatus } from '../resume/store/file-rules.js';
import { DbBidStatus, fromDbStatus } from '../domain/status.js';
import { classify, type Classified, type MailKind } from './classify.js';
import { bestBid, type BidCandidate } from './match.js';
import * as graph from './graph.js';
import { signState, verifyState } from './oauth-state.js';

// ---------------------------------------------------------------- the Microsoft app

export interface MailSettingsView {
  clientId: string;
  hasSecret: boolean;
  redirectUri: string;
  /** Where the app registration comes from: saved on the website, the environment, or nowhere yet. */
  source: 'database' | 'environment' | 'none';
}

async function settingsRow() {
  return prisma.serverSettings.findUnique({
    where: { id: 1 },
    select: { microsoftClientId: true, microsoftClientSecret: true },
  });
}

/** The app registration in use, or null when none is set. */
export async function microsoftApp(): Promise<graph.MicrosoftApp | null> {
  const row = await settingsRow();
  const clientId = row?.microsoftClientId?.trim() || env.MICROSOFT_CLIENT_ID?.trim() || '';
  const clientSecret = decryptSecret(row?.microsoftClientSecret) || env.MICROSOFT_CLIENT_SECRET?.trim() || '';
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri: env.MICROSOFT_REDIRECT_URI };
}

async function requireApp(): Promise<graph.MicrosoftApp> {
  const app = await microsoftApp();
  if (!app) {
    throw new ServiceUnavailableError(
      'Outlook is not set up yet: an admin must save the Microsoft app (Client ID and secret) in Edit Profile → Email.',
    );
  }
  return app;
}

export async function getSettings(): Promise<MailSettingsView> {
  const row = await settingsRow();
  const fromDb = Boolean(row?.microsoftClientId && row.microsoftClientSecret);
  const fromEnv = Boolean(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET);
  return {
    clientId: row?.microsoftClientId || env.MICROSOFT_CLIENT_ID || '',
    hasSecret: Boolean(row?.microsoftClientSecret || env.MICROSOFT_CLIENT_SECRET),
    redirectUri: env.MICROSOFT_REDIRECT_URI,
    source: fromDb ? 'database' : fromEnv ? 'environment' : 'none',
  };
}

export const MailSettingsSchema = z.object({
  clientId: z.string().trim().max(200),
  /** Left out or empty: the saved secret stays. */
  clientSecret: z.string().trim().max(500).optional(),
});
export type MailSettingsInput = z.infer<typeof MailSettingsSchema>;

export async function saveSettings(input: MailSettingsInput): Promise<MailSettingsView> {
  if (input.clientId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.clientId)) {
    throw new BadRequestError('The Client ID is a GUID like 1a2b3c4d-1234-5678-9abc-1234567890ab (the "Application (client) ID").');
  }
  const secret = input.clientSecret ? { microsoftClientSecret: encryptSecret(input.clientSecret) } : {};
  await prisma.serverSettings.upsert({
    where: { id: 1 },
    create: { id: 1, microsoftClientId: input.clientId || null, ...secret },
    update: { microsoftClientId: input.clientId || null, ...secret },
  });
  return getSettings();
}

// ---------------------------------------------------------------- connecting a Profile

export async function connectUrl(
  actor: Actor,
  profileId: string,
  origin: string | undefined,
  returnPath: string | undefined,
): Promise<{ url: string }> {
  if (actor.profileId) throw new BadRequestError('Connect Outlook from the website.');
  await assertProfileAccess(actor, profileId);
  const app = await requireApp();
  const profile = await prisma.profile.findUniqueOrThrow({ where: { id: profileId }, select: { email: true } });
  const state = signState({
    profileId,
    userId: actor.id,
    origin: safeOrigin(origin),
    returnPath: returnPath && /^\/[^/\\]/.test(returnPath) ? returnPath : `/profiles/${profileId}`,
  });
  return { url: graph.authorizeUrl(app, state, profile.email || undefined) };
}

/** Back to the website the person came from: one of the API's own origins, else the redirect URI's. */
export function safeOrigin(origin: string | undefined): string {
  const fallback = new URL(env.MICROSOFT_REDIRECT_URI).origin;
  if (!origin) return fallback;
  try {
    const url = new URL(origin);
    const host = url.hostname.replace(/^www\./, '');
    const ownHost = new URL(fallback).hostname.replace(/^www\./, '');
    if (host === ownHost || env.corsOrigins.includes(url.origin)) return url.origin;
  } catch {
    // Not a URL: the fallback.
  }
  return fallback;
}

/** Microsoft's redirect back: the code for tokens, the mailbox saved. Answers where to send the browser. */
export async function finishConnect(query: Record<string, unknown>): Promise<string> {
  const state = verifyState(String(query.state ?? ''));
  if (!state) return `${new URL(env.MICROSOFT_REDIRECT_URI).origin}/profiles?mail=error&message=${encodeURIComponent('The sign-in link expired. Try Connect again.')}`;
  // An Upwork user's mailbox to send proposals from (2026-12-17): the same redirect, its own handler.
  if (state.kind === 'upwork') return (await import('../upwork/upwork-mailboxes.js')).finishOutlookConnect(state, query);
  const back = (outcome: string, message = '') =>
    `${state.origin}${state.returnPath}${state.returnPath.includes('?') ? '&' : '?'}tab=email&mail=${outcome}${message ? `&message=${encodeURIComponent(message)}` : ''}`;

  if (query.error) return back('error', String(query.error_description ?? query.error).split(/\r?\n/)[0]!.slice(0, 300));
  const code = String(query.code ?? '');
  if (!code) return back('error', 'Microsoft sent no sign-in code.');

  try {
    const app = await requireApp();
    const tokens = await graph.tokensFromCode(app, code);
    if (!tokens.refreshToken) return back('error', 'Microsoft gave no lasting sign-in (offline access). Try again.');
    const who = await graph.me(tokens.accessToken);
    const data = {
      address: who.address,
      displayName: who.displayName,
      refreshToken: encryptSecret(tokens.refreshToken),
      connectedById: state.userId,
      connectedAt: new Date(),
      active: true,
      lastError: null,
    };
    const account = await prisma.mailAccount.upsert({
      where: { profileId: state.profileId },
      create: { profileId: state.profileId, ...data },
      update: data,
    });
    accessCache.set(account.id, tokens);
    logger.info({ profileId: state.profileId, address: who.address }, 'Mail: Outlook connected');
    // The first read now, not in two minutes.
    void syncAccount(account.id).catch((error) => logger.warn({ err: error }, 'Mail: first read failed'));
    return back('connected');
  } catch (error) {
    logger.warn({ err: error, profileId: state.profileId }, 'Mail: connecting Outlook failed');
    return back('error', error instanceof Error ? error.message : 'Connecting failed.');
  }
}

export async function disconnect(actor: Actor, profileId: string): Promise<void> {
  if (actor.profileId) throw new BadRequestError('Disconnect Outlook from the website.');
  await assertProfileAccess(actor, profileId);
  const account = await prisma.mailAccount.findUnique({ where: { profileId }, select: { id: true } });
  if (!account) return;
  accessCache.delete(account.id);
  await prisma.mailAccount.delete({ where: { id: account.id } });
}

// ---------------------------------------------------------------- status of one Profile

export interface MailMessageView {
  id: string;
  receivedAt: string;
  fromName: string;
  fromAddress: string;
  subject: string;
  kind: MailKind;
  reason: string;
  bid: { id: string; company: string; role: string } | null;
  statusFrom: string | null;
  statusTo: string | null;
  movedTo: string | null;
  codeUsed: boolean;
}

export interface ProfileMailView {
  configured: boolean;
  account: {
    address: string;
    displayName: string;
    connectedAt: string;
    lastSyncAt: string | null;
    lastError: string | null;
    active: boolean;
  } | null;
  messages: MailMessageView[];
}

export async function profileMail(actor: Actor, profileId: string): Promise<ProfileMailView> {
  await assertProfileAccess(actor, profileId);
  const configured = Boolean(await microsoftApp());
  const account = await prisma.mailAccount.findUnique({ where: { profileId } });
  if (!account) return { configured, account: null, messages: [] };
  const rows = await prisma.mailMessage.findMany({
    where: { accountId: account.id, kind: { not: 'other' } },
    orderBy: { receivedAt: 'desc' },
    take: 50,
    include: { bid: { select: { id: true, company: true, role: true } } },
  });
  return {
    configured,
    account: {
      address: account.address,
      displayName: account.displayName,
      connectedAt: account.connectedAt.toISOString(),
      lastSyncAt: account.lastSyncAt?.toISOString() ?? null,
      lastError: account.lastError,
      active: account.active,
    },
    messages: rows.map((row) => ({
      id: row.id,
      receivedAt: row.receivedAt.toISOString(),
      fromName: row.fromName,
      fromAddress: row.fromAddress,
      subject: row.subject,
      kind: row.kind as MailKind,
      reason: row.reason,
      bid: row.bid,
      statusFrom: row.statusFrom ? fromDbStatus(row.statusFrom) : null,
      statusTo: row.statusTo ? fromDbStatus(row.statusTo) : null,
      movedTo: row.movedTo,
      codeUsed: Boolean(row.usedAt),
    })),
  };
}

// ---------------------------------------------------------------- reading a mailbox

const accessCache = new Map<string, graph.Tokens>();

/** An access token for the account, refreshed when old; a refused sign-in marks the account. */
async function accessToken(accountId: string): Promise<string> {
  const cached = accessCache.get(accountId);
  if (cached && cached.expiresAt > Date.now()) return cached.accessToken;

  const app = await requireApp();
  const account = await prisma.mailAccount.findUniqueOrThrow({ where: { id: accountId } });
  const refresh = decryptSecret(account.refreshToken);
  if (!refresh) {
    await markSignInExpired(accountId, 'The saved sign-in cannot be read (the server key changed): Connect again.');
    throw new graph.SignInExpiredError('unreadable refresh token');
  }
  try {
    const tokens = await graph.tokensFromRefresh(app, refresh);
    accessCache.set(accountId, tokens);
    if (tokens.refreshToken && tokens.refreshToken !== refresh) {
      await prisma.mailAccount.update({ where: { id: accountId }, data: { refreshToken: encryptSecret(tokens.refreshToken) } });
    }
    return tokens.accessToken;
  } catch (error) {
    if (error instanceof graph.SignInExpiredError) {
      await markSignInExpired(accountId, `Microsoft ended the sign-in (${error.message.slice(0, 160)}): Connect again.`);
    }
    throw error;
  }
}

async function markSignInExpired(accountId: string, message: string): Promise<void> {
  accessCache.delete(accountId);
  await prisma.mailAccount.update({ where: { id: accountId }, data: { active: false, lastError: message } });
}

const FOLDERS = ['inbox', 'junkemail'] as const;
const FIRST_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
/** Each read starts this much before the last one ended: late-delivered mail is not missed (repeats are skipped). */
const OVERLAP_MS = 15 * 60 * 1000;

/** Statuses a next step moves to Screening (Round 1) from. */
const NEXT_FROM = new Set<DbBidStatus>([DbBidStatus.DRAFT, DbBidStatus.APPLIED, DbBidStatus.EXPIRED, DbBidStatus.OTHER]);
/** Statuses a rejection moves to Failed from: anything still open. */
const REJECT_FROM = new Set<DbBidStatus>([
  DbBidStatus.DRAFT,
  DbBidStatus.APPLIED,
  DbBidStatus.SCREENING_ROUND_1,
  DbBidStatus.INTERVIEW_ROUND_2,
  DbBidStatus.INTERVIEW_ROUND_3,
  DbBidStatus.FINAL_INTERVIEW,
  DbBidStatus.EXPIRED,
  DbBidStatus.OTHER,
]);
const FOLDER_FOR: Partial<Record<MailKind, string>> = { next_step: 'Ongoing', rejection: 'Failed' };

export interface SyncSummary {
  read: number;
  nextSteps: number;
  rejections: number;
  codes: number;
  statusChanges: number;
}

const syncing = new Map<string, Promise<SyncSummary>>();

/** Read new mail for one account and act on it. One read at a time per account. */
export function syncAccount(accountId: string): Promise<SyncSummary> {
  const running = syncing.get(accountId);
  if (running) return running;
  const job = runSync(accountId)
    .catch((error) => {
      // An access token Microsoft stopped taking: a fresh one from the refresh token, once.
      if (error instanceof graph.SignInExpiredError && accessCache.has(accountId)) {
        accessCache.delete(accountId);
        return runSync(accountId);
      }
      throw error;
    })
    .finally(() => syncing.delete(accountId));
  syncing.set(accountId, job);
  return job;
}

async function runSync(accountId: string): Promise<SyncSummary> {
  const summary: SyncSummary = { read: 0, nextSteps: 0, rejections: 0, codes: 0, statusChanges: 0 };
  const account = await prisma.mailAccount.findUniqueOrThrow({ where: { id: accountId } });
  if (!account.active) return summary;
  const startedAt = new Date();
  const since = new Date((account.syncedUntil?.getTime() ?? startedAt.getTime() - FIRST_LOOKBACK_MS) - OVERLAP_MS);

  try {
    const token = await accessToken(accountId);
    const seen = new Set(
      (
        await prisma.mailMessage.findMany({
          where: { accountId, receivedAt: { gte: new Date(since.getTime() - 60_000) } },
          select: { messageId: true },
        })
      ).map((row) => row.messageId),
    );
    const folderIds = new Map<string, string>();

    for (const folder of FOLDERS) {
      const messages = await graph.messagesSince(token, folder, since);
      for (const message of messages) {
        if (seen.has(message.id)) continue;
        seen.add(message.id);
        summary.read += 1;
        const result = await handleMessage(account.id, account.profileId, token, message, folderIds);
        if (result.kind === 'next_step') summary.nextSteps += 1;
        if (result.kind === 'rejection') summary.rejections += 1;
        if (result.kind === 'code') summary.codes += 1;
        if (result.statusChanged) summary.statusChanges += 1;
      }
    }

    await prisma.mailAccount.update({
      where: { id: accountId },
      data: { syncedUntil: startedAt, lastSyncAt: new Date(), lastError: null },
    });
    // Codes and links are needed for minutes, not kept.
    await prisma.mailMessage.updateMany({
      where: { accountId, OR: [{ code: { not: null } }, { link: { not: null } }], receivedAt: { lt: new Date(Date.now() - 86_400_000) } },
      data: { code: null, link: null },
    });
    if (summary.read) logger.info({ accountId, ...summary }, 'Mail: read new mail');
    return summary;
  } catch (error) {
    // A refused sign-in has already been written, with what to do about it.
    if (!(error instanceof graph.SignInExpiredError)) {
      const message = error instanceof Error ? error.message : String(error);
      await prisma.mailAccount
        .update({ where: { id: accountId }, data: { lastSyncAt: new Date(), lastError: message.slice(0, 500) } })
        .catch(() => undefined);
    }
    throw error;
  }
}

const AiKindSchema = z.object({
  kind: z.enum(['next_step', 'rejection', 'received', 'other']),
  reason: z.string().max(300),
});

/** The AI's word on an email the rules could not place; "other" when no AI is set up or it fails. */
async function askAi(message: graph.GraphMessage, rules: Classified): Promise<Classified> {
  try {
    const { value } = await generateStructured({
      schema: AiKindSchema,
      name: 'mail_kind',
      label: 'email check',
      system:
        'You sort emails a job applicant received. Answer with one kind: "next_step" (the employer or recruiter wants a concrete next step: ' +
        'an interview, a call, a time to talk, an assessment or test, an offer), "rejection" (they will not go forward with the applicant, ' +
        'or the job was closed or filled), "received" (an automatic "we received your application" reply, or a promise to be in touch later), ' +
        'or "other" (anything else: newsletters, job alerts, marketing, account notices). A conditional promise ("if your skills match, we ' +
        'will reach out to schedule an interview") is "received", not "next_step". Give a one-sentence reason.',
      user: `From: ${message.fromName} <${message.fromAddress}>\nSubject: ${message.subject}\n\n${message.body.slice(0, 4000)}`,
    });
    return { kind: value.kind, unsure: false, reason: `AI: ${value.reason}` };
  } catch {
    return { ...rules, kind: 'other', reason: `${rules.reason} (left alone: no AI answer)` };
  }
}

async function handleMessage(
  accountId: string,
  profileId: string,
  token: string,
  message: graph.GraphMessage,
  folderIds: Map<string, string>,
): Promise<{ kind: MailKind; statusChanged: boolean }> {
  let result = classify(message);
  if (result.unsure) result = await askAi(message, result);

  // The application, for replies only.
  let bid: { id: string; status: DbBidStatus; userId: string; company: string; role: string } | null = null;
  if (result.kind === 'next_step' || result.kind === 'rejection') {
    const candidates = await profileBids(profileId, message.receivedAt);
    const best = bestBid(message, candidates.map((row) => row.candidate));
    if (best) bid = candidates.find((row) => row.candidate.id === best.bid.id)!.row;
  }

  // Written before anything is done, so a second server reading the same mailbox does nothing twice.
  let row;
  try {
    row = await prisma.mailMessage.create({
      data: {
        accountId,
        messageId: message.id,
        receivedAt: message.receivedAt,
        fromAddress: message.fromAddress.slice(0, 300),
        fromName: message.fromName.slice(0, 300),
        subject: message.subject.slice(0, 500),
        kind: result.kind,
        reason: result.reason.slice(0, 500),
        code: result.code ?? null,
        link: result.link?.slice(0, 2000) ?? null,
        bidId: bid?.id ?? null,
      },
    });
  } catch (error) {
    if ((error as { code?: string }).code === 'P2002') return { kind: result.kind, statusChanged: false };
    throw error;
  }

  // The application's status.
  let statusTo: DbBidStatus | null = null;
  if (bid && result.kind === 'next_step' && NEXT_FROM.has(bid.status)) statusTo = DbBidStatus.SCREENING_ROUND_1;
  if (bid && result.kind === 'rejection' && REJECT_FROM.has(bid.status)) statusTo = DbBidStatus.FAILED;
  if (bid && statusTo) {
    await prisma.bid.update({ where: { id: bid.id }, data: { status: statusTo } });
    if (statusTo === DbBidStatus.SCREENING_ROUND_1) {
      await prisma.bid.updateMany({ where: { id: bid.id, appliedAt: null }, data: { appliedAt: message.receivedAt } });
    }
    filesFollowStatus([bid.id], statusTo);
  }

  // The email's folder.
  let movedTo: string | null = null;
  const folder = FOLDER_FOR[result.kind];
  if (folder) {
    try {
      let id = folderIds.get(folder);
      if (!id) {
        id = await graph.folderId(token, folder);
        folderIds.set(folder, id);
      }
      await graph.moveMessage(token, message.id, id);
      movedTo = folder;
    } catch (error) {
      logger.warn({ err: error, accountId, folder }, 'Mail: could not move an email');
    }
  }

  await prisma.mailMessage.update({
    where: { id: row.id },
    data: { statusFrom: statusTo ? bid!.status : null, statusTo, movedTo },
  });

  if (result.kind === 'next_step') await notifyNextStep(profileId, message, bid, statusTo, movedTo);
  return { kind: result.kind, statusChanged: Boolean(statusTo) };
}

/** The Profile's applications an email might be about: saved in the 6 months before it arrived. */
async function profileBids(profileId: string, receivedAt: Date) {
  const rows = await prisma.bid.findMany({
    where: {
      profileId,
      createdAt: { gte: new Date(receivedAt.getTime() - 183 * 86_400_000), lte: new Date(receivedAt.getTime() + 60_000) },
      status: { not: DbBidStatus.SKIP },
    },
    select: { id: true, status: true, userId: true, company: true, role: true, jobCheck: true, appliedAt: true, createdAt: true },
  });
  return rows.map((row) => {
    const check = (row.jobCheck ?? {}) as { recruiterName?: string | null; clientName?: string | null };
    const candidate: BidCandidate = {
      id: row.id,
      company: row.company,
      role: row.role,
      otherNames: [check.recruiterName, check.clientName].filter((name): name is string => Boolean(name)),
      at: row.appliedAt ?? row.createdAt,
    };
    return { candidate, row: { id: row.id, status: row.status, userId: row.userId, company: row.company, role: row.role } };
  });
}

/** A bell notification to the application's owner and everyone the Profile is shared with. */
async function notifyNextStep(
  profileId: string,
  message: graph.GraphMessage,
  bid: { id: string; userId: string; company: string; role: string } | null,
  statusTo: DbBidStatus | null,
  movedTo: string | null,
): Promise<void> {
  const shares = await prisma.profileShare.findMany({ where: { profileId }, select: { userId: true } });
  const recipients = new Set(shares.map((share) => share.userId));
  if (bid) recipients.add(bid.userId);
  if (recipients.size === 0) return;
  const what = bid ? `${bid.company} — ${bid.role}` : message.fromName || message.fromAddress;
  const done = [
    statusTo ? `Status → ${fromDbStatus(statusTo)}.` : bid ? '' : 'No matching application found.',
    movedTo ? `Moved to "${movedTo}" in Outlook.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  await prisma.notification.createMany({
    data: [...recipients].map((recipientId) => ({
      recipientId,
      senderId: null,
      title: `Next step: ${what}`.slice(0, 200),
      message: `Email from ${message.fromName || message.fromAddress}: "${message.subject}". ${done}`.trim().slice(0, 2000),
      link: bid ? `/applications/${bid.id}/edit` : null,
    })),
  });
}

/** Every connected, working mailbox, one after another. */
export async function syncAll(): Promise<void> {
  if (!(await microsoftApp())) return;
  const accounts = await prisma.mailAccount.findMany({ where: { active: true }, select: { id: true } });
  for (const account of accounts) {
    await syncAccount(account.id).catch((error) => logger.warn({ err: error, accountId: account.id }, 'Mail: read failed'));
  }
}

export async function checkNow(actor: Actor, profileId: string): Promise<SyncSummary> {
  await assertProfileAccess(actor, profileId);
  const account = await prisma.mailAccount.findUnique({ where: { profileId }, select: { id: true, active: true } });
  if (!account) throw new NotFoundError('Outlook is not connected for this profile.');
  if (!account.active) throw new BadRequestError('The Outlook sign-in ended: Connect again.');
  return syncAccount(account.id);
}

// ---------------------------------------------------------------- emailed codes for betaR

export interface CodeAnswer {
  code: string | null;
  link: string | null;
  from: string;
  subject: string;
  receivedAt: string | null;
}

const NO_CODE: CodeAnswer = { code: null, link: null, from: '', subject: '', receivedAt: null };

/**
 * The newest emailed code or link received after `since`, not taken before.
 * The mailbox is read now and every 5 seconds until `waitMs` is up. A code
 * is handed out once.
 */
export async function takeCode(
  actor: Actor,
  input: { profileId?: string; since: Date; waitMs: number },
): Promise<CodeAnswer> {
  const profileId = actor.profileId ?? input.profileId;
  if (!profileId) throw new BadRequestError('Which profile? Send profileId.');
  if (!actor.profileId && !isAdmin(actor)) await assertProfileAccess(actor, profileId);
  const account = await prisma.mailAccount.findUnique({ where: { profileId }, select: { id: true, active: true } });
  if (!account) throw new NotFoundError('Outlook is not connected for this profile (Edit Profile → Email on romva.space).');
  if (!account.active) throw new BadRequestError('The Outlook sign-in for this profile ended: Connect again on romva.space.');

  // A minute's slack: the site's clock and Microsoft's are not the browser's.
  const after = new Date(input.since.getTime() - 60_000);
  const deadline = Date.now() + input.waitMs;
  for (;;) {
    await syncAccount(account.id).catch((error) => logger.warn({ err: error }, 'Mail: read for a code failed'));
    const row = await prisma.mailMessage.findFirst({
      where: { accountId: account.id, kind: 'code', usedAt: null, receivedAt: { gte: after }, OR: [{ code: { not: null } }, { link: { not: null } }] },
      orderBy: { receivedAt: 'desc' },
    });
    if (row) {
      const taken = await prisma.mailMessage.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
      if (taken.count === 1) {
        return {
          code: row.code,
          link: row.link,
          from: row.fromName || row.fromAddress,
          subject: row.subject,
          receivedAt: row.receivedAt.toISOString(),
        };
      }
      continue;
    }
    if (Date.now() + 5_000 > deadline) return NO_CODE;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
}
