/**
 * The users' work log (2026-12-29, the user: "save the all users log, so about the job first which button click and
 * then which button, so study button and result … which kind of job with reference and which kind without … how can
 * find the contact info for each user, so I will make customize auto finding method").
 *
 * Three things, in order of time:
 * - click: a button, link or tick on an Upwork page (the website sends them in small batches: `saveClicks`). Never
 *   what is typed; an email or phone in a button's own words is masked.
 * - action: what a click asked romva to do, with its choices (which service, "Base info only", Run all with or
 *   without reference work) and whether it was refused (`noteActions`, on every changing request of the website).
 * - what a search brought: already in `upwork_activity` since 12-21 (`activity.ts`), so the file reaches back to then.
 *   A search that ended with nothing noted there (Find people failed or was stopped) is a `result` here.
 *
 * Only the Super Admin downloads it: a JSON file by user and job, each job with what it is, its reference work, its
 * people as they are now, the emails sent and what came back (a bounce: the address was wrong), and the steps.
 * Emails show only their first letter and domain, phones only that there is one: enough to study how they were found.
 */
import type { NextFunction, Request, Response } from 'express';
import type { Prisma } from '../generated/prisma/client.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { savedContact } from './contact.service.js';
import type { UpworkContact } from './contact-text.js';
import { peopleOf } from './people.js';
import { referenceItems } from './proposal-text.js';
import { upworkChoices } from './upwork-settings.js';
import type { WorkClicksInput } from './upwork.schemas.js';

export const KEEP_WORK_DAYS = 90;
const DAY_MS = 86_400_000;
const CLEAN_EVERY_MS = 6 * 60 * 60_000;
const PAGE = 2_000;
/** Jobs read at a time for the file. */
const JOBS = 100;
/** The part of a job's description that tells what kind of job it is. */
const DESCRIPTION = 500;

// ------------------------------------------------------------------ masking

export const maskEmail = (email: string) => email.trim().replace(/^(.)[^@]*@/, '$1***@').toLowerCase();

/** Emails and phone numbers in a text are masked; everything on one line. */
export const maskText = (text: string, max: number) =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/[\s\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}/gi, maskEmail)
    .replace(/\+?\d(?:[\s().-]{0,2}\d){8,}/g, '(phone)')
    .trim()
    .slice(0, max);

// ------------------------------------------------------------------ writing

interface Step {
  userId: string;
  kind: 'click' | 'action' | 'result' | 'gone';
  what: string;
  jobUserId?: string | null;
  jobId?: string | null;
  personId?: string | null;
  cardId?: string | null;
  detail?: Record<string, unknown> | null;
  at?: Date;
}

const row = (step: Step): Prisma.UpworkWorkLogCreateManyInput => ({
  userId: step.userId,
  kind: step.kind,
  what: step.what.slice(0, 200) || '?',
  jobUserId: step.jobUserId ?? null,
  jobId: step.jobId ?? null,
  personId: step.personId ?? null,
  cardId: step.cardId ?? null,
  ...(step.detail && Object.keys(step.detail).length ? { detail: step.detail as Prisma.InputJsonObject } : {}),
  at: step.at ?? new Date(),
});

