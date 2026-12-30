/**
 * The Upwork area: the jobs the betaU extension scrapes.
 *
 * Each Upwork job is saved once (`upwork_jobs`) and shared by every user who
 * saved it (`upwork_job_users`, the user's own copy: status, notes, Trash).
 * Users with the same job see the same details, people and contact info. The
 * API's job `id` is the user's copy's, so links to job pages stay the same.
 *
 * - An Upwork User sees, changes and deletes only the jobs they saved.
 * - The Upwork Admin (and the Super Admin) sees every user's, and may pick one.
 * - A delete moves the user's copy to the Trash (`deletedAt`). From there it can
 *   be put back, or deleted for good at once; otherwise `trash.ts` removes it
 *   TRASH_DAYS later. The job itself goes with its last user. Nothing is
 *   archived, and Postgres reuses the space (Storage → "Compact Upwork jobs").
 */
import { Prisma, type UpworkJobStatus } from '../generated/prisma/client.js';
import { NotFoundError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import type { AreaLevel } from '../auth/access.js';
import { contactView, saveContact, savedContact, savePersonContact, startContact, startContactAll, type Started } from './contact.service.js';
import { clientNames, companyByDomain, domainOf, isFamousHost, isRemoved, MAX_EACH, ownWebsite, realCompany, wrongCompany } from './contact-text.js';
import { clientMatches, useMatch } from './client-match.js';
import { clientRetyped, companyReread, linkJob, noteNobody } from './clients.js';
import { historyOf, newerRules, RULES_BETAU, skipAfterQuickFind, versionAtLeast, withRules } from './client-read.js';
import { RULES_VERSION } from './client-rules.js';
import { afterWatchSave } from './page-check.js';
import { linkedinView, markPerson, mergePerson, posterPerson, removePerson, startLinkedin } from './linkedin.service.js';
import { contactInEnglish, jobWritten, knownAs, peopleOf, personView, samePerson, shownTexts, type UpworkPerson } from './people.js';
import { english, learnEnglish } from './translate.js';
import type { UpworkContact } from './contact-text.js';
import { publish, type LiveEvent } from './live.js';
import { mailTaskLate } from './upwork-mail-tasks.js';
import { isRestricted, ownFinds, restrictJob } from './activity.js';
import { jobSearch } from './job-search.js';
import { questionsOf } from './proposal-text.js';
import { copyTexts, keepReviews } from './client-reviews.js';
import { pastJobsOfTexts } from './reviews.js';
import { keepBeforeRemoving } from './saved-people.js';
import { keepWorkedJobs } from './work-log.js';
import type {
  FindAllContactsInput,
  FindContactInput,
  FindLinkedinInput,
  ListUpworkJobsQuery,
  PersonContactInput,
  SaveContactInput,
  ClientInfoInput,
  SaveUpworkJobsInput,
  UpdateUpworkJobInput,
  UpworkDashboardQuery,
  UpworkJobInput,
} from './upwork.schemas.js';
import { UPWORK_SORT_DIR, type UpworkSort } from './upwork.schemas.js';

export interface UpworkActor {
  id: string;
  upwork: AreaLevel;
}

const isAdmin = (actor: UpworkActor) => actor.upwork === 'admin';

/** Days a deleted job stays in the Trash before it is removed for good. */
export const TRASH_DAYS = 10;
const TRASH_MS = TRASH_DAYS * 86_400_000;
/** Applied to: the statuses of the Applied, Reply and Warm tabs, never on the Jobs tab. */
const APPLIED_TAB: Array<'APPLIED' | 'REPLY' | 'WARM'> = ['APPLIED', 'REPLY', 'WARM'];

/** Whose jobs a request reads: the user's own, or (admin) everyone's or one user's. */
function scopeUserId(actor: UpworkActor, requested?: string): string | null {
  if (!isAdmin(actor)) return actor.id;
  return requested ?? null;
}

// ------------------------------------------------------------------ time zones

function offsetMs(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - at.getTime();
}

/** Midnight of `date` (YYYY-MM-DD) in `tz`, as an instant. */
export function zonedMidnight(date: string, tz: string): Date {
  const [y = 1970, m = 1, d = 1] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - offsetMs(tz, new Date(guess));
  return new Date(guess - offsetMs(tz, new Date(first)));
}

/** Today's date (YYYY-MM-DD) in `tz`, `days` from now. */
export function zonedToday(tz: string, days = 0): string {
  const at = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const nextDay = (date: string) => {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + 1);
  return at.toISOString().slice(0, 10);
};

// ------------------------------------------------------------------ shape

type LinkRow = Prisma.UpworkJobUserGetPayload<{
  include: {
    job: true;
    user: { select: { id: true; email: true; profile: { select: { firstName: true; lastName: true } } } };
    proposalSteps: { select: { step: true } };
    mailQueue: { select: { kind: true; status: true; sendAfter: true; toEmail: true } };
    mailTasks: { select: { kind: true; status: true; createdAt: true; takenAt: true; toAddress: true } };
    mailSent: { select: { sentAt: true } };
  };
}>;
type JobRow = LinkRow['job'];

/**
 * The client's people the reviews name, newest first (at most 3), and the one
 * shown: the poster picked as the right person, else the newest.
 */
export function clientPeople(row: { clientName: string | null; clientNames: string[] }, people: UpworkPerson[]) {
  const all = clientNames(row);
  // "Cresi", known to be Michael Cresci (2026-12-29): not a second name beside "Michael".
  const names = all.filter((name) => !people.some((p) => !samePerson(p.name, name) && knownAs(p, name) && all.some((other) => samePerson(p.name, other))));
  const picked = people.find((person) => person.right && person.role === 'poster');
  const shown = picked && names.some((name) => name.toLowerCase() === picked.name.toLowerCase()) ? picked.name : (names[0] ?? row.clientName);
  return { name: shown ?? null, names };
}

/**
 * The client's company and website: typed in by hand, read by betaU, written in
 * the description ("Apps Built With AI (https://…)"), or found by Find contact
 * when it was sure. Text rules only, and worked out here, so jobs saved before
 * have it too.
 */
export function clientCompany(
  row: { description: string; clientCompany: string | null; clientWebsite?: string | null; clientNotCompany?: string[]; title?: string | null; clientHistory?: string | null },
  found: { company: string | null; website: string | null; sure: boolean; mode: string } | null,
) {
  const typed = found?.mode === 'manual' ? found : null;
  const sure = found?.sure ? found : null;
  const own = realCompany(row.clientCompany, row.title);
  // Typed on the Client card: that website ("" = none, not the one found).
  const cleared = row.clientWebsite === '';
  // 12-21: the client's own past job titles name their site too ("Website updates - theresortscollection.com").
  const given = domainOf(row.clientWebsite);
  const site = (given && !isFamousHost(given) ? given : null) || (cleared ? null : ownWebsite(row.description, own, row.title, row.clientHistory));
  // Removed on the Client card (12-23, "First Call Racing LLC"): the found contact still names it, and showed it again.
  const kept = (company: string | null) => (isRemoved(company, row.clientNotCompany) ? null : company);
  return {
    company:
      typed?.company || kept(own) || kept(site ? companyByDomain(row.description, site) : null) || kept(realCompany(sure?.company)) || null,
    website: domainOf(typed?.website) || site || (cleared || isFamousHost(sure?.website) ? null : domainOf(sure?.website)) || null,
  };
}

/**
 * The list's three icons (LinkedIn, email, phone): ONE person, the best match —
 * the person the user picked, else the first (the job poster, then strong
 * matches: the people's own order) — and only what is known for them, never
 * the company's email or phone. `personId`: whom the list's click searches.
 * With no people yet: the person on the job's own contact, if any.
 */
export function reachOf(people: UpworkPerson[], contact: UpworkContact | null) {
  const person = people.find((p) => p.right) ?? people[0] ?? null;
  const info = person?.contact.info ?? null;
  // The job's own contact counts only for the same person, and only its person's details.
  const own = contact?.name && (!person || samePerson(contact.name, person.name)) ? contact : null;
  const company = new Set([contact?.companyEmail, contact?.companyPhone, info?.companyEmail, info?.companyPhone].filter(Boolean));
  // What the person's card shows as theirs is theirs here too, kept as the company's or not (12-29: green on the card, grey here).
  for (const value of [info?.email, info?.phone]) if (value) company.delete(value);
  // Every email and phone of that person (5 each at most). Shown on hover.
  const all = (lists: Array<string | null | undefined>, key: (value: string) => string) => {
    const out: string[] = [];
    for (const value of lists) if (value && !company.has(value) && !out.some((known) => key(known) === key(value))) out.push(value);
    return out.slice(0, MAX_EACH);
  };
  const emails = all([info?.email, ...(info?.emails ?? []), own?.email, ...(own?.emails ?? [])], (value) => value.toLowerCase());
  const phones = all([info?.phone, ...(info?.phones ?? []), own?.phone, ...(own?.phones ?? [])], (value) => value.replace(/\D/g, ''));
  return {
    person: person?.name ?? own?.name ?? null,
    personId: person?.id ?? null,
    linkedin: person?.linkedin ?? info?.linkedin ?? own?.linkedin ?? null,
    email: emails[0] ?? null,
    phone: phones[0] ?? null,
    emails,
    phones,
  };
}

/** One user's job as the API sends it: the shared job, with this user's status, notes and Trash. */
function toJob(link: LinkRow, opts: { full: true }): ReturnType<typeof jobView>;
function toJob(link: ListRow, opts: { full: false }): ReturnType<typeof jobView>;
function toJob(link: LinkRow | ListRow, { full }: { full: boolean }) {
  return jobView(link as LinkRow, full);
}

/** One job as the API sends it; a list row (`full: false`) is never asked for the texts it was read without. */
function jobView(link: LinkRow, full: boolean) {
  const row: JobRow = link.job;
  const name = [link.user.profile?.firstName, link.user.profile?.lastName].filter(Boolean).join(' ');
  const contact = contactView(row);
  const people = peopleOf(row.people);
  const client = clientPeople(row, people);
  const company = clientCompany(row, contact.info);
  const reach = reachOf(people, contact.info);
  return {
    id: link.id,
    upworkId: row.upworkId,
    url: row.url,
    title: row.title,
    ...(full
      ? {
          description: row.description,
          /** The screening questions (null: betaU has not read them yet; []: none). */
          screeningQuestions: questionsOf(row.screeningQuestions),
        }
      : { snippet: row.description.slice(0, 300) }),
    category: row.category,
    skills: row.skills,
    experienceLevel: row.experienceLevel,
    duration: row.duration,
    workload: row.workload,
    locationLimit: row.locationLimit,
    postedAt: row.postedAt?.toISOString() ?? null,
    payType: row.payType,
    hourlyMin: row.hourlyMin,
    hourlyMax: row.hourlyMax,
    fixedBudget: row.fixedBudget,
    proposals: row.proposals,
    interviewing: row.interviewing,
    invitesSent: row.invitesSent,
    connects: row.connects,
    client: {
      country: row.clientCountry,
      city: row.clientCity,
      rating: row.clientRating,
      reviews: row.clientReviews,
      spent: row.clientSpent,
      hires: row.clientHires,
      jobsPosted: row.clientJobsPosted,
      hireRate: row.clientHireRate,
      paymentVerified: row.clientPaymentVerified,
      memberSince: row.clientMemberSince,
      // In English when an AI wrote them in another script (translate.ts).
      name: english(client.name),
      names: client.names.map((one) => english(one)),
      company: english(company.company),
      website: company.website,
      avgHourly: row.clientAvgHourly,
      hours: row.clientHours,
      industry: row.clientIndustry,
      companySize: row.clientCompanySize?.replace(/^1 people$/, '1 person') ?? null,
    },
    /** Find contact info for the job's poster, CEO or founder: where it stands, and what was found. */
    contact: { ...contact, info: contactInEnglish(contact.info) },
    /** Find people: where it stands (`queued`: a quick find waiting for betaU). */
    linkedin: linkedinView(row),
    /** The people found (job page, website, AI), each with their own contact. Shared by the job's users. */
    people: people.map(personView),
    /** The list's LinkedIn, email and phone, for the person picked (else the poster). */
    reach: { ...reach, person: english(reach.person) },
    status: link.status.toLowerCase() as 'new' | 'saved' | 'applied' | 'reply' | 'warm' | 'flagged' | 'skipped',
    /** The Proposal tab's cards 2, 3 and 4 all have text (2026-12-21): shown as "Ready", never stored as a status. */
    readyToBid: readyStepsOf(link.proposalMailKind, link.proposalSendResume, link.proposalSendLetter).every((step) => link.proposalSteps.some((one) => one.step === step)),
    /** Its email on the way out (2026-12-23): shown instead of "Ready", with when it goes. */
    outgoing: outgoingOf(link),
    /** Its last email went out then (null: none sent from romva): shown as "Sent". */
    emailedAt: link.mailSent[0]?.sentAt.toISOString() ?? null,
    notes: link.notes,
    source: link.source,
    /** Read by this user since (null: unread): the list shows it faded. */
    readAt: link.readAt?.toISOString() ?? null,
    /** Marked important by this user since (null: not marked): the list shows it amber. */
    importantAt: link.importantAt?.toISOString() ?? null,
    /** In the Trash since (null: not deleted), and when it is removed for good. */
    deletedAt: link.deletedAt?.toISOString() ?? null,
    purgeAt: link.deletedAt ? new Date(link.deletedAt.getTime() + TRASH_MS).toISOString() : null,
    scrapedBy: { id: link.user.id, email: link.user.email, name: name || link.user.email },
    /** When this user saved it. */
    createdAt: link.createdAt.toISOString(),
    updatedAt: new Date(Math.max(link.updatedAt.getTime(), row.updatedAt.getTime())).toISOString(),
  };
}

/**
 * Before `toJob`: the English of what the jobs' people cards and contact show
 * when an AI wrote it in another script (the user reads English only).
 */
async function learnJobsEnglish(
  rows: Array<{ job: Pick<JobRow, 'contact' | 'people' | 'clientName' | 'clientNames' | 'clientCompany'> }>,
  options?: { wait?: boolean },
): Promise<boolean> {
  return learnEnglish(
    rows.flatMap(({ job }) => {
      const info = savedContact(job.contact);
      return [
        ...peopleOf(job.people).flatMap(shownTexts),
        info?.name,
        info?.title,
        info?.company,
        job.clientName,
        ...job.clientNames,
        job.clientCompany,
      ];
    }),
    options,
  );
}

/** The Proposal tab's cards 2, 3 and 4: all three with text = "Ready" (shown only, not a status). */
const READY_STEPS = [2, 3, 4];
/** Short email + CV (PLAN.md §18): its cover letter (8), email (9) and resume (10) too. */
const SHORT_READY_STEPS = [...READY_STEPS, 8, 9, 10];
const readyStepsOf = (mailKind: string | null, sendResume: boolean, sendLetter: boolean): number[] =>
  mailKind === 'short' ? [...READY_STEPS, ...(sendResume ? [10] : []), ...(sendLetter ? [8] : []), 9] : READY_STEPS;
/** Only which of cards 2–4 have text (not the texts): for `readyToBid`. Kept out of `as const` (Prisma's arrays are not read-only). */
const readyWhere: Prisma.UpworkProposalStepWhereInput = { step: { in: SHORT_READY_STEPS }, NOT: [{ text: null }, { text: '' }] };
const readySteps = { where: readyWhere, select: { step: true } } as const;

/** The job's emails not sent yet: in the mailbox's queue (PLAN.md §7), or with the browser that sends them. */
const queueWhere: Prisma.UpworkMailQueueWhereInput = { status: { in: ['waiting', 'sending'] } };
const taskWhere: Prisma.UpworkMailTaskWhereInput = { status: { in: ['waiting', 'sending'] } };
const outgoingQueue = { where: queueWhere, orderBy: { sendAfter: 'asc' }, take: 1, select: { kind: true, status: true, sendAfter: true, toEmail: true } } as const;
const outgoingTasks = { where: taskWhere, orderBy: { createdAt: 'desc' }, take: 1, select: { kind: true, status: true, createdAt: true, takenAt: true, toAddress: true } } as const;

const lastSent = { orderBy: { sentAt: 'desc' }, take: 1, select: { sentAt: true } } as const;

/** The email going out next: `waiting` goes about `at`; `sending` is going now. A browser's email past its time is not. */
function outgoingOf(link: Pick<LinkRow, 'mailQueue' | 'mailTasks'>) {
  const kindOf = (kind: string) => (kind === 'followup' || kind === 'reply' ? kind : ('proposal' as const));
  const task = link.mailTasks[0];
  if (task && !mailTaskLate(task)) return { kind: kindOf(task.kind), status: 'sending' as const, at: null, to: task.toAddress };
  const row = link.mailQueue[0];
  if (!row) return null;
  return row.status === 'sending'
    ? { kind: kindOf(row.kind), status: 'sending' as const, at: null, to: row.toEmail }
    : { kind: kindOf(row.kind), status: 'waiting' as const, at: row.sendAfter.toISOString(), to: row.toEmail };
}

const include = {
  job: true,
  user: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
  proposalSteps: readySteps,
  mailQueue: outgoingQueue,
  mailTasks: outgoingTasks,
  mailSent: lastSent,
} as const;

/**
 * The list's read: the long texts only the job's own page shows (the client's About box, the reviews,
 * the screening questions) are left in the database, so a page of jobs comes back light.
 */
const listInclude = {
  ...include,
  job: { omit: { clientAbout: true, clientReviewText: true, freelancerReviewText: true, screeningQuestions: true } },
} as const;
type ListRow = Prisma.UpworkJobUserGetPayload<{ include: typeof listInclude }>;

/** The scraped fields (not a user's own status and notes, which a new scrape leaves alone). */
function scraped(job: UpworkJobInput) {
  return {
    url: job.url,
    title: job.title,
    description: job.description,
    category: job.category ?? null,
    skills: job.skills,
    experienceLevel: job.experienceLevel ?? null,
    duration: job.duration ?? null,
    workload: job.workload ?? null,
    locationLimit: job.locationLimit ?? null,
    postedAt: job.postedAt ? new Date(job.postedAt) : null,
    payType: job.payType ?? null,
    hourlyMin: job.hourlyMin ?? null,
    hourlyMax: job.hourlyMax ?? null,
    fixedBudget: job.fixedBudget ?? null,
    proposals: job.proposals ?? null,
    interviewing: job.interviewing ?? null,
    invitesSent: job.invitesSent ?? null,
    connects: job.connects ?? null,
    clientCountry: job.clientCountry ?? null,
    clientCity: job.clientCity ?? null,
    clientRating: job.clientRating ?? null,
    clientReviews: job.clientReviews ?? null,
    clientSpent: job.clientSpent ?? null,
    clientHires: job.clientHires ?? null,
    clientJobsPosted: job.clientJobsPosted ?? null,
    clientHireRate: job.clientHireRate ?? null,
    clientPaymentVerified: job.clientPaymentVerified ?? null,
    clientMemberSince: job.clientMemberSince ?? null,
    clientName: job.clientName || null,
    clientNames: job.clientNames ?? [],
    clientCompany: realCompany(job.clientCompany, job.title),
    clientAvgHourly: job.clientAvgHourly ?? null,
    clientHours: job.clientHours ?? null,
    clientIndustry: job.clientIndustry || null,
    clientCompanySize: job.clientCompanySize || null,
    clientAbout: job.context?.about?.trim() || null,
    clientReviewText: job.context?.reviews?.trim() || null,
    freelancerReviewText: job.context?.freelancerReviews?.trim() || null,
    clientHistory: historyOf(job),
    clientUpworkId: job.clientUpworkId?.trim() || null,
  };
}

// ------------------------------------------------------------------ jobs

const empty = (value: unknown) =>
  value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

/** A newer save updates the shared job; an empty value never erases a known one. */
function known<T extends Record<string, unknown>>(data: T): Partial<T> {
  return Object.fromEntries(Object.entries(data).filter(([, value]) => !empty(value))) as Partial<T>;
}

const isPrismaError = (error: unknown, code: string) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;

/**
 * What a save fills only while the shared job lacks it (PLAN.md §3 A.1, 2026-12-18): the job's own words,
 * who the client is, and the client's texts romva reads them from. Every user's betaU saves into the same
 * shared job, so a later save never replaces these; the numbers that really change (proposals,
 * interviewing, spent, hires, reviews, rating, connects…) still update.
 */
export const FILLED_ONCE = [
  'title',
  'description',
  'clientName',
  'clientNames',
  'clientCompany',
  'clientCity',
  'clientCountry',
  'clientUpworkId',
  'clientAbout',
  'clientReviewText',
  'freelancerReviewText',
  'clientHistory',
] as const;

/**
 * The shared job, made or updated, with its client key and client up to date. Who the client is comes from
 * romva's rules (`client-read.ts`, PLAN.md §3 B): betaU 2.6.0+ sends only what the page shows.
 */
async function upsertJob(input: UpworkJobInput, betaUVersion: string | null) {
  const job = withRules(input);
  const read = { clientName: job.clientName, clientNames: job.clientNames, clientCompany: job.clientCompany };
  const data = { ...scraped(job), betaUVersion };
  // Screening questions: a list read now replaces the one known; "none" ([]) only fills a job never read.
  const questions = job.screeningQuestions ? [...new Set(job.screeningQuestions)] : null;
  const update: Prisma.UpworkJobUpdateInput = known(data);
  const had = await prisma.upworkJob.findUnique({
    where: { upworkId: job.upworkId },
    select: { ...(Object.fromEntries(FILLED_ONCE.map((key) => [key, true])) as Record<(typeof FILLED_ONCE)[number], true>), rulesVersion: true, rulesFacts: true },
  });
  // A company that is none ("Unity") counts as lacking: the right one takes its place.
  if (had) for (const key of FILLED_ONCE) if (!empty(had[key]) && !(key === 'clientCompany' && wrongCompany(had.clientCompany, had.title))) delete update[key];
  // Newer rules may replace what older ones wrote (never what a user picked or an AI found).
  const rules = had ? newerRules(had, read) : { data: {}, stamp: true };
  const stamp = rules.stamp ? { rulesVersion: RULES_VERSION, rulesFacts: read as unknown as Prisma.InputJsonObject } : {};
  let row = await prisma.upworkJob.upsert({
    where: { upworkId: job.upworkId },
    create: { upworkId: job.upworkId, ...data, ...stamp, ...(questions ? { screeningQuestions: questions } : {}) },
    update: { ...update, ...rules.data, ...stamp, ...(questions?.length ? { screeningQuestions: questions } : {}) },
  });
  if (questions && !questions.length && row.screeningQuestions === null) {
    row = await prisma.upworkJob.update({ where: { id: row.id }, data: { screeningQuestions: [] } });
  }
  if (had && rules.data.clientCompany) await companyReread(row, had.clientCompany);
  // Its client (`clients.ts`): what was found for another job of theirs comes onto this one, and the client keeps this job's facts.
  const linked = await linkJob(row);
  // The reviews of their past jobs, both sides (betaU before 3.1.3: from the texts it sent).
  await keepReviews(linked.clientId, job.context?.pastJobs ?? pastJobsOfTexts(data));
  return linked;
}

/** One job of the batch: the shared job, then this user's copy (made, or brought back from the Trash). */
async function saveOne(actor: UpworkActor, job: UpworkJobInput, betaUVersion: string | null) {
  const shared = await upsertJob(job, betaUVersion);
  const existing = await prisma.upworkJobUser.findUnique({
    where: { userId_jobId: { userId: actor.id, jobId: shared.id } },
    select: { id: true, deletedAt: true },
  });
  if (existing) {
    const restore = Boolean(existing.deletedAt) && job.source === 'page';
    await prisma.upworkJobUser.update({
      where: { id: existing.id },
      // Touched either way: "updated" in the list means this user saved it again.
      data: restore ? { deletedAt: null } : { updatedAt: new Date() },
    });
    return { id: existing.id, jobId: shared.id, created: false, restored: restore, trashed: Boolean(existing.deletedAt) && !restore };
  }
  // The status is each user's own (2026-12-21): a job another user applied to comes in as New.
  const link = await prisma.upworkJobUser.create({
    data: { userId: actor.id, jobId: shared.id, source: job.source ?? null },
    select: { id: true },
  });
  return { id: link.id, jobId: shared.id, created: true, restored: false, trashed: false };
}

/**
 * Telegram's "new jobs" (a watch saved new ones), set by `telegram/upwork-alerts.ts`;
 * the quick find on the jobs a user saved (`jobIds`: shared jobs), set by `linkedin.service.ts`.
 */
export const jobHooks: {
  watchSaved?: (userId: string, titles: string[]) => Promise<void>;
  saved?: (userId: string, jobIds: string[], extras: Record<string, SavedExtra>) => void;
} = {};

/** What betaU sent with a job for the quick find (betaU 1.5.0+): the page's context, and the answer it already has. */
export interface SavedExtra {
  context: UpworkJobInput['context'];
  quickFind: UpworkJobInput['quickFind'];
}

/**
 * The extension's batch: each job is added for this user, or updated when they
 * already have it. A job in the Trash comes back out only when it is saved by
 * hand (`source: 'page'`); a watched page leaves it in the Trash. Another user
 * saving the same job at the same moment, or deleting its last copy, is
 * waited out with one more try.
 */
export async function saveJobs(actor: UpworkActor, input: SaveUpworkJobsInput, betaUVersion: string | null = null) {
  let created = 0;
  let updated = 0;
  let restored = 0;
  const saved: Array<{ id: string; upworkId: string; created: boolean; trashed?: boolean }> = [];
  const watched: string[] = [];
  const live: LiveEvent[] = [];
  const kept: string[] = [];
  const extras: Record<string, SavedExtra> = {};
  const skipped: Array<{ upworkId: string; why: string }> = [];
  for (const job of input.jobs) {
    // betaU 2.6.0+ leaves it to romva (PLAN.md §3 B): a watch's job whose quick find found nothing, or did not
    // answer, and that names nobody is not kept; its client is noted as searched (nobody found).
    if (versionAtLeast(betaUVersion, RULES_BETAU)) {
      const ruled = withRules(job);
      const skip = skipAfterQuickFind(ruled);
      if (skip) {
        skipped.push({ upworkId: job.upworkId, why: skip.why });
        if (skip.nobody && ruled.quickFind) await noteNobody(ruled, ruled.quickFind.site).catch(() => undefined);
        continue;
      }
    }
    let result: Awaited<ReturnType<typeof saveOne>>;
    try {
      result = await saveOne(actor, job, betaUVersion);
    } catch (error) {
      if (!isPrismaError(error, 'P2002') && !isPrismaError(error, 'P2003') && !isPrismaError(error, 'P2025')) throw error;
      result = await saveOne(actor, job, betaUVersion);
    }
    if (!result.trashed) {
      kept.push(result.jobId);
      extras[result.jobId] = { context: job.context ?? null, quickFind: job.quickFind ?? null };
    }
    if (result.created) created += 1;
    else updated += 1;
    if (result.created && job.source === 'watch') watched.push(job.title);
    if (result.restored) restored += 1;
    saved.push({ id: result.id, upworkId: job.upworkId, created: result.created, ...(result.trashed ? { trashed: true } : {}) });
    // A job still in the Trash is not shown, so nothing is said about it.
    if (!result.trashed) {
      live.push({ kind: result.created || result.restored ? 'new' : 'updated', id: result.id, userId: actor.id });
    }
  }
  publish(live);
  if (kept.length > 0) jobHooks.saved?.(actor.id, kept, extras);
  // PLAN.md §3 D: did Upwork change its page? (every 5 minutes at most, in the background)
  if (watched.length > 0) afterWatchSave();
  if (watched.length > 0 && jobHooks.watchSaved) {
    await jobHooks.watchSaved(actor.id, watched).catch((error: unknown) =>
      logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Upwork: new jobs were not counted for Telegram'),
    );
  }
  return { created, updated, restored, jobs: saved, ...(skipped.length ? { skipped } : {}) };
}

export async function listJobs(actor: UpworkActor, query: ListUpworkJobsQuery) {
  const userId = scopeUserId(actor, query.userId);
  const trash = query.trash === 'true';
  const job: Prisma.UpworkJobWhereInput = {
    ...(query.payType ? { payType: query.payType } : {}),
    ...(query.verified ? { clientPaymentVerified: query.verified === 'true' } : {}),
  };
  const where: Prisma.UpworkJobUserWhereInput = {
    ...(userId ? { userId } : {}),
    deletedAt: trash ? { not: null } : null,
    ...(query.status ? { status: query.status.toUpperCase() as 'NEW' } : {}),
    job,
  };
  // `applied=true`: Applied, Reply and Warm jobs (each tab asks for its own status too); the Jobs tab: all but them
  // (a status asked for wins).
  if (!trash && query.applied === 'true') where.status = query.status === 'reply' || query.status === 'warm' || query.status === 'applied' ? where.status : { in: APPLIED_TAB };
  else if (!trash && query.applied === 'false' && !query.status) where.status = { notIn: APPLIED_TAB };
  if (query.from || query.to) {
    where.createdAt = {
      ...(query.from ? { gte: zonedMidnight(query.from, query.tz) } : {}),
      ...(query.to ? { lt: zonedMidnight(nextDay(query.to), query.tz) } : {}),
    };
  }
  if (query.q) {
    // The job, its proposal and its emails (`job-search.ts`).
    where.OR = await jobSearch(query.q, userId, isAdmin(actor) || !(await isRestricted(actor.id)));
  }
  // Every header sorts: its own way first (UPWORK_SORT_DIR), clicked once more the other way round.
  // A job with nothing in that column is always last; then the newest saved.
  const sort = query.sort;
  const way = query.dir ?? UPWORK_SORT_DIR[sort];
  const last = (field: keyof Prisma.UpworkJobOrderByWithRelationInput): Prisma.UpworkJobUserOrderByWithRelationInput => ({
    job: { [field]: { sort: way, nulls: 'last' } },
  });
  const newest: Prisma.UpworkJobUserOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];
  const byColumn: Partial<Record<UpworkSort, Prisma.UpworkJobUserOrderByWithRelationInput[]>> = {
    newest: [{ createdAt: way }, { id: way }],
    oldest: [{ createdAt: query.dir ?? 'asc' }, { id: query.dir ?? 'asc' }],
    title: [{ job: { title: way } }, ...newest],
    budget: [last('fixedBudget'), last('hourlyMax'), ...newest],
    client: [last('clientName'), ...newest],
    country: [last('clientCountry'), last('clientCity'), ...newest],
    city: [last('clientCity'), ...newest],
    company: [last('clientCompany'), ...newest],
    review: [last('clientRating'), last('clientReviews'), ...newest],
    savedBy: [
      { user: { profile: { firstName: way } } },
      { user: { profile: { lastName: way } } },
      { user: { email: way } },
      ...newest,
    ],
    posted: [last('postedAt'), ...newest],
    removed: [{ deletedAt: { sort: way, nulls: 'last' } }, ...newest],
    spent: [last('clientSpent'), ...newest],
  };
  const orderBy = byColumn[sort] ?? (trash ? [{ deletedAt: 'desc' as const }, ...newest] : newest);
  const skip = (query.page - 1) * query.pageSize;

  const [total, trashCount, appliedByStatus, rows] = await Promise.all([
    prisma.upworkJobUser.count({ where }),
    prisma.upworkJobUser.count({ where: { ...(userId ? { userId } : {}), deletedAt: { not: null } } }),
    // One read for the Applied, Reply and Warm tabs' numbers.
    prisma.upworkJobUser.groupBy({ by: ['status'], where: { ...(userId ? { userId } : {}), deletedAt: null, status: { in: APPLIED_TAB } }, _count: { _all: true } }),
    COMPUTED_SORTS.has(sort)
      ? computedPage(where, sort, way, skip, query.pageSize)
      : prisma.upworkJobUser.findMany({ where, orderBy, include: listInclude, skip, take: query.pageSize }),
  ]);
  const seen = await asSeen(actor, rows);
  // The list never waits for Google: it shows the original, and the page reads again in a moment (`translating`).
  const translating = await learnJobsEnglish(seen, { wait: false });
  const countOf = (status: string) => appliedByStatus.find((group) => group.status === status)?._count._all ?? 0;
  return {
    items: seen.map((row) => toJob(row, { full: false })),
    total,
    trashCount,
    // Applied: no answer yet (the user, 12-29); a Reply or Warm job is counted on its own tab.
    appliedCount: countOf('APPLIED'),
    replyCount: countOf('REPLY'),
    warmCount: countOf('WARM'),
    ...(translating ? { translating } : {}),
    trashDays: TRASH_DAYS,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/**
 * The sorts the database cannot do: the column holds Upwork's words ("1 to 3 months", "Mar 10, 2019",
 * "Less than 30 hrs/week") or the contact found, so it is read for every job in the list, ranked here,
 * and only the page's jobs are loaded whole.
 */
const COMPUTED_SORTS = new Set<UpworkSort>(['hours', 'period', 'joined', 'contact']);

type RankRow = {
  id: string;
  createdAt: Date;
  job: Pick<JobRow, 'workload' | 'payType' | 'duration' | 'clientMemberSince' | 'people' | 'contact'>;
};

/** A number to sort by, or null (always last). */
export function columnRank(sort: UpworkSort, job: RankRow['job']): number | null {
  if (sort === 'hours') {
    if (job.payType === 'fixed') return null;
    const hours = weeklyHours(job.workload);
    return hours === 'over' ? 2 : hours === 'under' ? 1 : null;
  }
  if (sort === 'period') return periodMonths(job.duration);
  if (sort === 'joined') {
    const time = job.clientMemberSince ? Date.parse(job.clientMemberSince) : NaN;
    return Number.isNaN(time) ? null : time;
  }
  // Contact info: what the list's icons show for the picked person — an email and a phone count most.
  const reach = reachOf(peopleOf(job.people), savedContact(job.contact));
  const score = (reach.email ? 2 : 0) + (reach.phone ? 2 : 0) + (reach.linkedin ? 1 : 0);
  return score > 0 ? score : null;
}

/** "More than 30 hrs/week" → over, "Less than 30 hrs/week" → under (the list's L 30 / M 30). */
export function weeklyHours(workload: string | null): 'under' | 'over' | null {
  const t = (workload ?? '').toLowerCase();
  if (!/30/.test(t)) return /full[- ]time/.test(t) ? 'over' : /part[- ]time/.test(t) ? 'under' : null;
  return /less|under|</.test(t) ? 'under' : 'over';
}

/** "Less than 1 month" → 0.5, "1 to 3 months" → 2, "3 to 6 months" → 4.5, "More than 6 months" → 7. */
export function periodMonths(duration: string | null): number | null {
  if (!duration) return null;
  const range = /(\d+)\s*(?:to|-|–)\s*(\d+)\s*months?/i.exec(duration);
  if (range) return (Number(range[1]) + Number(range[2])) / 2;
  const more = /more than\s*(\d+)\s*months?/i.exec(duration);
  if (more) return Number(more[1]) + 1;
  if (/less than\s*(?:1|one|a)\s*month/i.test(duration)) return 0.5;
  return null;
}

async function computedPage(
  where: Prisma.UpworkJobUserWhereInput,
  sort: UpworkSort,
  way: 'asc' | 'desc',
  skip: number,
  take: number,
) {
  const all: RankRow[] = await prisma.upworkJobUser.findMany({
    where,
    select: {
      id: true,
      createdAt: true,
      job: { select: { workload: true, payType: true, duration: true, clientMemberSince: true, people: true, contact: true } },
    },
  });
  const ranked = all.map((row) => ({ row, rank: columnRank(sort, row.job) }));
  ranked.sort((a, b) => {
    if (a.rank !== b.rank) {
      if (a.rank === null) return 1;
      if (b.rank === null) return -1;
      return way === 'asc' ? a.rank - b.rank : b.rank - a.rank;
    }
    return b.row.createdAt.getTime() - a.row.createdAt.getTime() || (a.row.id < b.row.id ? 1 : -1);
  });
  const ids = ranked.slice(skip, skip + take).map((r) => r.row.id);
  const rows = await prisma.upworkJobUser.findMany({ where: { id: { in: ids } }, include: listInclude });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id)).filter((row): row is (typeof rows)[number] => row !== undefined);
}

