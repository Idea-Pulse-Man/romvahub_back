/**
 * Upwork → Mail → Tracking (PLAN.md §17, 2026-12-24): every email romva sent for the user, from every mailbox (also the
 * ones it can't read), with what came of it; and everyone they were sent to, one line each.
 *
 * Nothing new is kept: it is put together from the sent list, the waiting ones (the gap queue, betaM's tasks) and the
 * marks read from the Inboxes (PLAN.md §9: replied, unsubscribed, address not found). "No answer" means that romva saw
 * none: a mailbox nobody reads (no password, no betaM) has no marks.
 */
import { NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { isBidCv, mailCvOf } from './bid-cv.js';
import { bannedAmong } from './mail-ban.js';
import { linksOf, type MailLinks } from './mail-folders.js';
import { listMarks, type MailMarkView } from './mail-replies.js';
import { jobRecipients } from './proposal-mail.js';
import type { ProposalLink } from './proposal.service.js';

export const TRACK_STATUSES = ['waiting', 'sent', 'replied', 'bounced', 'unsubscribed', 'failed'] as const;
export type TrackStatus = (typeof TRACK_STATUSES)[number];
export const TRACK_KINDS = ['proposal', 'followup', 'email', 'reply', 'forward'] as const;
export type TrackKind = (typeof TRACK_KINDS)[number];

const DAY = 86_400_000;
const PAGE = 50;
/** The newest emails looked at. */
const MAX = 5000;
/** A mail server's clock may be a little behind. */
const SLACK = 10 * 60_000;

export interface TrackPerson {
  email: string;
  name: string | null;
  status: TrackStatus;
}

export interface TrackMail {
  id: string;
  kind: TrackKind;
  status: TrackStatus;
  /** When it went out (waiting: when it will; failed: when it was tried). */
  at: string;
  from: string;
  to: TrackPerson[];
  subject: string;
  job: { id: string; title: string } | null;
  company: string | null;
  bidder: string | null;
  /** The job's auto follow-up, when one is planned. */
  followUpAt: string | null;
  /** Why it failed. */
  message: string | null;
  /** A proposal that went as the short email with the resume and cover letter (PLAN.md §18). */
  short: boolean;
}

export interface TrackContact {
  email: string;
  name: string | null;
  company: string | null;
  status: TrackStatus;
  /** Emails that went out to them. */
  sent: number;
  jobs: Array<{ id: string; title: string }>;
  from: string[];
  firstAt: string;
  lastAt: string;
  lastSubject: string;
  lastKind: TrackKind;
  followUpAt: string | null;
}

export interface TrackAsk {
  q: string;
  status: TrackStatus | 'all';
  /** `full` and `short`: proposals only, by what was sent (PLAN.md §18). */
  kind: TrackKind | 'all' | 'full' | 'short';
  /** The mailbox's address ('' = every one). */
  from: string;
  /** The last … days (0: all). */
  days: number;
  page: number;
}

const emailsIn = (to: string) => [...new Set(to.split(/[,;]/).map((one) => one.trim().toLowerCase()).filter(Boolean))];

type Marks = Map<string, MailMarkView[]>;

/** What came back from one address after an email to it. */
function statusOf(marks: Marks, email: string, sentAt: number, jobUserId: string | null): TrackStatus {
  const after = (marks.get(email) ?? []).filter((mark) => new Date(mark.at).getTime() >= sentAt - SLACK);
  if (after.some((mark) => mark.kind === 'unsubscribed')) return 'unsubscribed';
  if (after.some((mark) => mark.kind === 'replied' && (!mark.jobUserId || !jobUserId || mark.jobUserId === jobUserId))) return 'replied';
  // "Address not found" comes within a few days of the email it is about.
  if (after.some((mark) => mark.kind === 'bounced' && new Date(mark.at).getTime() - sentAt < 4 * DAY)) return 'bounced';
  return 'sent';
}

/** Of an email to several people: a reply first, then who asked for no more; not found only when nobody got it. */
function together(people: TrackPerson[]): TrackStatus {
  for (const status of ['replied', 'unsubscribed'] as const) if (people.some((one) => one.status === status)) return status;
  return people.length > 0 && people.every((one) => one.status === 'bounced') ? 'bounced' : 'sent';
}

const jobPart = { select: { id: true, autoFollowAt: true, autoFollowState: true, job: { select: { title: true, clientCompany: true } } } } as const;
type JobPart = { id: string; autoFollowAt: Date | null; autoFollowState: string | null; job: { title: string; clientCompany: string | null } } | null;

const jobOf = (link: JobPart) => ({
  job: link && { id: link.id, title: link.job.title },
  company: link?.job.clientCompany ?? null,
  followUpAt: link?.autoFollowState === 'waiting' ? (link.autoFollowAt?.toISOString() ?? null) : null,
});

/** Every email of the user, newest first, the waiting and failed ones too. */
async function everyMail(userId: string): Promise<{ mails: TrackMail[]; marks: Marks }> {
  const drafts = (await prisma.upworkMailDraft.findMany({ where: { userId }, select: { id: true } })).map((one) => one.id);
  const [sent, queue, tasks, boxes, markList] = await Promise.all([
    prisma.upworkMailSent.findMany({
      where: { OR: [{ mailbox: { userId } }, { jobUser: { userId } }, { draftId: { in: drafts } }] },
      orderBy: { sentAt: 'desc' },
      take: MAX,
      select: { id: true, kind: true, draftId: true, jobUserId: true, fromAddress: true, toAddress: true, subject: true, bidderName: true, mailKind: true, sentAt: true, jobUser: jobPart },
    }),
    prisma.upworkMailQueue.findMany({
      where: { userId, status: { in: ['waiting', 'sending', 'failed'] } },
      orderBy: { createdAt: 'desc' },
      take: MAX,
      select: { id: true, kind: true, mailboxId: true, toEmail: true, toName: true, fromName: true, subject: true, status: true, message: true, sendAfter: true, cv: true, jobUser: jobPart },
    }),
    // A mailbox's Test is no email to anyone.
    prisma.upworkMailTask.findMany({
      where: { userId, jobUserId: { not: null }, status: { in: ['waiting', 'sending', 'failed'] } },
      orderBy: { createdAt: 'desc' },
      take: MAX,
      select: { id: true, kind: true, fromAddress: true, toAddress: true, subject: true, status: true, message: true, createdAt: true, finishedAt: true, jobUser: jobPart },
    }),
    prisma.upworkMailbox.findMany({ where: { userId }, select: { id: true, address: true } }),
    listMarks(userId),
  ]);
  const marks: Marks = new Map();
  for (const mark of markList) marks.set(mark.email, [...(marks.get(mark.email) ?? []), mark]);

  const kindOf = (kind: string, draft: boolean): TrackKind =>
    kind === 'followup' || kind === 'reply' || kind === 'forward' ? kind : kind === 'compose' || draft ? 'email' : 'proposal';
  const notSent = (status: string): TrackStatus => (status === 'failed' ? 'failed' : 'waiting');
  const mails: TrackMail[] = [
    ...sent.map((row): TrackMail => {
      const to = emailsIn(row.toAddress).map((email) => ({ email, name: null, status: statusOf(marks, email, row.sentAt.getTime(), row.jobUserId) }));
      return {
        id: row.id,
        kind: kindOf(row.kind, Boolean(row.draftId)),
        status: together(to),
        at: row.sentAt.toISOString(),
        from: row.fromAddress.toLowerCase(),
        to,
        subject: row.subject,
        ...jobOf(row.jobUser),
        bidder: row.bidderName,
        message: null,
        short: row.mailKind === 'short',
      };
    }),
    ...queue.map((row): TrackMail => {
      const status = notSent(row.status);
      return {
        id: row.id,
        kind: kindOf(row.kind, false),
        status,
        at: row.sendAfter.toISOString(),
        from: boxes.find((box) => box.id === row.mailboxId)?.address.toLowerCase() ?? '',
        to: emailsIn(row.toEmail).map((email) => ({ email, name: row.toName, status })),
        subject: row.subject,
        ...jobOf(row.jobUser),
        bidder: row.fromName,
        message: row.message,
        short: isBidCv(mailCvOf(row.cv)),
      };
    }),
    ...tasks.map((row): TrackMail => {
      const status = notSent(row.status);
      return {
        id: row.id,
        kind: kindOf(row.kind, false),
        status,
        at: (row.finishedAt ?? row.createdAt).toISOString(),
        from: row.fromAddress.toLowerCase(),
        to: emailsIn(row.toAddress).map((email) => ({ email, name: null, status })),
        subject: row.subject,
        ...jobOf(row.jobUser),
        bidder: null,
        message: row.message,
        short: false,
      };
    }),
  ];
  return { mails: mails.sort((a, b) => b.at.localeCompare(a.at)), marks };
}

/** The people's names: as the marks have them, else from the jobs' people. */
async function addNames(mails: TrackMail[], marks: Marks): Promise<void> {
  const ids = [...new Set(mails.flatMap((mail) => (mail.job && mail.to.some((one) => !one.name) ? [mail.job.id] : [])))];
  const links = await prisma.upworkJobUser.findMany({ where: { id: { in: ids } }, select: { job: { select: { people: true, contact: true } } } });
  const names = new Map<string, string>();
  for (const link of links) for (const one of jobRecipients(link.job as unknown as ProposalLink['job']).list) if (one.name && !names.has(one.email)) names.set(one.email, one.name);
  for (const mail of mails) for (const one of mail.to) one.name ??= marks.get(one.email)?.find((mark) => mark.name)?.name ?? names.get(one.email) ?? null;
}

const has = (mail: TrackMail, q: string) =>
  [mail.subject, mail.from, mail.job?.title, mail.company, mail.bidder, ...mail.to.flatMap((one) => [one.email, one.name])].some((value) => value?.toLowerCase().includes(q));

const isKind = (mail: TrackMail, kind: TrackAsk['kind']) => (kind === 'full' || kind === 'short' ? mail.kind === 'proposal' && mail.short === (kind === 'short') : kind === 'all' || mail.kind === kind);

/** The full proposals against the short emails (resume and cover letter): how many went, and how many were answered. */
function waysOf(mails: TrackMail[]) {
  const of = (kind: 'full' | 'short') => {
    const went = mails.filter((mail) => isKind(mail, kind) && mail.status !== 'waiting' && mail.status !== 'failed');
    return { sent: went.length, replied: went.filter((mail) => mail.status === 'replied').length };
  };
  return { full: of('full'), short: of('short') };
}

/** The emails the filters ask for (every status), and the mailboxes there are to pick from. */
async function asked(userId: string, ask: Omit<TrackAsk, 'status' | 'page'>) {
  const { mails, marks } = await everyMail(userId);
  const froms = [...new Set(mails.map((mail) => mail.from).filter(Boolean))].sort();
  const since = ask.days ? Date.now() - ask.days * DAY : 0;
  const inTime = mails.filter((mail) => (!ask.from || mail.from === ask.from.toLowerCase()) && new Date(mail.at).getTime() >= since);
  let list = inTime.filter((mail) => isKind(mail, ask.kind));
  const q = ask.q.trim().toLowerCase();
  if (q) {
    // The names are looked up for every email only when they are searched.
    await addNames(list, marks);
    list = list.filter((mail) => has(mail, q));
  }
  return { list, marks, froms, ways: waysOf(inTime) };
}

function pageOf<T extends { status: TrackStatus }>(all: T[], ask: TrackAsk) {
  const counts = Object.fromEntries([['all', all.length], ...TRACK_STATUSES.map((status) => [status, all.filter((one) => one.status === status).length])]) as Record<TrackStatus | 'all', number>;
  const some = ask.status === 'all' ? all : all.filter((one) => one.status === ask.status);
  const pages = Math.max(1, Math.ceil(some.length / PAGE));
  const page = Math.min(ask.page, pages);
  return { rows: some.slice((page - 1) * PAGE, page * PAGE), total: some.length, page, pages, counts };
}

/** Sent emails. */
export async function trackMails(userId: string, ask: TrackAsk) {
  const { list, marks, froms, ways } = await asked(userId, ask);
  const { rows, ...rest } = pageOf(list, ask);
  await addNames(rows, marks);
  return { mails: rows, ...rest, froms, ways };
}

/** One person, from their emails (newest first). */
function contactOf(email: string, mails: TrackMail[], marks: Marks): TrackContact {
  const out = mails.filter((mail) => mail.status !== 'waiting' && mail.status !== 'failed');
  const kinds = new Set((marks.get(email) ?? []).map((mark) => mark.kind));
  const status: TrackStatus = kinds.has('unsubscribed')
    ? 'unsubscribed'
    : kinds.has('replied')
      ? 'replied'
      : kinds.has('bounced')
        ? 'bounced'
        : out.length
          ? 'sent'
          : mails.some((mail) => mail.status === 'waiting')
            ? 'waiting'
            : 'failed';
  const jobs = new Map(mails.flatMap((mail) => (mail.job ? [[mail.job.id, mail.job] as const] : [])));
  const last = out[0] ?? mails[0]!;
  return {
    email,
    name: mails.flatMap((mail) => mail.to).find((one) => one.email === email && one.name)?.name ?? null,
    company: mails.find((mail) => mail.company)?.company ?? null,
    status,
    sent: out.length,
    jobs: [...jobs.values()],
    from: [...new Set(mails.map((mail) => mail.from).filter(Boolean))],
    firstAt: (out.at(-1) ?? mails.at(-1)!).at,
    lastAt: last.at,
    lastSubject: last.subject,
    lastKind: last.kind,
    followUpAt: mails.map((mail) => mail.followUpAt).filter((at) => at !== null).sort()[0] ?? null,
  };
}

/** Contacted people: one line per address, the last emailed first. */
export async function trackContacts(userId: string, ask: TrackAsk) {
  const { list, marks, froms } = await asked(userId, ask);
  const byEmail = new Map<string, TrackMail[]>();
  const q = ask.q.trim().toLowerCase();
  for (const mail of list) {
    // A search that hit one person of an email is not about the others on it.
    const hit = q ? mail.to.filter((one) => `${one.email} ${one.name ?? ''}`.toLowerCase().includes(q)) : [];
    for (const one of hit.length ? hit : mail.to) byEmail.set(one.email, [...(byEmail.get(one.email) ?? []), mail]);
  }
  const all = [...byEmail].map(([email, mails]) => contactOf(email, mails, marks)).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  const { rows, ...rest } = pageOf(all, ask);
  if (!q) {
    const theirs = rows.flatMap((row) => byEmail.get(row.email)!);
    await addNames(theirs, marks);
    for (const row of rows) row.name = byEmail.get(row.email)!.flatMap((mail) => mail.to).find((one) => one.email === row.email && one.name)?.name ?? null;
  }
  return { contacts: rows, ...rest, froms };
}

export interface TrackPersonView {
  contact: TrackContact;
  mails: TrackMail[];
  /** What the Inboxes said (newest first). */
  marks: MailMarkView[];
  links: MailLinks;
  /** romva does not email them again (another user's mark counts too). */
  banned: 'bounced' | 'unsubscribed' | null;
}

/** One person's whole history. */
export async function trackPerson(userId: string, email: string): Promise<TrackPersonView> {
  const want = email.trim().toLowerCase();
  const { mails, marks } = await everyMail(userId);
  const theirs = mails.filter((mail) => mail.to.some((one) => one.email === want));
  if (!theirs.length) throw new NotFoundError('romva sent no email to this address.');
  await addNames(theirs, marks);
  const [links, banned] = await Promise.all([linksOf(userId, [want]), bannedAmong(userId, want)]);
  return {
    contact: contactOf(want, theirs, marks),
    mails: theirs,
    marks: marks.get(want) ?? [],
    links,
    banned: banned.bounced.length ? 'bounced' : banned.stopped.length ? 'unsubscribed' : null,
  };
}
