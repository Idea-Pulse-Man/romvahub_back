/**
 * The Upwork area: the jobs the betaU extension scrapes, one copy per user.
 *
 * - An Upwork User sees, changes and deletes only the jobs they scraped.
 * - The Upwork Admin (and the Super Admin) sees every user's, and may pick one.
 * - A delete moves the job to the Trash (`deletedAt`). From there it can be
 *   put back, or deleted for good at once; otherwise `trash.ts` removes it for
 *   good TRASH_DAYS later. Nothing is archived, and Postgres reuses the space
 *   (Storage → "Compact Upwork jobs" gives it back).
 */
import { Prisma } from '../generated/prisma/client.js';
import { NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import type { AreaLevel } from '../auth/access.js';
import { contactView, saveContact, startFind } from './contact.service.js';
import { companyByDomain, ownWebsite } from './contact-text.js';
import type {
  FindContactInput,
  ListUpworkJobsQuery,
  SaveContactInput,
  SaveUpworkJobsInput,
  UpdateUpworkJobInput,
  UpworkDashboardQuery,
  UpworkJobInput,
} from './upwork.schemas.js';

export interface UpworkActor {
  id: string;
  upwork: AreaLevel;
}

const isAdmin = (actor: UpworkActor) => actor.upwork === 'admin';

/** Days a deleted job stays in the Trash before it is removed for good. */
export const TRASH_DAYS = 5;
const TRASH_MS = TRASH_DAYS * 86_400_000;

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

type JobRow = Prisma.UpworkJobGetPayload<{
  include: { user: { select: { id: true; email: true; profile: { select: { firstName: true; lastName: true } } } } };
}>;

/**
 * The client's company and website: typed in by hand, read by betaU, written in
 * the description ("Apps Built With AI (https://…)"), or found by Find contact
 * when it was sure. Text rules only, and worked out here, so jobs saved before
 * have it too.
 */
export function clientCompany(
  row: { description: string; clientCompany: string | null },
  found: { company: string | null; website: string | null; sure: boolean; mode: string } | null,
) {
  const typed = found?.mode === 'manual' ? found : null;
  const sure = found?.sure ? found : null;
  const site = ownWebsite(row.description, row.clientCompany);
  return {
    company:
      typed?.company || row.clientCompany || (site ? companyByDomain(row.description, site) : null) || sure?.company || null,
    website: typed?.website || site || sure?.website || null,
  };
}

function toJob(row: JobRow, { full }: { full: boolean }) {
  const name = [row.user.profile?.firstName, row.user.profile?.lastName].filter(Boolean).join(' ');
  const contact = contactView(row);
  return {
    id: row.id,
    upworkId: row.upworkId,
    url: row.url,
    title: row.title,
    ...(full ? { description: row.description } : { snippet: row.description.slice(0, 300) }),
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
      name: row.clientName,
      ...clientCompany(row, contact.info),
      avgHourly: row.clientAvgHourly,
      hours: row.clientHours,
      industry: row.clientIndustry,
      companySize: row.clientCompanySize,
    },
    /** Find contact: where it stands, and what was found. */
    contact,
    status: row.status.toLowerCase() as 'new' | 'saved' | 'applied' | 'skipped',
    notes: row.notes,
    source: row.source,
    /** In the Trash since (null: not deleted), and when it is removed for good. */
    deletedAt: row.deletedAt?.toISOString() ?? null,
    purgeAt: row.deletedAt ? new Date(row.deletedAt.getTime() + TRASH_MS).toISOString() : null,
    scrapedBy: { id: row.user.id, email: row.user.email, name: name || row.user.email },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const include = {
  user: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
} as const;

/** The scraped fields (not the user's own status and notes, which a new scrape leaves alone). */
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
    clientCompany: job.clientCompany || null,
    clientAvgHourly: job.clientAvgHourly ?? null,
    clientHours: job.clientHours ?? null,
    clientIndustry: job.clientIndustry || null,
    clientCompanySize: job.clientCompanySize || null,
  };
}

// ------------------------------------------------------------------ jobs