/** The user's copy of a job, with the shared job. Someone else's copy is "not found" to a user: it is not theirs to know of. */
export async function findOwned(actor: UpworkActor, id: string) {
  const row = await prisma.upworkJobUser.findUnique({ where: { id }, include });
  if (!row || (!isAdmin(actor) && row.userId !== actor.id)) throw new NotFoundError('No such Upwork job.');
  return (await asSeen(actor, [row]))[0]!;
}

/**
 * A restricted user's own copies (2026-12-21, `activity.ts`): the shared job with only what their own searches
 * found. For reading only: every write reads the job again by its id.
 */
async function asSeen<T extends { userId: string; job: Parameters<typeof restrictJob>[0] }>(actor: UpworkActor, rows: T[]): Promise<T[]> {
  if (isAdmin(actor) || rows.length === 0 || !(await isRestricted(actor.id))) return rows;
  const own = await ownFinds(actor.id, rows.map((row) => row.job.id));
  return rows.map((row) =>
    row.userId === actor.id ? { ...row, job: restrictJob(row.job, own.get(row.job.id), { people: peopleOf, contact: savedContact }) } : row,
  );
}

/** One job in full, with the two review texts its page copies (not shown): freelancer → client and client → freelancer. */
async function fullJob(row: LinkRow) {
  return { ...toJob(row, { full: true }), ...(await copyTexts(row.job)) };
}

