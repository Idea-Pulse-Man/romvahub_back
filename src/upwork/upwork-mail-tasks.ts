/**
 * Proposal emails from the mail signed in in the user's browser (PLAN.md §1 phase 3, 2026-12-18).
 *
 * A mailbox of kind `browser` has no password: betaU sends from Gmail or Outlook on the web, in a window of the
 * user's own Chrome. Apply (or the mailbox's Test) makes a task here, with the email as it goes out; the romva page
 * hands betaU only its id (romva-bridge.js). betaU reads it with its Upwork token and takes it once (a second take
 * is refused, so one click never sends twice), opens the compose page, fills it, presses Send and says how it went.
 * Only "sent" marks the job Applied.
 *
 * A task nobody took in 10 minutes (betaU off, or signed in as someone else) fails with the reason; one taken but
 * not reported in 10 minutes fails too, telling the user to look in the Sent folder before sending again.
 */
import { ConflictError, NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { publish, setSharedStatus } from './live.js';

/**
 * The mail sites sent from in the browser: Gmail, Outlook.com, Outlook for work or school (betaU and betaM), and
 * since betaM (PLAN.md §8, 2026-12-21) Yahoo Mail and AOL Mail (betaM only).
 */
export const BROWSER_PROVIDERS = ['gmail', 'outlook', 'office', 'yahoo', 'aol'] as const;
export type BrowserProvider = (typeof BROWSER_PROVIDERS)[number];

export const BROWSER_NAMES: Record<BrowserProvider, string> = {
  gmail: 'Gmail',
  outlook: 'Outlook',
  office: 'Outlook (work or school)',
  yahoo: 'Yahoo Mail',
  aol: 'AOL Mail',
};

/** The sites only betaM sends from (betaU has no page code for them). */
export const BETAM_ONLY: readonly string[] = ['yahoo', 'aol'];

/**
 * betaM (PLAN.md §8) asks for the next due email every minute. While it has asked lately, romva knows its emails
 * get taken without the page handing them over, so a browser mailbox can wait for its gap (§7). In memory: one
 * server process; after a restart betaM's next ask (a minute) brings it back.
 */
const betamSeen = new Map<string, number>();
const BETAM_FRESH_MS = 3 * 60_000;

export function noteBetamSeen(userId: string, now = Date.now()): void {
  betamSeen.set(userId, now);
}

export function betamActive(userId: string, now = Date.now()): boolean {
  const at = betamSeen.get(userId);
  return at !== undefined && now - at < BETAM_FRESH_MS;
}

/** Tests: forget every betaM. */
export function forgetBetam(): void {
  betamSeen.clear();
}

/** How long a task waits for betaU to take it, and for betaU to say how it went. */
const WAIT_MS = 10 * 60_000;
const SEND_MS = 10 * 60_000;
/** Tasks are kept this long (their HTML with them), then removed. */
const KEEP_DAYS = 30;

/** What a sent email was for: the proposal (Apply) or a follow-up (2026-12-20). */
export type SentKind = 'proposal' | 'followup';

export type MailTaskStatus = 'waiting' | 'sending' | 'sent' | 'failed';

export interface MailTaskView {
  id: string;
  status: MailTaskStatus;
  /** Why it failed (null: it did not). */
  message: string | null;
  provider: string;
  from: string;
  to: string;
  createdAt: string;
  finishedAt: string | null;
}

type TaskRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkMailTask.findUnique>>>;

const statusOf = (value: string): MailTaskStatus => (['waiting', 'sending', 'sent', 'failed'].includes(value) ? (value as MailTaskStatus) : 'failed');

export const mailTaskView = (row: TaskRow): MailTaskView => ({
  id: row.id,
  status: statusOf(row.status),
  message: row.message,
  provider: row.provider,
  from: row.fromAddress,
  to: row.toAddress,
  createdAt: row.createdAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
});

const providerName = (provider: string) => BROWSER_NAMES[provider as BrowserProvider] ?? provider;

/** A new task for betaU: the email exactly as it goes out. */
export async function startMailTask(input: {
  userId: string;
  jobUserId: string | null;
  mailbox: { id: string; provider: string; address: string };
  to: string;
  subject: string;
  html: string;
  text: string;
  /** A follow-up (2026-12-20); else the proposal. */
  kind?: SentKind;
  /** Inbox first (PLAN.md §6): a plain letter while the job has a designed email. */
  heldDesign?: boolean;
}): Promise<MailTaskView> {
  const row = await prisma.upworkMailTask.create({
    data: {
      kind: input.kind ?? 'proposal',
      userId: input.userId,
      jobUserId: input.jobUserId,
      mailboxId: input.mailbox.id,
      provider: input.mailbox.provider,
      fromAddress: input.mailbox.address,
      toAddress: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
      heldDesign: input.heldDesign ?? false,
    },
  });
  return mailTaskView(row);
}

/** The user's tasks past their time end, with the reason (read before any view or take). */
export async function expireMailTasks(userId: string, now = Date.now()): Promise<void> {
  await prisma.upworkMailTask.updateMany({
    where: { userId, status: 'waiting', createdAt: { lt: new Date(now - WAIT_MS) } },
    data: {
      status: 'failed',
      message: 'Nobody took it in 10 minutes. Is betaM (or betaU) on in Chrome, signed in as you, with the mail site signed in? Press Apply again.',
      finishedAt: new Date(now),
    },
  });
  await prisma.upworkMailTask.updateMany({
    where: { userId, status: 'sending', takenAt: { lt: new Date(now - SEND_MS) } },
    data: {
      status: 'failed',
      message: 'betaM or betaU said nothing for 10 minutes. Look in the mailbox’s Sent folder before sending again.',
      finishedAt: new Date(now),
    },
  });
}

/** The newest task of a job's proposal (in the last day), for the Proposal tab. */
export async function latestMailTask(jobUserId: string): Promise<MailTaskView | null> {
  const row = await prisma.upworkMailTask.findFirst({
    where: { jobUserId, createdAt: { gt: new Date(Date.now() - 86_400_000) } },
    orderBy: { createdAt: 'desc' },
  });
  return row ? mailTaskView(row) : null;
}

async function ownTask(userId: string, id: string): Promise<TaskRow> {
  const row = await prisma.upworkMailTask.findUnique({ where: { id } });
  if (!row || row.userId !== userId) throw new NotFoundError('No such email to send on this account.');
  return row;
}

/** What betaU sends. */
export interface MailTaskForBetaU {
  id: string;
  provider: string;
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  /** A mailbox's Test (no job). */
  test: boolean;
}

/**
 * betaU takes the task (once: a second take is refused, so a click never sends twice). `peek`: only its state,
 * not taken (the romva page, waiting for the outcome).
 */
export async function takeMailTask(userId: string, id: string, { peek = false } = {}): Promise<MailTaskForBetaU | MailTaskView> {
  await expireMailTasks(userId);
  const row = await ownTask(userId, id);
  if (peek) return mailTaskView(row);
  if (row.status !== 'waiting') {
    throw new ConflictError(
      row.status === 'sent'
        ? 'This email was sent already.'
        : row.status === 'sending'
          ? 'betaU is sending this email already.'
          : `This email was stopped: ${row.message ?? 'it failed'}`,
    );
  }
  const { count } = await prisma.upworkMailTask.updateMany({ where: { id, status: 'waiting' }, data: { status: 'sending', takenAt: new Date() } });
  if (!count) throw new ConflictError('betaU is sending this email already.');
  return { id: row.id, provider: row.provider, from: row.fromAddress, to: row.toAddress, subject: row.subject, html: row.html, text: row.text, test: !row.jobUserId };
}

/**
 * betaM (PLAN.md §8): the user's oldest waiting email, taken (once), or null. The ask is noted: betaM is on, so a
 * browser mailbox's emails may wait for their gap.
 */
export async function nextMailTask(userId: string): Promise<MailTaskForBetaU | null> {
  noteBetamSeen(userId);
  await expireMailTasks(userId);
  const waiting = await prisma.upworkMailTask.findMany({ where: { userId, status: 'waiting' }, orderBy: { createdAt: 'asc' }, take: 5, select: { id: true } });
  for (const { id } of waiting) {
    try {
      return (await takeMailTask(userId, id)) as MailTaskForBetaU;
    } catch (error) {
      // Taken by betaU (or another betaM) in the meantime: the next one.
      if (!(error instanceof ConflictError)) throw error;
    }
  }
  return null;
}

/**
 * A proposal email went out (from any mailbox): kept in the job's sent list, the job marked Applied (a Reply stays
 * Reply), and the mailbox noted as the profile's last one.
 */
export async function recordSent(
  jobUserId: string,
  sent: { mailboxId: string | null; from: string; to: string; subject: string; messageId: string | null; threadId?: string | null; heldDesign?: boolean; kind?: SentKind },
): Promise<void> {
  const link = await prisma.upworkJobUser.findUnique({
    where: { id: jobUserId },
    select: { id: true, userId: true, jobId: true, status: true, proposalBidderName: true, proposalBidderCountry: true },
  });
  if (!link) return;
  const kind = sent.kind ?? 'proposal';
  // Who bid (2026-12-20): the proposal's bidder now; a follow-up keeps the bidder of the proposal it follows.
  const first =
    kind === 'followup'
      ? await prisma.upworkMailSent.findFirst({ where: { jobUserId: link.id, kind: 'proposal' }, orderBy: { sentAt: 'desc' }, select: { bidderName: true, bidderCountry: true } })
      : null;
  await prisma.upworkMailSent.create({
    data: {
      jobUserId: link.id,
      mailboxId: sent.mailboxId,
      fromAddress: sent.from,
      toAddress: sent.to,
      subject: sent.subject,
      messageId: sent.messageId,
      threadId: sent.threadId ?? null,
      heldDesign: sent.heldDesign ?? false,
      kind,
      bidderName: first ? first.bidderName : link.proposalBidderName,
      bidderCountry: first ? first.bidderCountry : link.proposalBidderCountry,
    },
  });
  // The follow-up went: its text is cleared for the next one.
  if (kind === 'followup') await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalFollowUp: null } });
  // Applied, for every user who has the job (the status is shared); a Reply stays a Reply.
  await setSharedStatus(link.jobId, 'APPLIED', ['REPLY']);
  if (sent.mailboxId) {
    await prisma.upworkUserSettings.upsert({
      where: { userId: link.userId },
      create: { userId: link.userId, lastMailboxId: sent.mailboxId },
      update: { lastMailboxId: sent.mailboxId },
    });
  }
}