/** Notes steps. Never fails what they are about. */
export async function noteSteps(steps: Step[]): Promise<void> {
  if (!steps.length) return;
  await prisma.upworkWorkLog
    .createMany({ data: steps.map(row) })
    .catch((error: unknown) => logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Upwork: the work log was not written'));
}

/** A batch's way to romva makes its clicks look later than they were: this puts a click before the action it started. */
const CLICK_FIRST_MS = 500;

/** The website's clicks. `ago`: how long before the request, so a computer's wrong clock does not matter. */
export async function saveClicks(userId: string, input: WorkClicksInput): Promise<number> {
  const now = Date.now();
  await noteSteps(
    input.clicks.map((click) => ({
      userId,
      kind: 'click' as const,
      what: maskText(click.label, 120),
      jobUserId: click.jobId ?? null,
      personId: click.personId ?? null,
      at: new Date(now - click.ago - CLICK_FIRST_MS),
      detail: {
        page: click.page,
        ...(click.button ? { button: click.button } : {}),
        ...(click.value !== undefined && click.value !== null ? { value: typeof click.value === 'string' ? maskText(click.value, 80) : click.value } : {}),
        ...(click.opens ? { opens: click.opens } : {}),
      },
    })),
  );
  return input.clicks.length;
}

const ID = '([0-9a-f-]{36})';
/** The button's words for what it asks romva; anything else on a job is noted by its address ("PUT proposal/style"). */
const NAMES: Array<[string, RegExp, string]> = [
  ['PATCH', /^$/, 'Job changed'],
  ['DELETE', /^$/, 'Delete job'],
  ['POST', /^linkedin\/find$/, 'Find people'],
  ['POST', /^contact\/find$/, 'Find contact info'],
  ['POST', /^contact\/find-all$/, 'Find contact info of everyone'],
  ['POST', /^search\/stop$/, 'Stop search'],
  ['PUT', /^contact$/, 'Contact typed by hand'],
  ['PUT', /^client$/, 'Client card corrected by hand'],
  ['PUT', /^client-person$/, 'Client’s person chosen'],
  ['GET', /^client-matches$/, 'Find same client'],
  ['POST', /^client-matches\/use$/, 'Same client used'],
  ['PATCH', /^people\/[^/]+$/, 'Right person'],
  ['DELETE', /^people\/[^/]+$/, 'Remove person'],
  ['PUT', /^people\/[^/]+\/contact$/, 'Person’s contact typed by hand'],
  ['POST', /^people\/[^/]+\/merge$/, 'Merge person cards'],
  ['POST', /^proposal\/run-all$/, 'Run all'],
  ['PUT', /^proposal\/use-links$/, 'Use reference work'],
  ['PUT', /^proposal\/picks$/, 'Reference works ticked'],
  ['POST', /^proposal\/\d\/generate$/, 'Proposal card made'],
  ['PUT', /^proposal\/\d$/, 'Proposal card typed by hand'],
  ['PUT', /^proposal\/email\/to$/, 'Email addresses picked'],
  ['POST', /^proposal\/apply$/, 'Apply by email'],
];
const BULK: Record<string, string> = { delete: 'Delete job', restore: 'Put job back', purge: 'Delete job for good', 'delete-forever': 'Delete job for good' };

/** The choices worth knowing: never a text someone wrote. */
const CHOICES = ['service', 'ai', 'site', 'via', 'again', 'base', 'kind', 'right', 'status', 'read', 'important', 'use', 'picks', 'reference', 'short', 'on'];

function detailOf(rest: string, body: Record<string, unknown>): Record<string, unknown> {
  const detail: Record<string, unknown> = {};
  for (const key of CHOICES) if (body[key] !== undefined && body[key] !== null) detail[key] = body[key];
  if (rest === 'proposal/run-all') {
    detail['reference'] = body['reference'] !== false;
    detail['applyByEmail'] = Boolean(body['applyFrom']);
  }
  const step = /^proposal\/(\d)(?:\/|$)/.exec(rest);
  if (step) detail['card'] = Number(step[1]);
  if (rest === 'client-person' || rest === 'client') {
    // What the client really is, from the one who looked: the best lesson for the finding rules.
    for (const key of ['name', 'company', 'website', 'city', 'country']) if (key in body) detail[key] = typeof body[key] === 'string' ? maskText(body[key], 120) : null;
  } else if (rest === 'contact' || /^people\/[^/]+\/contact$/.test(rest)) {
    detail['typed'] = Object.keys(body).filter((key) => body[key]);
  }
  return detail;
}

/** Every change a user asks for on the website about a job or a person card, once it is answered. */
export function noteActions(req: Request, res: Response, next: NextFunction): void {
  const user = req.user;
  const path = req.path;
  const bulk = req.method === 'POST' ? /^\/jobs\/(delete|restore|purge|delete-forever)$/.exec(path) : null;
  const job = new RegExp(`^/jobs/${ID}(?:/(.*))?$`, 'i').exec(path);
  const card = req.method === 'GET' ? null : /^\/person-cards(?:\/(.*))?$/.exec(path);
  const rest = job?.[2] ?? '';
  // betaU's own requests are not clicks, and reading is not one either (but "Find same client" is a read).
  if (!user || user.upworkTokenId || (!bulk && !job && !card) || (req.method === 'GET' && rest !== 'client-matches')) {
    next();
    return;
  }
  const at = new Date();
  let refused: string | null = null;
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    if (res.statusCode >= 400) refused = String((body as { error?: { message?: unknown } } | null)?.error?.message ?? '');
    return json(body);
  };
  res.once('finish', () => {
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
    const failed = res.statusCode >= 400 ? { refused: maskText(refused || `status ${res.statusCode}`, 300) } : {};
    const base = { userId: user.id, kind: 'action' as const, at };
    if (bulk) {
      const ids = (Array.isArray(body['ids']) ? body['ids'] : []).filter((id): id is string => typeof id === 'string' && new RegExp(`^${ID}$`, 'i').test(id));
      void noteSteps(ids.slice(0, 500).map((id) => ({ ...base, what: BULK[bulk[1]!]!, jobUserId: id, detail: { ...(ids.length > 1 ? { together: ids.length } : {}), ...failed } })));
      return;
    }
    if (job) {
      // Opening a job marks it read by itself: not a step.
      if (req.method === 'PATCH' && rest === '' && Object.keys(body).join() === 'read') return;
      const personId = /^people\/([^/]+)/.exec(rest)?.[1] ?? (typeof body['personId'] === 'string' ? body['personId'] : null);
      const what = NAMES.find(([method, at]) => method === req.method && at.test(rest))?.[2] ?? `${req.method} ${rest.replace(new RegExp(ID, 'gi'), ':id')}`;
      void noteSteps([{ ...base, what, jobUserId: job[1]!, personId: personId?.slice(0, 100) ?? null, detail: { ...detailOf(rest, body), ...failed } }]);
      return;
    }
    const tail = card?.[1] ?? '';
    const cardId = new RegExp(`^${ID}`, 'i').exec(tail)?.[1] ?? null;
    const what = /contact\/find$/.test(tail) ? 'Person card: Find contact info' : `Person card: ${req.method} ${tail.replace(new RegExp(ID, 'gi'), ':id')}`.trim();
    void noteSteps([{ ...base, what, cardId, detail: { ...detailOf('', body), ...failed } }]);
  });
  next();
}