/**
 * The extension's batch: each job is added for this user, or updated when they
 * already have it. A job in the Trash comes back out only when it is saved by
 * hand (`source: 'page'`); a watched page leaves it in the Trash.
 */
export async function saveJobs(actor: UpworkActor, input: SaveUpworkJobsInput) {
  let created = 0;
  let updated = 0;
  let restored = 0;
  const saved: Array<{ id: string; upworkId: string; created: boolean; trashed?: boolean }> = [];
  for (const job of input.jobs) {
    const existing = await prisma.upworkJob.findUnique({
      where: { userId_upworkId: { userId: actor.id, upworkId: job.upworkId } },
      select: { id: true, deletedAt: true },
    });
    if (existing) {
      const restore = Boolean(existing.deletedAt) && job.source === 'page';
      await prisma.upworkJob.update({
        where: { id: existing.id },
        data: { ...scraped(job), ...(restore ? { deletedAt: null } : {}) },
      });
      updated += 1;
      if (restore) restored += 1;
      saved.push({
        id: existing.id,
        upworkId: job.upworkId,
        created: false,
        ...(existing.deletedAt && !restore ? { trashed: true } : {}),
      });
    } else {
      const row = await prisma.upworkJob.create({
        data: { userId: actor.id, upworkId: job.upworkId, source: job.source ?? null, ...scraped(job) },
        select: { id: true },
      });
      created += 1;
      saved.push({ id: row.id, upworkId: job.upworkId, created: true });
    }
  }
  return { created, updated, restored, jobs: saved };
}