export async function getJob(actor: UpworkActor, id: string) {
  const row = await findOwned(actor, id);
  await learnJobsEnglish([row]);
  return fullJob(row);
}

export async function updateJob(actor: UpworkActor, id: string, input: UpdateUpworkJobInput) {
  await findOwned(actor, id);
  const row = await prisma.upworkJobUser.update({
    where: { id },
    data: {
      // Each user's own (2026-12-21, the user: "a bid is not same b bided"): another user's copy keeps its status.
      ...(input.status ? { status: input.status.toUpperCase() as UpworkJobStatus } : {}),
      ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
      ...(input.read !== undefined ? { readAt: input.read ? new Date() : null } : {}),
      ...(input.important !== undefined ? { importantAt: input.important ? new Date() : null } : {}),
    },
    include,
  });
  publish([{ kind: 'updated', id: row.id, userId: row.userId }]);
  await learnJobsEnglish([row]);
  return fullJob(row);
}

/** The job after a search started: `task` is a question for the AI in a new tab, for the page to hand betaU. */
async function started(actor: UpworkActor, id: string, run: Started) {
  return { ...(await getJob(actor, id)), task: run.task, done: run.done };
}

/** Starts Find contact info (the clicking user's keys); the job's or the person's `status` is now `finding`. */
export async function findJobContact(actor: UpworkActor, id: string, input: FindContactInput) {
  const link = await findOwned(actor, id);
  return started(actor, id, await startContact(actor.id, link.jobId, input));
}

