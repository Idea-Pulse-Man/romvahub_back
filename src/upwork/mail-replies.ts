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
 *   - **replied** (a real answer, not an out-of-office): the job turns Reply, its auto follow-up stops, and the AI
 *     writes an answer on the job's Reply tab (`reply-chat.ts`, 2026-12-28).
 *
 * The client may answer from another address than the one romva wrote to, or a colleague may (user, 2026-12-29): such an
 * email is known by the one it answers (In-Reply-To / References = the Message-ID romva sent). IMAP only: Gmail's feed
 * has no such headers.
 *
 * Each mark shows next to the email on the job page and the Person cards page. Only an answer rings the bell (user,
 * 2026-12-28: "I need real reply from client or admin send news, only this"), an automatic one as "Auto-reply from …":
 * the client has not answered, so it leaves the job and its follow-up alone.
 */
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { isRestricted } from './activity.js';
import { savedContact } from './contact.service.js';
import { setStatus } from './live.js';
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
  /** The Message-IDs it answers (IMAP). */
  refs?: string[];
  /** Its headers say a machine wrote it (IMAP: Auto-Submitted and the like). */
  auto?: boolean;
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
  /** Another romva user's email to it came back: refused for everyone (mail-ban.ts), and only they take it off. */
  byOther?: true;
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
/**
 * A delay, a full mailbox, or a refusal of the sender (5.7.x: spam, policy, not allowed): the address exists, it is no
 * bounce.
 */
const NOT_GONE = /(?<![\d.])5\.7\.\d{1,3}(?!\.?\d)|\(delay\)|delayed|will (retry|keep trying)|temporar(y|ily)|mailbox (is )?full|over quota|quota exceeded/i;

/** Gmail's "Message blocked" in its feed, cut before the server's reason (with the reason, that decides). */
const BLOCKED = /your message to \S+@\S+ has been blocked/i;
const REASON = /response from the (remote|other) server|\b[45]\d\d[ -]\d?/i;

/** A bounce saying the address can't get mail. */
export function isBounce(item: Pick<InboxItem, 'fromEmail' | 'fromName' | 'subject' | 'snippet'>): boolean {
  const looks = fromMailSystem(item.fromEmail, item.fromName) || BOUNCE_SUBJECT.test(item.subject);
  const text = `${item.subject}\n${item.snippet}`;
  return looks && (BOUNCE_TEXT.test(text) || (BLOCKED.test(text) && !REASON.test(text))) && !NOT_GONE.test(text);
}