/** A Find people that ended without people to note (failed, stopped): `activity.ts` counts only the answered ones. */
export async function notePeopleEnd(userId: string, jobId: string, end: { status: string; message: string | null; by: string; startedAt: string }): Promise<void> {
  const [service, via] = end.by.split(':');
  await noteSteps([
    { userId, kind: 'result', what: 'Find people', jobId, detail: { service, via: via ?? null, status: end.status, message: end.message, seconds: seconds(new Date(end.startedAt), new Date()) } },
  ]);
}

const seconds = (from: Date, to: Date) => Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000));

// ------------------------------------------------------------------ the job, for the file

const linkSelect = {
  id: true,
  userId: true,
  jobId: true,
  status: true,
  source: true,
  createdAt: true,
  importantAt: true,
  deletedAt: true,
  proposalUseLinks: true,
  job: true,
  proposalSteps: { where: { step: { in: [1, 2] } }, select: { step: true, text: true, madeAt: true } },
  mailSent: { select: { kind: true, toAddress: true, sentAt: true }, orderBy: { sentAt: 'asc' } },
} satisfies Prisma.UpworkJobUserSelect;
type Link = Prisma.UpworkJobUserGetPayload<{ select: typeof linkSelect }>;

const contactFacts = (c: UpworkContact | null) =>
  c && {
    email: c.email ? maskEmail(c.email) : null,
    emailBy: c.emailBy ?? null,
    moreEmails: (c.emails ?? []).filter((email) => email !== c.email).map(maskEmail),
    phone: Boolean(c.phone || c.phones?.length),
    linkedin: c.linkedin,
    companyEmail: c.companyEmail ? maskEmail(c.companyEmail) : null,
    companyPhone: Boolean(c.companyPhone),
    companyLinkedin: c.companyLinkedin,
    sources: c.sources ?? [],
    ...(c.warning ? { warning: maskText(c.warning, 300) } : {}),
    ...(c.mode === 'manual' ? { typedByHand: true } : {}),
  };