/** Find contact info for every person of the job at once (none yet: the company's). */
export async function findJobContactAll(actor: UpworkActor, id: string, input: FindAllContactsInput) {
  const link = await findOwned(actor, id);
  return started(actor, id, await startContactAll(actor.id, link.jobId, input));
}

/** Stops a running Find people, or the job's or a person's Find contact info (`ai-tasks.ts`). */
export async function stopJobSearch(actor: UpworkActor, id: string, input: { kind: 'linkedin' | 'contact'; personId?: string | null }) {
  const link = await findOwned(actor, id);
  const { stopSearch } = await import('./ai-tasks.js');
  await stopSearch(link.jobId, input.kind, input.personId ?? null);
  return getJob(actor, id);
}

/** Starts Find people with the user's AI. Every click searches anew (12-23), also a client known from another job. */
export async function findJobLinkedin(actor: UpworkActor, id: string, input: FindLinkedinInput) {
  const link = await findOwned(actor, id);
  return started(actor, id, await startLinkedin(actor.id, link.jobId, { ...input, again: true }));
}

export async function saveJobContact(actor: UpworkActor, id: string, input: SaveContactInput) {
  const link = await findOwned(actor, id);
  await saveContact(link.jobId, input, actor.id);
  return getJob(actor, id);
}