const NOT_DELIVERED = /(was not|wasn['’]?t|not|couldn['’]?t be|could not be|cannot be|can['’]?t be) delivered|message blocked|problem delivering|unable to deliver/i;
/** Still on its way: the mail system tries again by itself. */
const TRYING = /\(delay\)|action:\s*delayed|delivery incomplete|(has been|is) delayed|delivery delayed|will (retry|keep trying)|not yet been delivered/i;

/**
 * A mail system's "your email did not arrive", whatever the reason (blocked as spam, a full mailbox, no such address):
 * these go to Trash (user, 2026-12-28). Only `isBounce` bans the address. A delay is not one.
 */
export function isUndelivered(item: Pick<InboxItem, 'fromEmail' | 'fromName' | 'subject' | 'snippet'>): boolean {
  const text = `${item.subject}\n${item.snippet}`;
  return fromMailSystem(item.fromEmail, item.fromName) && !TRYING.test(text) && [BOUNCE_SUBJECT, BOUNCE_TEXT, BLOCKED, NOT_DELIVERED].some((one) => one.test(text));
}

/**
 * Any notice of a mail system that an email did not arrive or is late, to whomever it went (user, 2026-12-28: all of
 * them go to Trash). Other emails of a postmaster (DMARC reports, receipts) are none.
 */
export function isDeliveryNotice(item: Pick<InboxItem, 'fromEmail' | 'fromName' | 'subject' | 'snippet'>): boolean {
  const text = `${item.subject}\n${item.snippet}`;
  return fromMailSystem(item.fromEmail, item.fromName) && (BOUNCE_SUBJECT.test(item.subject) || [BLOCKED, NOT_DELIVERED, TRYING, /^action:\s*(failed|delayed)/im].some((one) => one.test(text)));
}

const AUTO_REPLY =
  /automatic reply|auto(matic)?[- ]?(reply|response)|autoreply|out of (the )?office|\booo\b|away from (the )?office|on (vacation|holiday|leave)|abwesenheit|réponse automatique|respuesta automática|risposta automatica/i;

/** An out-of-office or other automatic answer (not the client answering). */
export function isAutoReply(item: Pick<InboxItem, 'subject' | 'snippet' | 'auto'>): boolean {
  if (item.auto) return true;
  // "This is an automated response": a ticket system, not the client.
  const machine = /\bthis is an auto(mated|matic) (e-?mail|message|reply|response)|\bdo not reply to this (e-?mail|message)/i;
  return AUTO_REPLY.test(item.subject) || machine.test(newPart(item.snippet)) || /^\s*(i am|i'm|i will be) (currently )?(out of|away|on (vacation|holiday|leave))/i.test(item.snippet);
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
  messageId: string | null;
}

/** Every address romva emailed for this user lately, with what went to it (newest first). */
export async function emailedBy(userId: string, now = new Date()): Promise<Map<string, Sent[]>> {
  const rows = await prisma.upworkMailSent.findMany({
    where: { sentAt: { gt: new Date(now.getTime() - SENT_DAYS * DAY) }, OR: [{ mailbox: { userId } }, { jobUser: { userId } }] },
    orderBy: { sentAt: 'desc' },
    select: { jobUserId: true, fromAddress: true, toAddress: true, subject: true, sentAt: true, messageId: true },
    take: 5000,
  });
  const map = new Map<string, Sent[]>();
  for (const row of rows) {
    for (const one of row.toAddress.split(/[,;]/)) {
      const email = one.trim().toLowerCase();
      if (!email) continue;
      const list = map.get(email) ?? [];
      list.push({ jobUserId: row.jobUserId, from: row.fromAddress.toLowerCase(), subject: row.subject, sentAt: row.sentAt, messageId: row.messageId?.trim() || null });
      map.set(email, list);
    }
  }
  return map;
}

/** The Message-IDs of what romva sent. */
export function sentIds(emailed: Map<string, Sent[]>): Set<string> {
  return new Set([...emailed.values()].flat().flatMap((one) => (one.messageId ? [one.messageId] : [])));
}

/** An email from an address romva never wrote to: the emails of romva it answers, and who got them. */
function answeredBy(item: InboxItem, emailed: Map<string, Sent[]>): { to: string[]; sent: Sent[] } {
  const refs = new Set(item.refs ?? []);
  const to: string[] = [];
  const sent: Sent[] = [];
  if (!refs.size || fromMailSystem(item.fromEmail, item.fromName) || BOUNCE_SUBJECT.test(item.subject)) return { to, sent };
  for (const [email, list] of emailed) {
    const hits = list.filter((one) => one.messageId && refs.has(one.messageId));
    if (!hits.length) continue;
    to.push(email);
    sent.push(...hits);
  }
  return { to, sent: sent.sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime()) };
}

const NO_REPLY = /^(no|do-?not|donot)[-._]?reply/i;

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

/**
 * The marks as the cards show them: the user's own, and "doesn't exist" for an address on their jobs or cards that
 * came back for another romva user (2026-12-28: it is refused for them too). Only the address and the day of those.
 */
export async function cardMarks(userId: string): Promise<MailMarkView[]> {
  const [own, restricted] = await Promise.all([listMarks(userId), isRestricted(userId)]);
  // A restricted user is not told of emails others found on their jobs: only their own cards count.
  const others = await prisma.$queryRaw<{ email: string; at: Date }[]>`
    WITH contacts AS (
      SELECT c.contact AS info FROM upwork_person_cards c WHERE c."userId" = ${userId}::uuid
      UNION ALL
      SELECT p.person #> '{contact,info}' FROM upwork_saved_people p WHERE p."userId" = ${userId}::uuid AND NOT ${restricted}::boolean
      UNION ALL
      SELECT j.contact FROM upwork_jobs j JOIN upwork_job_users u ON u."jobId" = j.id WHERE u."userId" = ${userId}::uuid AND NOT ${restricted}::boolean
    ), emails AS (
      SELECT lower(info ->> 'email') AS email FROM contacts
      UNION SELECT lower(info ->> 'companyEmail') FROM contacts
      UNION SELECT lower(e.value) FROM contacts, jsonb_array_elements_text(CASE WHEN jsonb_typeof(info -> 'emails') = 'array' THEN info -> 'emails' ELSE '[]'::jsonb END) AS e(value)
    )
    SELECT m.email, max(m.at) AS at FROM upwork_mail_marks m JOIN emails ON emails.email = m.email
    WHERE m.kind = 'bounced' AND m."userId" <> ${userId}::uuid AND NOT (m.via = 'betam' AND m.snippet ILIKE '%has been blocked%')
    GROUP BY m.email LIMIT 5000`;
  const mine = new Set(own.filter((mark) => mark.kind === 'bounced').map((mark) => mark.email));
  return [
    ...own,
    ...others
      .filter((one) => !mine.has(one.email))
      .map((one): MailMarkView => ({ id: `other:${one.email}`, email: one.email, kind: 'bounced', name: null, mailbox: '', jobUserId: null, subject: '', snippet: '', via: '', at: one.at.toISOString(), byOther: true })),
  ];
}

/** A wrong mark removed by the user (an unsubscribe's "No more emails" is undone on My profile → Mail). */
export async function removeMark(userId: string, id: string): Promise<void> {
  await prisma.upworkMailMark.deleteMany({ where: { id, userId } });
}

async function addMark(userId: string, item: InboxItem, via: string, mark: { email: string; kind: MarkKind; name: string | null; jobUserId: string | null }): Promise<boolean> {
  const key = item.key.slice(0, 500);
  // The same email read twice, or the link pressed twice at once: one mark.
  const { count } = await prisma.upworkMailMark.createMany({
    skipDuplicates: true,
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
  return count > 0;
}

async function bell(userId: string, title: string, message: string, link: string): Promise<void> {
  await prisma.notification.create({ data: { recipientId: userId, title: title.slice(0, 200), message: message.slice(0, 1000), link } }).catch(() => undefined);
}

/**
 * Someone unsubscribed: the whole person (user, 2026-12-21), every email of theirs on "No more emails" and marked, so
 * the cards show it and no romva user emails them again (mail-ban.ts). Null: this email was read before.
 */
async function unsubscribePerson(userId: string, item: InboxItem, via: string, email: string, sent: Sent[]): Promise<{ name: string | null; emails: string[] } | null> {
  const jobs = await jobsOf([...new Set(sent.map((one) => one.jobUserId).filter((id): id is string => Boolean(id)))]);
  const person = await personEmails(userId, email, jobs);
  if (!(await addMark(userId, item, via, { email, kind: 'unsubscribed', name: person.name, jobUserId: jobAnswered(item, sent) }))) return null;
  const blocked = (await mailSettings(userId)).noMoreEmails;
  for (const one of person.emails) {
    if (one !== email) await addMark(userId, item, via, { email: one, kind: 'unsubscribed', name: person.name, jobUserId: null });
    if (!blocked.includes(one)) await markNoMoreEmails(userId, one, true);
  }
  return person;
}

/**
 * The one-click unsubscribe link (mail-inbox.ts) was pressed in an email to `to`: who of them pressed it is not
 * known, so all of them (user, 2026-12-23: a ban, not only a bell). The user's own mailboxes are left out (a test).
 */
export async function unsubscribeByLink(userId: string, mailbox: string, to: string): Promise<string[]> {
  const emails = [...new Set(to.split(/[,;]/).map((one) => one.trim().toLowerCase()).filter((one) => one.includes('@')))];
  const own = await prisma.upworkMailbox.findMany({ where: { userId }, select: { address: true } });
  const emailed = await emailedBy(userId);
  const gone: string[] = [];
  for (const email of emails.filter((one) => !own.some((box) => box.address.toLowerCase() === one))) {
    const item: InboxItem = { mailbox, key: `link:${email}`, fromName: null, fromEmail: email, subject: '', snippet: 'Pressed Unsubscribe in the email.', at: null };
    const person = await unsubscribePerson(userId, item, 'link', email, emailed.get(email) ?? []);
    if (!person) continue;
    gone.push(...person.emails);
  }
  return [...new Set(gone)];
}

/** The job's auto follow-up stops, with why (only one still waiting). */
export async function stopAutoFollow(jobUserId: string, why: string): Promise<void> {
  await prisma.upworkJobUser.updateMany({ where: { id: jobUserId, autoFollowState: 'waiting' }, data: { autoFollowState: 'stopped', autoFollowNote: why.slice(0, 300) } });
}

/** The job a reply answers: the one whose email it answers, else the one whose subject it carries, else the newest sent to that address. */
function jobAnswered(item: InboxItem, sent: Sent[]): string | null {
  const subject = bare(item.subject);
  const withJob = sent.filter((one) => one.jobUserId);
  const answered = withJob.find((one) => one.messageId && item.refs?.includes(one.messageId));
  return (answered ?? withJob.find((one) => subject && bare(one.subject) === subject) ?? withJob[0])?.jobUserId ?? null;
}

/** Out of office and the like: the bell only. One per person in 3 days (it answers every email, and may be read twice). */
async function autoReplyBell(userId: string, item: InboxItem, sent: Sent[]): Promise<void> {
  const jobUserId = jobAnswered(item, sent);
  const [job] = jobUserId ? await jobsOf([jobUserId]) : [];
  const title = `Auto-reply from ${(job && personOn(job, item.fromEmail).name) || item.fromName || item.fromEmail}`.slice(0, 200);
  if (await prisma.notification.findFirst({ where: { recipientId: userId, title, createdAt: { gt: new Date(Date.now() - 3 * DAY) } }, select: { id: true } })) return;
  await bell(userId, title, `${item.subject ? `“${item.subject}”: ` : ''}${newPart(item.snippet).slice(0, 300)}`, job ? `/upwork/jobs/${job.id}/proposal` : '/upwork/jobs');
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
  const own = new Set((await prisma.upworkMailbox.findMany({ where: { userId }, select: { address: true } })).map((box) => box.address.toLowerCase()));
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
        }
        continue;
      }
      // From another address than the one emailed: the email it answers says whose it is. `to`: whom romva wrote to.
      const known = emailed.get(item.fromEmail);
      const { to, sent } = known?.length ? { to: [item.fromEmail], sent: known } : own.has(item.fromEmail) ? { to: [], sent: [] } : answeredBy(item, emailed);
      if (!sent.length) continue;
      if (isAutoReply(item) || (!known?.length && NO_REPLY.test(item.fromEmail))) {
        await autoReplyBell(userId, item, sent);
        continue;
      }
      const jobIds = [...new Set(sent.map((one) => one.jobUserId).filter((id): id is string => Boolean(id)))];
      const jobs = await jobsOf(jobIds);
      if (isUnsubscribe(item)) {
        // Who of several asked is not known from another address: all of them, as with the one-click link.
        const gone = new Set<string>();
        for (const email of new Set([...to, item.fromEmail])) {
          const person = await unsubscribePerson(userId, item, via, email, sent);
          person?.emails.forEach((one) => gone.add(one));
        }
        out.unsubscribed.push(...gone);
        continue;
      }
      // A real reply: the job turns Reply, its auto follow-up stops.
      const jobUserId = jobAnswered(item, sent);
      const job = jobs.find((one) => one.id === jobUserId) ?? null;
      const name = known?.length ? (job ? personOn(job, item.fromEmail).name : null) : item.fromName || (job && to.length === 1 ? personOn(job, to[0]!).name : null);
      if (!(await addMark(userId, item, via, { email: item.fromEmail, kind: 'replied', name: name ?? item.fromName, jobUserId }))) continue;
      out.replied.push(item.fromEmail);
      // The address romva wrote to shows the answer too (its card, Tracking).
      if (to.length === 1 && to[0] !== item.fromEmail) await addMark(userId, item, via, { email: to[0]!, kind: 'replied', name, jobUserId: null });
      if (job) {
        await stopAutoFollow(job.id, `${name ?? item.fromEmail} replied.`);
        await (await import('./reply-chat.js')).noteClientReply(userId, job.id, item, name);
        await setStatus(job.id, 'REPLY', ['WARM']); // a Warm job stays Warm
      }
      await bell(
        userId,
        `Reply from ${name ?? item.fromName ?? item.fromEmail}`,
        `${item.subject ? `“${item.subject}”: ` : ''}${newPart(item.snippet).slice(0, 300)}`,
        job ? `/upwork/jobs/${job.id}/reply` : '/upwork/jobs',
      );
    } catch (error) {
      logger.warn({ err: error, userId, via }, 'An inbox email could not be read');
    }
  }
  return out;
}