/** What the job is, how its proposal stands with reference work, and what is known of the client's people now. */
function jobFacts(link: Link, marks: Array<{ email: string; kind: string; at: Date }>) {
  const { job } = link;
  const step = (n: number) => link.proposalSteps.find((one) => one.step === n)?.text?.trim() || null;
  const contact = savedContact(job.contact);
  const to = new Set(link.mailSent.flatMap((mail) => mail.toAddress.toLowerCase().split(/[\s,;]+/)));
  return {
    title: job.title,
    url: job.url,
    category: job.category,
    skills: job.skills,
    experience: job.experienceLevel,
    pay: job.payType === 'fixed' ? { fixed: job.fixedBudget } : { hourly: [job.hourlyMin, job.hourlyMax] },
    duration: job.duration,
    workload: job.workload,
    description: maskText(job.description, DESCRIPTION),
    postedAt: job.postedAt,
    savedAt: link.createdAt,
    savedBy: link.source,
    status: link.status,
    important: Boolean(link.importantAt),
    inTrash: Boolean(link.deletedAt),
    proposal: {
      written: Boolean(step(2)),
      // Only when a proposal is there: a job nobody wrote for says nothing about reference work.
      reference: step(2) ? (link.proposalUseLinks && step(1) ? 'with' : 'without') : null,
      worksFound: referenceItems(step(1)).length,
    },
    client: {
      name: job.clientName,
      names: job.clientNames,
      company: job.clientCompany,
      removedCompanies: job.clientNotCompany,
      website: job.clientWebsite ?? contact?.website ?? null,
      city: job.clientCity,
      country: job.clientCountry,
      industry: job.clientIndustry,
      size: job.clientCompanySize,
      reviews: job.clientReviews,
      spent: job.clientSpent,
      hires: job.clientHires,
      memberSince: job.clientMemberSince,
      reviewWords: Boolean(job.freelancerReviewText || job.clientReviewText),
    },
    findPeople: { status: job.linkedinStatus, by: job.linkedinBy?.split(':').slice(0, 2).join(':') ?? null, message: job.linkedinMessage && maskText(job.linkedinMessage, 300) },
    contact: { status: job.contactStatus, ...contactFacts(contact) },
    people: peopleOf(job.people).map((person) => ({
      id: person.id,
      name: person.name,
      title: person.title,
      role: person.role,
      company: person.company,
      linkedin: person.linkedin,
      match: person.match,
      weak: person.weak ? maskText(person.weak, 300) : null,
      foundBy: person.foundBy,
      right: person.right,
      contact: { status: person.contact.status, ...contactFacts(person.contact.info) },
    })),
    emailsSent: link.mailSent.map((mail) => ({ kind: mail.kind, to: maskText(mail.toAddress, 300), at: mail.sentAt })),
    cameBack: marks.filter((mark) => to.has(mark.email.toLowerCase())).map((mark) => ({ kind: mark.kind, email: maskEmail(mark.email), at: mark.at })),
  };
}