export async function markJobPerson(actor: UpworkActor, id: string, personId: string, right: boolean) {
  const link = await findOwned(actor, id);
  await markPerson(link.jobId, personId, right);
  return getJob(actor, id);
}

/**
 * Shows and contacts another of the client's people ("Carlos" instead of
 * "Jorge"): that poster becomes the person picked. Shared, like the people.
 */
export async function setClientPerson(actor: UpworkActor, id: string, name: string) {
  const link = await findOwned(actor, id);
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: link.jobId } });
  const known = clientNames(job).find((one) => one.toLowerCase() === name.toLowerCase());
  if (!known) throw new NotFoundError('The reviews do not name this person.');
  await markPerson(link.jobId, await posterPerson(link.jobId, known), true);
  return getJob(actor, id);
}

/**
 * The Client card corrected by hand (2026-12-21, the user: company "iPhone" read from "an app for iPhone and
 * Android"): name, company, website, city, country as typed; an empty one is emptied. Shared, like the job.
 * A later save by betaU never writes over them (`FILLED_ONCE`): an emptied company is kept as "Individual"
 * (no company) and its name in `clientNotCompany`, so no save, search or found contact brings it back (12-23).
 * A contact typed by hand takes the new company and website too.
 */
export async function saveJobClient(actor: UpworkActor, id: string, input: ClientInfoInput) {
  const link = await findOwned(actor, id);
  const before = await prisma.upworkJob.findUniqueOrThrow({ where: { id: link.jobId } });
  const shown = clientPeople(before, peopleOf(before.people)).name;
  const data: Prisma.UpworkJobUpdateInput = {};
  if ((input.name ?? '') !== (shown ?? '')) {
    const others = clientNames(before).filter((one) => one.toLowerCase() !== (shown ?? '').toLowerCase() && one.toLowerCase() !== input.name?.toLowerCase());
    const names = [...(input.name ? [input.name] : []), ...others].slice(0, 3);
    data.clientName = names[0] ?? null;
    data.clientNames = names;
  }
  const had = clientCompany(before, contactView(before).info);
  const removed = input.company
    ? before.clientNotCompany.filter((one) => !isRemoved(input.company, [one]))
    : [...new Set([...before.clientNotCompany, ...[had.company, realCompany(before.clientCompany, before.title)].filter((one): one is string => Boolean(one))])];
  if (removed.length !== before.clientNotCompany.length) data.clientNotCompany = removed;
  const company = input.company ?? (removed.length > 0 ? 'Individual' : before.clientCompany);
  if (company !== before.clientCompany) data.clientCompany = company;
  const website = input.website ? domainOf(input.website) : '';
  if (website !== had.website) data.clientWebsite = website;
  if (input.city !== before.clientCity) data.clientCity = input.city;
  if (input.country !== before.clientCountry) data.clientCountry = input.country;
  const typed = savedContact(before.contact);
  if (typed?.mode === 'manual' && (typed.company !== input.company || domainOf(typed.website) !== domainOf(input.website))) {
    data.contact = { ...typed, company: input.company, website: input.website } as unknown as Prisma.InputJsonObject;
  }
  if (Object.keys(data).length === 0) return getJob(actor, id);
  await prisma.upworkJob.update({ where: { id: link.jobId }, data });
  await clientRetyped(before, link.jobId);
  await jobWritten(link.jobId);
  return getJob(actor, id);
}