export async function listJobs(actor: UpworkActor, query: ListUpworkJobsQuery) {
  const userId = scopeUserId(actor, query.userId);
  const trash = query.trash === 'true';
  const where: Prisma.UpworkJobWhereInput = {
    ...(userId ? { userId } : {}),
    deletedAt: trash ? { not: null } : null,
    ...(query.status ? { status: query.status.toUpperCase() as 'NEW' } : {}),
    ...(query.payType ? { payType: query.payType } : {}),
    ...(query.verified ? { clientPaymentVerified: query.verified === 'true' } : {}),
  };
  if (query.from || query.to) {
    where.createdAt = {
      ...(query.from ? { gte: zonedMidnight(query.from, query.tz) } : {}),
      ...(query.to ? { lt: zonedMidnight(nextDay(query.to), query.tz) } : {}),
    };
  }
  if (query.q) {
    const q = query.q;
    where.OR = [
      { title: { contains: q, mode: 'insensitive' } },
      { description: { contains: q, mode: 'insensitive' } },
      { skills: { has: q } },
      { clientCountry: { contains: q, mode: 'insensitive' } },
      { clientCity: { contains: q, mode: 'insensitive' } },
      { clientName: { contains: q, mode: 'insensitive' } },
      { clientCompany: { contains: q, mode: 'insensitive' } },
      { clientIndustry: { contains: q, mode: 'insensitive' } },
    ];
  }
  const orderBy: Prisma.UpworkJobOrderByWithRelationInput[] =
    query.sort === 'oldest'
      ? [{ createdAt: 'asc' }]
      : query.sort === 'posted'
        ? [{ postedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }]
        : query.sort === 'budget'
          ? [{ fixedBudget: { sort: 'desc', nulls: 'last' } }, { hourlyMax: { sort: 'desc', nulls: 'last' } }]
          : query.sort === 'spent'
            ? [{ clientSpent: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }]
            : trash
              ? [{ deletedAt: 'desc' }]
              : [{ createdAt: 'desc' }];

  const [total, trashCount, rows] = await Promise.all([
    prisma.upworkJob.count({ where }),
    prisma.upworkJob.count({ where: { ...(userId ? { userId } : {}), deletedAt: { not: null } } }),
    prisma.upworkJob.findMany({
      where,
      orderBy,
      include,
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  return {
    items: rows.map((row) => toJob(row, { full: false })),
    total,
    trashCount,
    trashDays: TRASH_DAYS,
    page: query.page,
    pageSize: query.pageSize,
  };
}

async function findOwned(actor: UpworkActor, id: string) {
  const row = await prisma.upworkJob.findUnique({ where: { id }, include });
  // Someone else's job is "not found" to a user, not "forbidden": it is not theirs to know of.
  if (!row || (!isAdmin(actor) && row.userId !== actor.id)) throw new NotFoundError('No such Upwork job.');
  return row;
}

export async function getJob(actor: UpworkActor, id: string) {
  return toJob(await findOwned(actor, id), { full: true });
}

export async function updateJob(actor: UpworkActor, id: string, input: UpdateUpworkJobInput) {
  await findOwned(actor, id);
  const row = await prisma.upworkJob.update({
    where: { id },
    data: {
      ...(input.status ? { status: input.status.toUpperCase() as 'NEW' } : {}),
      ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
    },
    include,
  });
  return toJob(row, { full: true });
}

/** Starts Find contact and answers with the job, its `contact.status` now `finding`. */
export async function findJobContact(actor: UpworkActor, id: string, input: FindContactInput) {
  await findOwned(actor, id);
  await startFind(id, input);
  return getJob(actor, id);
}

export async function saveJobContact(actor: UpworkActor, id: string, input: SaveContactInput) {
  await findOwned(actor, id);
  await saveContact(id, input);
  return getJob(actor, id);
}

const owned = (actor: UpworkActor, ids: string[]): Prisma.UpworkJobWhereInput => ({
  id: { in: ids },
  ...(isAdmin(actor) ? {} : { userId: actor.id }),
});

/** Moves jobs to the Trash. A user moves only their own; ids that are not theirs are skipped. */
export async function trashJobs(actor: UpworkActor, ids: string[]) {
  const { count } = await prisma.upworkJob.updateMany({
    where: { ...owned(actor, ids), deletedAt: null },
    data: { deletedAt: new Date() },
  });
  return { trashed: count, trashDays: TRASH_DAYS };
}

/** Puts jobs back from the Trash. */
export async function restoreJobs(actor: UpworkActor, ids: string[]) {
  const { count } = await prisma.upworkJob.updateMany({
    where: { ...owned(actor, ids), deletedAt: { not: null } },
    data: { deletedAt: null },
  });
  return { restored: count };
}

/** Deletes jobs in the Trash for good, now (no archive). Jobs not in the Trash are left alone. */
export async function purgeJobs(actor: UpworkActor, ids: string[]) {
  const { count } = await prisma.upworkJob.deleteMany({ where: { ...owned(actor, ids), deletedAt: { not: null } } });
  return { deleted: count };
}

/** Everyone's jobs that have been in the Trash for TRASH_DAYS: removed for good. */
export async function purgeExpired(now = new Date()) {
  const { count } = await prisma.upworkJob.deleteMany({
    where: { deletedAt: { lt: new Date(now.getTime() - TRASH_MS) } },
  });
  return count;
}

/** The Upwork ids this user already has (the Trash too), so the extension does not open them again. */
export async function ownIds(actor: UpworkActor) {
  const rows = await prisma.upworkJob.findMany({
    where: { userId: actor.id },
    select: { upworkId: true },
    orderBy: { createdAt: 'desc' },
    take: 20_000,
  });
  return { ids: rows.map((row) => row.upworkId) };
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
    },
    orderBy: { email: 'asc' },
  });
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    name: [row.profile?.firstName, row.profile?.lastName].filter(Boolean).join(' ') || row.email,
    /** May use Upwork now (and so have a token); off: only its saved jobs are left. */
    active: row.status === 'ACTIVE' && (row.superAdmin || row.upworkRole !== 'NONE'),
  }));
}

// ------------------------------------------------------------------ dashboard