/** betaU: the email went out. Taken late (after it timed out here) still counts: it did go. Twice: once. */
export async function mailTaskSent(userId: string, id: string): Promise<MailTaskView> {
  const row = await ownTask(userId, id);
  const { count } = await prisma.upworkMailTask.updateMany({
    where: { id, status: { not: 'sent' } },
    data: { status: 'sent', message: null, finishedAt: new Date() },
  });
  if (count) {
    if (row.mailboxId) {
      await prisma.upworkMailbox.updateMany({ where: { id: row.mailboxId }, data: { lastUsedAt: new Date(), lastError: null } });
    }
    if (row.jobUserId) {
      await recordSent(row.jobUserId, { mailboxId: row.mailboxId, from: row.fromAddress, to: row.toAddress, subject: row.subject, messageId: null, heldDesign: row.heldDesign, kind: row.kind === 'followup' ? 'followup' : 'proposal' });
    }
  }
  return mailTaskView(await ownTask(userId, id));
}

/** betaU (or the page that could not hand it over): it did not go, and why. A sent one stays sent. */
export async function mailTaskFailed(userId: string, id: string, reason: string): Promise<MailTaskView> {
  const row = await ownTask(userId, id);
  const message = reason.trim().slice(0, 500) || `${providerName(row.provider)} in the browser did not send it.`;
  const { count } = await prisma.upworkMailTask.updateMany({
    where: { id, status: { in: ['waiting', 'sending'] } },
    data: { status: 'failed', message, finishedAt: new Date() },
  });
  if (count && row.mailboxId) {
    await prisma.upworkMailbox.updateMany({ where: { id: row.mailboxId }, data: { lastError: message.slice(0, 300) } });
  }
  return mailTaskView(await ownTask(userId, id));
}

/** Tasks made more than KEEP_DAYS ago: removed (each holds its email's HTML). */
export async function purgeOldMailTasks(now = new Date()): Promise<number> {
  const { count } = await prisma.upworkMailTask.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - KEEP_DAYS * 86_400_000) } } });
  return count;
}