/** "Find same client" (`client-match.ts`): the saved clients that may be this job's, for the user to pick from. No AI. */
export async function findJobClientMatches(actor: UpworkActor, id: string) {
  const link = await findOwned(actor, id);
  return clientMatches(actor.id, link.jobId);
}

export async function useJobClientMatch(actor: UpworkActor, id: string, input: { matchId: string; personIds: string[] }) {
  const link = await findOwned(actor, id);
  await useMatch(actor.id, link.jobId, input.matchId, input.personIds);
  return getJob(actor, id);
}

export async function mergeJobPerson(actor: UpworkActor, id: string, personId: string, withId: string) {
  const link = await findOwned(actor, id);
  await mergePerson(link.jobId, personId, withId);
  return getJob(actor, id);
}

export async function removeJobPerson(actor: UpworkActor, id: string, personId: string) {
  const link = await findOwned(actor, id);
  await removePerson(link.jobId, personId);
  return getJob(actor, id);
}

export async function saveJobPersonContact(actor: UpworkActor, id: string, personId: string, input: PersonContactInput) {
  const link = await findOwned(actor, id);
  await savePersonContact(link.jobId, personId, input, actor.id);
  return getJob(actor, id);
}

const owned = (actor: UpworkActor, ids: string[]): Prisma.UpworkJobUserWhereInput => ({
  id: { in: ids },
  ...(isAdmin(actor) ? {} : { userId: actor.id }),
});