const num = (value: unknown) => (value === null || value === undefined ? 0 : Number(value));
const maybe = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export async function dashboard(actor: UpworkActor, query: UpworkDashboardQuery) {
  const userId = scopeUserId(actor, query.userId);
  const tz = query.tz;
  // The Trash does not count.
  const scope = userId
    ? Prisma.sql`"deletedAt" IS NULL AND "userId" = ${userId}::uuid`
    : Prisma.sql`"deletedAt" IS NULL`;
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
      count(*) FILTER (WHERE "createdAt" >= ${startToday}) AS today,
      count(*) FILTER (WHERE "createdAt" >= ${start7}) AS d7,
      count(*) FILTER (WHERE "createdAt" >= ${start30}) AS d30,
      count(*) FILTER (WHERE "payType" = 'hourly') AS hourly,
      count(*) FILTER (WHERE "payType" = 'fixed') AS fixed,
      count(*) FILTER (WHERE "clientPaymentVerified" = TRUE) AS verified,
      count(*) FILTER (WHERE "clientPaymentVerified" = FALSE) AS unverified,
      avg(COALESCE(("hourlyMin" + "hourlyMax") / 2, "hourlyMin", "hourlyMax")) FILTER (WHERE "payType" = 'hourly') AS avg_hourly,
      avg("fixedBudget") FILTER (WHERE "payType" = 'fixed') AS avg_fixed,
      avg("clientSpent") AS avg_spent
    FROM upwork_jobs WHERE ${scope}`;

  const perDayRows = await prisma.$queryRaw<Array<{ day: string; count: bigint }>>`
    SELECT to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day, count(*) AS count
    FROM upwork_jobs WHERE ${scope} AND "createdAt" >= ${startChart}
    GROUP BY 1 ORDER BY 1`;
  const perDayMap = new Map(perDayRows.map((row) => [row.day, num(row.count)]));
  const perDay: Array<{ date: string; count: number }> = [];
  for (let day = firstDay, i = 0; i < query.days; day = nextDay(day), i += 1) {
    perDay.push({ date: day, count: perDayMap.get(day) ?? 0 });
  }

  const [skills, countries, proposals, statuses, levels] = await Promise.all([
    prisma.$queryRaw<Array<{ name: string; count: bigint }>>`
      SELECT skill AS name, count(*) AS count FROM upwork_jobs, unnest(skills) AS skill
      WHERE ${scope} GROUP BY skill ORDER BY count(*) DESC, skill LIMIT 10`,
    prisma.$queryRaw<Array<{ name: string; count: bigint }>>`
      SELECT "clientCountry" AS name, count(*) AS count FROM upwork_jobs
      WHERE ${scope} AND "clientCountry" IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 10`,
    prisma.$queryRaw<Array<{ name: string; count: bigint }>>`
      SELECT "proposals" AS name, count(*) AS count FROM upwork_jobs
      WHERE ${scope} AND "proposals" IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 8`,
    prisma.$queryRaw<Array<{ name: string; count: bigint }>>`
      SELECT status::text AS name, count(*) AS count FROM upwork_jobs WHERE ${scope} GROUP BY 1`,
    prisma.$queryRaw<Array<{ name: string; count: bigint }>>`
      SELECT "experienceLevel" AS name, count(*) AS count FROM upwork_jobs
      WHERE ${scope} AND "experienceLevel" IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 5`,
  ]);
  const named = (rows: Array<{ name: string; count: bigint }>) => rows.map((row) => ({ name: row.name, count: num(row.count) }));
  const statusCounts = { new: 0, saved: 0, applied: 0, skipped: 0 };
  for (const row of statuses) statusCounts[row.name as keyof typeof statusCounts] = num(row.count);

  let perUser: Array<{ id: string; email: string; name: string; total: number; last7: number; today: number }> | undefined;
  if (isAdmin(actor) && !query.userId) {
    const rows = await prisma.$queryRaw<
      Array<{ id: string; email: string; first: string | null; last: string | null; total: bigint; last7: bigint; today: bigint }>
    >`
      SELECT u.id, u.email, p."firstName" AS first, p."lastName" AS last, count(*) AS total,
        count(*) FILTER (WHERE j."createdAt" >= ${start7}) AS last7,
        count(*) FILTER (WHERE j."createdAt" >= ${startToday}) AS today
      FROM upwork_jobs j JOIN users u ON u.id = j."userId" LEFT JOIN profiles p ON p."userId" = u.id
      WHERE j."deletedAt" IS NULL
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