async function linkFacts(where: Prisma.UpworkJobUserWhereInput) {
  const links = await prisma.upworkJobUser.findMany({ where, select: linkSelect });
  const marks = await prisma.upworkMailMark.findMany({
    where: { userId: { in: [...new Set(links.map((link) => link.userId))] } },
    select: { userId: true, email: true, kind: true, at: true },
  });
  return links.map((link) => ({ link, facts: jobFacts(link, marks.filter((mark) => mark.userId === link.userId)) }));
}

/** Before users' jobs are removed for good: a job someone worked on stays in the log as it was. */
export async function keepWorkedJobs(links: Array<{ id: string; jobId: string; userId: string }>): Promise<void> {
  try {
    for (let i = 0; i < links.length; i += JOBS) {
      const part = links.slice(i, i + JOBS);
      const [steps, searches] = await Promise.all([
        prisma.upworkWorkLog.findMany({ where: { jobUserId: { in: part.map((link) => link.id) } }, distinct: ['jobUserId'], select: { jobUserId: true } }),
        prisma.upworkActivity.findMany({ where: { jobId: { in: part.map((link) => link.jobId) } }, distinct: ['userId', 'jobId'], select: { userId: true, jobId: true } }),
      ]);
      const stepped = new Set(steps.map((step) => step.jobUserId));
      const searched = new Set(searches.map((search) => `${search.userId} ${search.jobId}`));
      const worked = part.filter((link) => stepped.has(link.id) || searched.has(`${link.userId} ${link.jobId}`));
      if (!worked.length) continue;
      const kept = await linkFacts({ id: { in: worked.map((link) => link.id) } });
      await noteSteps(
        kept.map(({ link, facts }) => ({ userId: link.userId, kind: 'gone' as const, what: 'Removed for good', jobUserId: link.id, jobId: link.jobId, detail: JSON.parse(JSON.stringify(facts)) as Record<string, unknown> })),
      );
    }
  } catch (error) {
    logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Upwork: removed jobs were not kept in the work log');
  }
}

// ------------------------------------------------------------------ the Super Admin's file

const userSelect = { id: true, email: true, upworkRestricted: true, profile: { select: { firstName: true, lastName: true } } } as const;
const nameOf = (user: { email: string; profile: { firstName: string | null; lastName: string | null } | null }) =>
  [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.email;

/** For the Super Admin's card: who has steps, how many, how many not downloaded yet, and the newest one's time. */
export async function workUsers() {
  const by = ['userId'] as ['userId'];
  const [steps, newSteps, searches, newSearches] = await Promise.all([
    prisma.upworkWorkLog.groupBy({ by, _count: { _all: true }, _max: { at: true } }),
    prisma.upworkWorkLog.groupBy({ by, where: { downloadedAt: null }, _count: { _all: true } }),
    prisma.upworkActivity.groupBy({ by, _count: { _all: true }, _max: { createdAt: true } }),
    prisma.upworkActivity.groupBy({ by, where: { downloadedAt: null }, _count: { _all: true } }),
  ]);
  const count = (rows: Array<{ userId: string; _count: { _all: number } }>, id: string) => rows.find((one) => one.userId === id)?._count._all ?? 0;
  const ids = [...new Set([...steps, ...searches].map((one) => one.userId))];
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: userSelect });
  return {
    keepDays: KEEP_WORK_DAYS,
    users: users
      .map((user) => {
        const last = [steps.find((one) => one.userId === user.id)?._max.at, searches.find((one) => one.userId === user.id)?._max.createdAt].filter((at): at is Date => Boolean(at));
        return {
          id: user.id,
          email: user.email,
          name: nameOf(user),
          steps: count(steps, user.id) + count(searches, user.id),
          new: count(newSteps, user.id) + count(newSearches, user.id),
          lastAt: last.length ? new Date(Math.max(...last.map((at) => at.getTime()))).toISOString() : null,
        };
      })
      .sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? '')),
  };
}