/** Moves jobs to the Trash. A user moves only their own; ids that are not theirs are skipped. */
export async function trashJobs(actor: UpworkActor, ids: string[]) {
  const where = { ...owned(actor, ids), deletedAt: null };
  const rows = await prisma.upworkJobUser.findMany({ where, select: { id: true, userId: true } });
  const { count } = await prisma.upworkJobUser.updateMany({
    where: { ...where, id: { in: rows.map((row) => row.id) } },
    data: { deletedAt: new Date() },
  });
  publish(rows.map((row) => ({ kind: 'trashed', id: row.id, userId: row.userId })));
  return { trashed: count, trashDays: TRASH_DAYS };
}

/** Puts jobs back from the Trash. */
export async function restoreJobs(actor: UpworkActor, ids: string[]) {
  const where = { ...owned(actor, ids), deletedAt: { not: null } };
  const rows = await prisma.upworkJobUser.findMany({ where, select: { id: true, userId: true } });
  const { count } = await prisma.upworkJobUser.updateMany({
    where: { ...where, id: { in: rows.map((row) => row.id) } },
    data: { deletedAt: null },
  });
  publish(rows.map((row) => ({ kind: 'restored', id: row.id, userId: row.userId })));
  return { restored: count };
}

/** Jobs no user has any more: removed (with what was found for them). `jobIds`: only these. */
export async function removeOrphans(jobIds?: string[]): Promise<number> {
  const { count } = await prisma.upworkJob.deleteMany({
    where: { ...(jobIds ? { id: { in: jobIds } } : {}), users: { none: {} } },
  });
  return count;
}

/**
 * Deletes the user's copies in the Trash for good, now (no archive), and a job with its last copy.
 * `anywhere`: also copies that are not in the Trash ("Delete forever": they skip the Trash).
 */
export async function purgeJobs(actor: UpworkActor, ids: string[], { anywhere = false } = {}) {
  const where = { ...owned(actor, ids), ...(anywhere ? {} : { deletedAt: { not: null } }) };
  const jobs = await prisma.upworkJobUser.findMany({ where, select: { id: true, jobId: true, userId: true } });
  // Person cards keep the people found on them (a LinkedIn, an email or a phone) after the job is gone.
  await keepBeforeRemoving(jobs);
  await keepWorkedJobs(jobs);
  const { count } = await prisma.upworkJobUser.deleteMany({ where: { id: { in: jobs.map((row) => row.id) } } });
  await removeOrphans(jobs.map((row) => row.jobId));
  publish(jobs.map((row) => ({ kind: 'deleted', id: row.id, userId: row.userId })));
  return { deleted: count };
}

/** Everyone's copies that have been in the Trash for TRASH_DAYS: removed for good, and the jobs nobody has now. */
export async function purgeExpired(now = new Date()) {
  const where = { deletedAt: { lt: new Date(now.getTime() - TRASH_MS) } };
  const expired = await prisma.upworkJobUser.findMany({ where, select: { id: true, jobId: true, userId: true } });
  // Person cards keep the people found on them (a LinkedIn, an email or a phone) after the job is gone.
  await keepBeforeRemoving(expired);
  await keepWorkedJobs(expired);
  const { count } = expired.length > 0 ? await prisma.upworkJobUser.deleteMany({ where: { id: { in: expired.map((row) => row.id) } } }) : { count: 0 };
  const orphans = await removeOrphans();
  if (orphans > 0) logger.info({ jobs: orphans }, 'Upwork jobs no user has any more were removed');
  return count;
}

/** The Upwork ids this user already has (the Trash too), so the extension does not open them again. */
export async function ownIds(actor: UpworkActor) {
  const rows = await prisma.upworkJobUser.findMany({
    where: { userId: actor.id },
    select: { job: { select: { upworkId: true } } },
    orderBy: { createdAt: 'desc' },
    take: 20_000,
  });
  return { ids: rows.map((row) => row.job.upworkId) };
}

