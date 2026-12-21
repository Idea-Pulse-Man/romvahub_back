/**
 * Replies, unsubscribes and "address not found" read from the inbox (PLAN.md §9, 2026-12-21).
 *
 * The emails come from betaM (Gmail's feed of unread Inbox mail, in the user's browser) or from the server itself
 * (IMAP, app-password mailboxes: `mail-imap.ts`). Each one is looked at once (its key), and only when it is from an
 * address romva emailed for this user, or from a mail system (a bounce):
 *
 *   - **bounced** (address not found): the address is never emailed again; the follow-up goes to that person's
 *     other emails (proposal-mail.ts `followUpOf`);
 *   - **unsubscribed** ("please remove me"): every email of that person goes to "No more emails" (user, 2026-12-21:
 *     the whole person, not just the address);
 *   - **replied** (a real answer, not an out-of-office): the job turns Reply and its auto follow-up stops.
 *
 * Each mark shows next to the email on the job page and the Person cards page, and rings the bell once.
 */
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { savedContact } from './contact.service.js';
import { setSharedStatus } from './live.js';
import { jobRecipients, markNoMoreEmails, mailSettings } from './proposal-mail.js';
import type { ProposalLink } from './proposal.service.js';

export const MARK_KINDS = ['bounced', 'unsubscribed', 'replied'] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

/** One email of an inbox, as betaM or IMAP read it. */
export interface InboxItem {
  /** The mailbox it came to. */
  mailbox: string;
  /** Its own id there (Gmail's feed id, the Message-ID): read once. */
  key: string;
  fromName: string | null;
  fromEmail: string;
  subject: string;
  /** The start of its text (the new part of a reply; for a bounce, enough to hold the address). */
  snippet: string;
  at: Date | null;
}

export interface MailMarkView {
  id: string;
  email: string;
  kind: MarkKind;
  name: string | null;
  mailbox: string;
  jobUserId: string | null;
  subject: string;
  snippet: string;
  via: string;
  at: string;
}