/** Every row of a query, a page at a time (by id: a row written meanwhile moves nothing). */
async function every<T extends { id: string }>(read: (page: { take: number; orderBy: { id: 'asc' }; cursor?: { id: string }; skip?: number }) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const last = out.at(-1)?.id;
    const rows = await read({ take: PAGE, orderBy: { id: 'asc' }, ...(last ? { cursor: { id: last }, skip: 1 } : {}) });
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

interface FileStep {
  at: Date;
  kind: string;
  what: string;
  [more: string]: unknown;
}

const WHAT: Record<string, string> = { people: 'Find people', contact: 'Find contact info', card: 'Person card: Find contact info', typed: 'Typed by hand', credits: 'Credits used' };

/** What a user has set and which services they have a key for: how they can find at all. */
async function meansOf(userId: string) {
  const [choices, keys] = await Promise.all([
    upworkChoices(userId),
    prisma.userServiceKey.findMany({ where: { userId }, select: { service: true, finds: true, remaining: true, problem: true }, orderBy: [{ service: 'asc' }, { position: 'asc' }] }),
  ]);
  const { aiModels: _aiModels, ...settings } = choices;
  return { settings, ownKeys: keys };
}

/**
 * The file, a job at a time. `onlyNew`: the jobs with a step not downloaded before, each with its WHOLE story (half
 * a story cannot be studied); else the last `days`. Its steps are marked at the very end, before the file closes:
 * a download that stopped halfway marks nothing.
 */
export async function* workFile(filter: { userId?: string; days: number; onlyNew?: boolean }, now = new Date()): AsyncGenerator<string> {
  const since = new Date(now.getTime() - filter.days * DAY_MS);
  const { users } = await workUsers();
  const given: { steps: string[]; searches: string[] } = { steps: [], searches: [] };
  const head = {
    kind: 'romva users work log',
    madeAt: now,
    which: filter.onlyNew ? 'jobs with a step not downloaded before, each with all its steps' : `the last ${filter.days} days`,
    notes: [
      'Every time is UTC. steps: oldest first; click = a button on the website, action = what it asked romva, result = what a search brought.',
      'Clicks and actions are noted since 2026-12-29 (kept 90 days); results since 2026-12-21. Before 2026-12-29 there are only results.',
      'proposal.reference: with or without reference work, as the job is now; each "Run all" says which one was chosen.',
      'cameBack bounced = the address was wrong. Emails are masked, phones only true or false.',
    ],
  };
  yield `${JSON.stringify(head).slice(0, -1)},"users":[`;
  let firstUser = true;
  for (const user of users) {
    if (filter.userId && user.id !== filter.userId) continue;
    const userId = user.id;
    const inTime = { userId, ...(filter.onlyNew ? {} : { at: { gte: since } }) };
    const [steps, searches] = [
      await every((page) => prisma.upworkWorkLog.findMany({ where: inTime, ...page })),
      await every((page) => prisma.upworkActivity.findMany({ where: { userId, ...(filter.onlyNew ? {} : { createdAt: { gte: since } }) }, ...page })),
    ];
    if (!steps.length && !searches.length) continue;
    // A click and an action know the user's copy of the job; a search the shared job.
    const copies = await every((page) => prisma.upworkJobUser.findMany({ where: { userId }, select: { id: true, jobId: true }, ...page }));
    const sharedOf = new Map(copies.map((copy) => [copy.id, copy.jobId]));
    for (const step of steps) if (step.kind === 'gone' && step.jobUserId && step.jobId) sharedOf.set(step.jobUserId, step.jobId);
    /** Another user's job (an Upwork Admin opened it): under its own id. */
    const keyOf = (step: { jobId: string | null; jobUserId: string | null }) => step.jobId ?? (step.jobUserId ? (sharedOf.get(step.jobUserId) ?? step.jobUserId) : '');

    const stories = new Map<string, { fresh: boolean; gone: unknown; steps: FileStep[]; stepIds: string[]; searchIds: string[] }>();
    const story = (key: string) => {
      const one = stories.get(key) ?? { fresh: false, gone: null, steps: [], stepIds: [], searchIds: [] };
      stories.set(key, one);
      return one;
    };
    for (const step of steps) {
      const one = story(keyOf(step));
      one.stepIds.push(step.id);
      if (!step.downloadedAt) one.fresh = true;
      if (step.kind === 'gone') {
        one.gone = step.detail;
        one.steps.push({ at: step.at, kind: 'gone', what: step.what });
      } else {
        one.steps.push({ at: step.at, kind: step.kind, what: step.what, ...(step.personId ? { person: step.personId } : {}), ...(step.cardId ? { card: step.cardId } : {}), ...((step.detail ?? {}) as object) });
      }
    }
    for (const search of searches) {
      const one = story(search.jobId ?? '');
      one.searchIds.push(search.id);
      if (!search.downloadedAt) one.fresh = true;
      one.steps.push({
        at: search.createdAt,
        kind: 'result',
        what: WHAT[search.kind] ?? search.kind,
        service: search.service,
        ...(search.credits !== null ? { credits: search.credits } : {
          asked: search.services,
          ...(search.via ? { via: search.via } : {}),
          status: search.status,
          ...(search.message ? { message: maskText(search.message, 400) } : {}),
          ...(search.startedAt ? { seconds: seconds(search.startedAt, search.createdAt) } : {}),
          ...(search.personId ? { person: search.personId } : {}),
          ...(search.cardId ? { card: search.cardId } : {}),
          brought: { people: search.people, emails: search.emails.map(maskEmail), phones: search.phones.length, linkedins: search.linkedins },
        }),
      });
    }

    const wanted = [...stories].filter(([, one]) => !filter.onlyNew || one.fresh);
    if (!wanted.length) continue;
    for (const [, one] of wanted) {
      one.steps.sort((a, b) => a.at.getTime() - b.at.getTime());
      given.steps.push(...one.stepIds);
      given.searches.push(...one.searchIds);
    }
    const means = await meansOf(userId);
    const other = wanted.find(([key]) => key === '')?.[1].steps ?? [];
    yield `${firstUser ? '' : ','}\n${JSON.stringify({ user: { name: user.name, email: user.email }, ...means, notOnAJob: other }).slice(0, -1)},"jobs":[`;
    firstUser = false;
    const jobs = wanted.filter(([key]) => key !== '').sort(([, a], [, b]) => a.steps[0]!.at.getTime() - b.steps[0]!.at.getTime());
    let firstJob = true;
    for (let i = 0; i < jobs.length; i += JOBS) {
      const part = jobs.slice(i, i + JOBS);
      const keys = part.map(([key]) => key);
      const facts = await linkFacts({ OR: [{ userId, jobId: { in: keys } }, { id: { in: keys } }] });
      for (const [key, one] of part) {
        const found = facts.find(({ link }) => link.jobId === key || link.id === key)?.facts;
        yield `${firstJob ? '' : ','}\n${JSON.stringify({ job: found ?? one.gone ?? null, removed: !found, steps: one.steps })}`;
        firstJob = false;
      }
    }
    yield ']}';
  }
  for (let i = 0; i < given.steps.length; i += PAGE) await prisma.upworkWorkLog.updateMany({ where: { id: { in: given.steps.slice(i, i + PAGE) } }, data: { downloadedAt: now } });
  for (let i = 0; i < given.searches.length; i += PAGE) await prisma.upworkActivity.updateMany({ where: { id: { in: given.searches.slice(i, i + PAGE) } }, data: { downloadedAt: now } });
  yield '\n]}\n';
}

/** Steps older than 90 days are deleted. */
export async function cleanWork(now = new Date()): Promise<number> {
  const { count } = await prisma.upworkWorkLog.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - KEEP_WORK_DAYS * DAY_MS) } } });
  return count;
}

export function startWorkLogCleanup(): void {
  const clean = () => void cleanWork().catch((err: unknown) => logger.error({ err }, 'Upwork: old steps of the work log were not removed'));
  clean();
  setInterval(clean, CLEAN_EVERY_MS).unref();
}