/** The users an Upwork Admin can filter by: everyone with Upwork access or Upwork jobs. */
export async function listUpworkUsers() {
  const rows = await prisma.user.findMany({
    where: { OR: [{ upworkRole: { not: 'NONE' } }, { superAdmin: true }, { upworkJobs: { some: {} } }] },
    select: {
      id: true,
      email: true,
      status: true,
      upworkRole: true,
      superAdmin: true,
      profile: { select: { firstName: true, lastName: true } },
      // The jobs on the user's list (not the ones in the Trash), for the admin's User box.
      _count: { select: { upworkJobs: { where: { deletedAt: null } } } },
    },
    orderBy: { email: 'asc' },
  });
  return rows
    .map((row) => ({
      id: row.id,
      email: row.email,
      name: [row.profile?.firstName, row.profile?.lastName].filter(Boolean).join(' ') || row.email,
      /** May use Upwork now (and so have a token); off: only its saved jobs are left. */
      active: row.status === 'ACTIVE' && (row.superAdmin || row.upworkRole !== 'NONE'),
      jobs: row._count.upworkJobs,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

// ------------------------------------------------------------------ dashboard

const num = (value: unknown) => (value === null || value === undefined ? 0 : Number(value));
const maybe = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export async function dashboard(actor: UpworkActor, query: UpworkDashboardQuery) {
  const userId = scopeUserId(actor, query.userId);
  const tz = query.tz;
  // The Trash does not count. `l`: the users' copies (when saved, status), `j`: the jobs.
  const scope = userId
    ? Prisma.sql`l."deletedAt" IS NULL AND l."userId" = ${userId}::uuid`
    : Prisma.sql`l."deletedAt" IS NULL`;
  const today = zonedToday(tz);
  const startToday = zonedMidnight(today, tz);
  const start7 = zonedMidnight(zonedToday(tz, -6), tz);
  const start30 = zonedMidnight(zonedToday(tz, -29), tz);
  const firstDay = zonedToday(tz, -(query.days - 1));
  const startChart = zonedMidnight(firstDay, tz);

  const [totals] = await prisma.$queryRaw<
    Array<{ all: bigint; today: bigint; d7: bigint; d30: bigint; hourly: bigint; fixed: bigint; verified: bigint; unverified: bigint; avg_hourly: number | null; avg_fixed: number | null; avg_spent: number | null }>
  >`
    SELECT count(*) AS "all",
      count(*) FILTER (WHERE l."createdAt" >= ${startToday}) AS today,
      count(*) FILTER (WHERE l."createdAt" >= ${start7}) AS d7,
      count(*) FILTER (WHERE l."createdAt" >= ${start30}) AS d30,
      count(*) FILTER (WHERE j."payType" = 'hourly') AS hourly,
      count(*) FILTER (WHERE j."payType" = 'fixed') AS fixed,
      count(*) FILTER (WHERE j."clientPaymentVerified" = TRUE) AS verified,
      count(*) FILTER (WHERE j."clientPaymentVerified" = FALSE) AS unverified,
      avg(COALESCE((j."hourlyMin" + j."hourlyMax") / 2, j."hourlyMin", j."hourlyMax")) FILTER (WHERE j."payType" = 'hourly') AS avg_hourly,
      avg(j."fixedBudget") FILTER (WHERE j."payType" = 'fixed') AS avg_fixed,
      avg(j."clientSpent") AS avg_spent
    FROM upwork_job_users l JOIN upwork_jobs j ON j.id = l."jobId" WHERE ${scope}`;

  const perDayRows = await prisma.$queryRaw<Array<{ day: string; count: bigint }>>`
    SELECT to_char((l."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day, count(*) AS count
    FROM upwork_job_users l WHERE ${scope} AND l."createdAt" >= ${startChart}
    GROUP BY 1 ORDER BY 1`;
  const perDayMap = new Map(perDayRows.map((row) => [row.day, num(row.count)]));
  const perDay: Array<{ date: string; count: number }> = [];
  for (let day = firstDay, i = 0; i < query.days; day = nextDay(day), i += 1) {
    perDay.push({ date: day, count: perDayMap.get(day) ?? 0 });
  }

  const [skills, countries, proposals, statuses, levels] = await Promise.all([
    prisma.$queryRaw<Array<{ name: string; count: bigint }>>`
      SELECT skill AS name, count(*) AS count FROM upwork_job_users l JOIN upwork_jobs j ON j.id = l."jobId", unnest(j.skills) AS skill
      WHERE ${scope} GROUP BY skill ORDER BY count(*) DESC, skill LIMIT 10`,
    prisma.$queryRaw<Array<{ name: string; count: bigint }>>`
      SELECT j."clientCountry" AS name, count(*) AS count FROM upwork_job_users l JOIN upwork_jobs j ON j.id = l."jobId"
      WHERE ${scope} AND j."clientCountry" IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 10`,
    prisma.$queryRaw<Array<{ name: string; count: bigint }>>`
      SELECT j."proposals" AS name, count(*) AS count FROM upwork_job_users l JOIN upwork_jobs j ON j.id = l."jobId"
      WHERE ${scope} AND j."proposals" IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 8`,
    prisma.$queryRaw<Array<{ name: string; count: bigint }>>`
      SELECT l.status::text AS name, count(*) AS count FROM upwork_job_users l WHERE ${scope} GROUP BY 1`,
    prisma.$queryRaw<Array<{ name: string; count: bigint }>>`
      SELECT j."experienceLevel" AS name, count(*) AS count FROM upwork_job_users l JOIN upwork_jobs j ON j.id = l."jobId"
      WHERE ${scope} AND j."experienceLevel" IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 5`,
  ]);
  const named = (rows: Array<{ name: string; count: bigint }>) => rows.map((row) => ({ name: row.name, count: num(row.count) }));
  const statusCounts = { new: 0, saved: 0, applied: 0, reply: 0, warm: 0, flagged: 0, skipped: 0 };
  for (const row of statuses) statusCounts[row.name as keyof typeof statusCounts] = num(row.count);

  let perUser: Array<{ id: string; email: string; name: string; total: number; last7: number; today: number }> | undefined;
  if (isAdmin(actor) && !query.userId) {
    const rows = await prisma.$queryRaw<
      Array<{ id: string; email: string; first: string | null; last: string | null; total: bigint; last7: bigint; today: bigint }>
    >`
      SELECT u.id, u.email, p."firstName" AS first, p."lastName" AS last, count(*) AS total,
        count(*) FILTER (WHERE l."createdAt" >= ${start7}) AS last7,
        count(*) FILTER (WHERE l."createdAt" >= ${startToday}) AS today
      FROM upwork_job_users l JOIN users u ON u.id = l."userId" LEFT JOIN profiles p ON p."userId" = u.id
      WHERE l."deletedAt" IS NULL
      GROUP BY u.id, u.email, p."firstName", p."lastName" ORDER BY count(*) DESC LIMIT 50`;
    perUser = rows.map((row) => ({
      id: row.id,
      email: row.email,
      name: [row.first, row.last].filter(Boolean).join(' ') || row.email,
      total: num(row.total),
      last7: num(row.last7),
      today: num(row.today),
    }));
  }

  return {
    totals: {
      all: num(totals?.all),
      today: num(totals?.today),
      last7: num(totals?.d7),
      last30: num(totals?.d30),
    },
    pay: {
      hourly: num(totals?.hourly),
      fixed: num(totals?.fixed),
      avgHourly: maybe(totals?.avg_hourly),
      avgFixed: maybe(totals?.avg_fixed),
    },
    clients: {
      verified: num(totals?.verified),
      unverified: num(totals?.unverified),
      avgSpent: maybe(totals?.avg_spent),
      topCountries: named(countries),
    },
    perDay,
    topSkills: named(skills),
    proposals: named(proposals),
    experience: named(levels),
    statuses: statusCounts,
    ...(perUser ? { perUser } : {}),
  };
}