const EMAIL = /[\w.+'-]+@[\w-]+(?:\.[\w-]+)+/g;
const DAY = 86_400_000;
/** How far back romva's sent emails count (a reply to an older one is not looked at). */
const SENT_DAYS = 120;

// ------------------------------------------------------------------ what an email is

/** A mail system's own email (a bounce or a delay notice), by its sender. */
export function fromMailSystem(fromEmail: string, fromName: string | null = null): boolean {
  const local = fromEmail.split('@')[0]?.toLowerCase() ?? '';
  return (
    /^(mailer-daemon|mailer_daemon|maildaemon|mail-daemon|postmaster|microsoftexchange[\w-]*|bounces?|mail-?delivery)$/.test(local) ||
    /mail delivery (subsystem|system)|mailer-daemon|postmaster/i.test(fromName ?? '')
  );
}

const BOUNCE_SUBJECT =
  /undeliverable|undelivered|delivery status notification \(failure\)|address not found|delivery (has )?failed|failure notice|returned mail|mail delivery failed|could not be delivered|message not delivered|delivery failure|non-?delivery/i;
const BOUNCE_TEXT =
  /address not found|couldn['’]?t be found|could not be found|does ?n[o'’]t exist|no such (user|address|mailbox|recipient)|user unknown|unknown (user|recipient)|recipient (address )?rejected|invalid (recipient|address|mailbox)|mailbox (unavailable|not found|does not exist)|account (has been )?(disabled|deleted)|wasn['’]?t delivered|couldn['’]?t be delivered|could not be delivered|undeliverable|permanent (error|failure)|5\.1\.\d|5\.4\.\d|domain not found|dns error/i;
/** A delay or a full mailbox: the address exists, it is no bounce. */
const NOT_GONE = /\(delay\)|delayed|will (retry|keep trying)|temporar(y|ily)|mailbox (is )?full|over quota|quota exceeded/i;

/** A bounce saying the address can't get mail. */
export function isBounce(item: Pick<InboxItem, 'fromEmail' | 'fromName' | 'subject' | 'snippet'>): boolean {
  const looks = fromMailSystem(item.fromEmail, item.fromName) || BOUNCE_SUBJECT.test(item.subject);
  const text = `${item.subject}\n${item.snippet}`;
  return looks && BOUNCE_TEXT.test(text) && !NOT_GONE.test(text);
}

const AUTO_REPLY =
  /automatic reply|auto(matic)?[- ]?(reply|response)|autoreply|out of (the )?office|\booo\b|away from (the )?office|on (vacation|holiday|leave)|abwesenheit|réponse automatique|respuesta automática|risposta automatica/i;

/** An out-of-office or other automatic answer (not the client answering). */
export function isAutoReply(item: Pick<InboxItem, 'subject' | 'snippet'>): boolean {
  return AUTO_REPLY.test(item.subject) || /^\s*(i am|i'm|i will be) (currently )?(out of|away|on (vacation|holiday|leave))/i.test(item.snippet);
}

const UNSUBSCRIBE =
  /\bunsubscribe\b|\bremove me\b|\bremove (my|this) (e-?mail|address|name|contact)|take me off|\bopt(ed)?[- ]?out\b|stop (e-?mailing|contacting|sending|messaging|spamming)|do not (contact|e-?mail|message|write)|don['’]?t (contact|e-?mail|message|write)|no (more|further) (e-?mails|emails|messages|contact)|delete my (e-?mail|contact|address|data|details)|(off|from) your (contact|mailing|email|e-mail)? ?list/i;

/**
 * The new part of a reply: above the quoted email ("On … wrote:", "-----Original Message-----", "From:" lines,
 * "> " lines). romva's own footer is in the quoted part, so its "unsubscribe" is not read as the client's.
 */
export function newPart(text: string): string {
  const lines: string[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*>/.test(line)) break;
    if (/^\s*on .{4,200}wrote:\s*$/i.test(line) || /^-{2,}\s*original message|^_{5,}|^\s*from:\s.+@/i.test(line)) break;
    lines.push(line);
  }
  return lines.join('\n').trim();
}

/** The client asks not to be emailed again. */
export function isUnsubscribe(item: Pick<InboxItem, 'subject' | 'snippet'>): boolean {
  const subject = item.subject.replace(/^\s*((re|fw|fwd|aw|sv)\s*:\s*)+/i, '');
  return UNSUBSCRIBE.test(subject) || UNSUBSCRIBE.test(newPart(item.snippet).slice(0, 600));
}

// ------------------------------------------------------------------ what romva sent

interface Sent {
  jobUserId: string | null;
  from: string;
  subject: string;
  sentAt: Date;
}

/** Every address romva emailed for this user lately, with what went to it (newest first). */
export async function emailedBy(userId: string, now = new Date()): Promise<Map<string, Sent[]>> {
  const rows = await prisma.upworkMailSent.findMany({
    where: { sentAt: { gt: new Date(now.getTime() - SENT_DAYS * DAY) }, OR: [{ mailbox: { userId } }, { jobUser: { userId } }] },
    orderBy: { sentAt: 'desc' },
    select: { jobUserId: true, fromAddress: true, toAddress: true, subject: true, sentAt: true },
    take: 5000,
  });
  const map = new Map<string, Sent[]>();
  for (const row of rows) {
    for (const one of row.toAddress.split(/[,;]/)) {
      const email = one.trim().toLowerCase();
      if (!email) continue;
      const list = map.get(email) ?? [];
      list.push({ jobUserId: row.jobUserId, from: row.fromAddress.toLowerCase(), subject: row.subject, sentAt: row.sentAt });
      map.set(email, list);
    }
  }
  return map;
}

/** betaM's list (PLAN.md §9): only emails from these addresses (and mail systems) are sent to romva. */
export async function watchList(userId: string): Promise<string[]> {
  return [...(await emailedBy(userId)).keys()].slice(0, 3000);
}

const bare = (subject: string) => subject.replace(/^\s*((re|fw|fwd|aw|sv|undeliverable|undelivered)\s*:\s*)+/i, '').trim().toLowerCase();

/**
 * The addresses a bounce is about: those in it that romva emailed (the mailbox's own left out); none named: the
 * recipients of the email whose subject it carries ("Undeliverable: Re: …"), sent from that mailbox.
 */
export function bouncedAddresses(item: InboxItem, emailed: Map<string, Sent[]>): string[] {
  const own = item.mailbox.toLowerCase();
  const named = [...new Set((`${item.subject}\n${item.snippet}`.match(EMAIL) ?? []).map((one) => one.toLowerCase()))].filter(
    (one) => one !== own && !fromMailSystem(one) && emailed.has(one),
  );
  if (named.length) return named;
  const subject = bare(item.subject);
  if (!subject) return [];
  return [...emailed.entries()]
    .filter(([, sent]) => sent.some((one) => one.from === own && bare(one.subject) === subject && Date.now() - one.sentAt.getTime() < 7 * DAY))
    .map(([email]) => email);
}

// ------------------------------------------------------------------ the person behind an address

type JobOf = { id: string; userId: string; jobId: string; job: ProposalLink['job'] };

async function jobsOf(ids: string[]): Promise<JobOf[]> {
  if (!ids.length) return [];
  return (await prisma.upworkJobUser.findMany({ where: { id: { in: ids } }, include: { job: true } })) as unknown as JobOf[];
}

/** The person's name on the job, and all their emails there (not the company's). */
function personOn(job: JobOf, email: string): { name: string | null; emails: string[] } {
  const { list } = jobRecipients(job.job);
  const hit = list.find((one) => one.email === email);
  if (!hit?.name || hit.company) return { name: hit?.name ?? null, emails: [email] };
  return { name: hit.name, emails: list.filter((one) => !one.company && one.name === hit.name).map((one) => one.email) };
}

/** Every email of the person behind `email`: on the jobs it was sent for, and on the user's Person cards. */
export async function personEmails(userId: string, email: string, jobs: JobOf[]): Promise<{ name: string | null; emails: string[] }> {
  const all = new Set([email]);
  let name: string | null = null;
  for (const job of jobs) {
    const person = personOn(job, email);
    name ??= person.name;
    person.emails.forEach((one) => all.add(one));
  }
  const cards = await prisma.upworkPersonCard.findMany({ where: { userId }, select: { name: true, contact: true }, take: 3000 });
  for (const card of cards) {
    const contact = savedContact(card.contact);
    const emails = [contact?.email, ...(contact?.emails ?? [])].map((one) => one?.trim().toLowerCase() ?? '').filter(Boolean);
    if (!emails.includes(email)) continue;
    name ??= card.name || null;
    emails.forEach((one) => all.add(one));
  }
  return { name, emails: [...all] };
}

// ------------------------------------------------------------------ the marks

const viewOf = (row: Awaited<ReturnType<typeof prisma.upworkMailMark.findMany>>[number]): MailMarkView => ({
  id: row.id,
  email: row.email,
  kind: (MARK_KINDS as readonly string[]).includes(row.kind) ? (row.kind as MarkKind) : 'replied',
  name: row.name,
  mailbox: row.mailbox,
  jobUserId: row.jobUserId,
  subject: row.subject,
  snippet: row.snippet,
  via: row.via,
  at: row.at.toISOString(),
});

/** The user's marks, newest first (the page shows the newest one per address). */
export async function listMarks(userId: string): Promise<MailMarkView[]> {
  const rows = await prisma.upworkMailMark.findMany({ where: { userId }, orderBy: { at: 'desc' }, take: 5000 });
  return rows.map(viewOf);
}

/** A wrong mark removed by the user (an unsubscribe's "No more emails" is undone on My profile → Mail). */
export async function removeMark(userId: string, id: string): Promise<void> {
  await prisma.upworkMailMark.deleteMany({ where: { id, userId } });
}

/** The addresses never to email because they bounced. */
export async function bouncedEmails(userId: string): Promise<string[]> {
  const rows = await prisma.upworkMailMark.findMany({ where: { userId, kind: 'bounced' }, select: { email: true }, distinct: ['email'], take: 5000 });
  return rows.map((row) => row.email);
}

async function addMark(userId: string, item: InboxItem, via: string, mark: { email: string; kind: MarkKind; name: string | null; jobUserId: string | null }): Promise<boolean> {
  const key = item.key.slice(0, 500);
  const done = await prisma.upworkMailMark.findUnique({ where: { userId_key_email: { userId, key, email: mark.email } }, select: { id: true } });
  if (done) return false;
  await prisma.upworkMailMark.create({
    data: {
      userId,
      key,
      via,
      email: mark.email,
      kind: mark.kind,
      name: mark.name?.slice(0, 200) ?? null,
      jobUserId: mark.jobUserId,
      mailbox: item.mailbox.toLowerCase(),
      subject: item.subject.slice(0, 300),
      snippet: newPart(item.snippet).slice(0, 500),
      at: item.at ?? new Date(),
    },
  });
  return true;
}

async function bell(userId: string, title: string, message: string, link: string): Promise<void> {
  await prisma.notification.create({ data: { recipientId: userId, title: title.slice(0, 200), message: message.slice(0, 1000), link } }).catch(() => undefined);
}

/** The job's auto follow-up stops, with why (only one still waiting). */
export async function stopAutoFollow(jobUserId: string, why: string): Promise<void> {
  await prisma.upworkJobUser.updateMany({ where: { id: jobUserId, autoFollowState: 'waiting' }, data: { autoFollowState: 'stopped', autoFollowNote: why.slice(0, 300) } });
}

/** The job a reply answers: the one whose subject it carries, else the newest sent to that address. */
function jobAnswered(item: InboxItem, sent: Sent[]): string | null {
  const subject = bare(item.subject);
  const withJob = sent.filter((one) => one.jobUserId);
  return (withJob.find((one) => subject && bare(one.subject) === subject) ?? withJob[0])?.jobUserId ?? null;
}

export interface InboxOutcome {
  bounced: string[];
  unsubscribed: string[];
  replied: string[];
}

/** Reads the emails of one inbox for this user (each once). Never throws for one bad email. */
export async function noteInbox(userId: string, items: InboxItem[], via: 'betam' | 'imap'): Promise<InboxOutcome> {
  const out: InboxOutcome = { bounced: [], unsubscribed: [], replied: [] };
  if (!items.length) return out;
  const emailed = await emailedBy(userId);
  for (const raw of items.slice(0, 200)) {
    const item: InboxItem = {
      ...raw,
      mailbox: raw.mailbox.trim().toLowerCase(),
      fromEmail: raw.fromEmail.trim().toLowerCase(),
      subject: String(raw.subject ?? '').slice(0, 500),
      snippet: String(raw.snippet ?? '').slice(0, 20_000),
      key: String(raw.key ?? '').trim() || `${raw.fromEmail}|${raw.subject}|${raw.at?.toISOString() ?? ''}`,
    };
    try {
      if (isBounce(item)) {
        for (const email of bouncedAddresses(item, emailed)) {
          const sent = emailed.get(email) ?? [];
          const jobs = await jobsOf([...new Set(sent.map((one) => one.jobUserId).filter((id): id is string => Boolean(id)))]);
          const person = jobs.length ? personOn(jobs[0]!, email) : { name: null, emails: [email] };
          if (!(await addMark(userId, item, via, { email, kind: 'bounced', name: person.name, jobUserId: jobs[0]?.id ?? null }))) continue;
          out.bounced.push(email);
          const others = person.emails.filter((one) => one !== email);
          await bell(
            userId,
            `Address not found: ${email}`,
            `${item.mailbox} got “address not found” for ${email}${person.name ? ` (${person.name})` : ''}. romva won't email it again.` +
              (others.length ? ` The follow-up goes to ${others.join(', ')} instead.` : ''),
            jobs[0] ? `/upwork/jobs/${jobs[0].id}/proposal` : '/upwork/people',
          );
        }
        continue;
      }
      const sent = emailed.get(item.fromEmail);
      if (!sent?.length || isAutoReply(item)) continue;
      const jobIds = [...new Set(sent.map((one) => one.jobUserId).filter((id): id is string => Boolean(id)))];
      const jobs = await jobsOf(jobIds);
      if (isUnsubscribe(item)) {
        const person = await personEmails(userId, item.fromEmail, jobs);
        if (!(await addMark(userId, item, via, { email: item.fromEmail, kind: 'unsubscribed', name: person.name, jobUserId: jobAnswered(item, sent) }))) continue;
        // The whole person (user, 2026-12-21): every email of theirs, and a mark on each so the cards show it.
        const blocked = (await mailSettings(userId)).noMoreEmails;
        for (const email of person.emails) {
          if (!blocked.includes(email)) await markNoMoreEmails(userId, email, true);
          if (email !== item.fromEmail) await addMark(userId, item, via, { email, kind: 'unsubscribed', name: person.name, jobUserId: null });
        }
        out.unsubscribed.push(...person.emails);
        await bell(
          userId,
          `Unsubscribed: ${person.name ?? item.fromEmail}`,
          `${item.fromEmail} wrote “${newPart(item.snippet).slice(0, 160)}”. romva won't email ${person.emails.join(', ')} again (No more emails on My profile → Mail).`,
          jobs[0] ? `/upwork/jobs/${jobs[0].id}/proposal` : '/upwork/profile/mail',
        );
        continue;
      }
      // A real reply: the job turns Reply, its auto follow-up stops.
      const jobUserId = jobAnswered(item, sent);
      const job = jobs.find((one) => one.id === jobUserId) ?? null;
      const name = job ? personOn(job, item.fromEmail).name : null;
      if (!(await addMark(userId, item, via, { email: item.fromEmail, kind: 'replied', name: name ?? item.fromName, jobUserId }))) continue;
      out.replied.push(item.fromEmail);
      if (job) {
        await stopAutoFollow(job.id, `${name ?? item.fromEmail} replied.`);
        await setSharedStatus(job.jobId, 'REPLY');
      }
      await bell(
        userId,
        `Reply from ${name ?? item.fromName ?? item.fromEmail}`,
        `${item.subject ? `“${item.subject}”: ` : ''}${newPart(item.snippet).slice(0, 300)}`,
        job ? `/upwork/jobs/${job.id}/proposal` : '/upwork/jobs',
      );
    } catch (error) {
      logger.warn({ err: error, userId, via }, 'An inbox email could not be read');
    }
  }
  return out;
}
