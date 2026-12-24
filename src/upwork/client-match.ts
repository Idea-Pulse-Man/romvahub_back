/**
 * "Find same client" on the job page's Client card (2026-12-23, the user: "client can spend money daily, so grow the
 * spend and reviews, find the same review… show the pop up modal… user can select without AI search").
 *
 * `clients.ts` knows a client again by exact keys. This looks for the ones it cannot be sure of, for the user to
 * decide: jobs (and clients whose jobs are gone) with the same past jobs or reviews, or the same join month, place
 * and name, whose numbers only grew ($48K → $56K, 61 → 67 reviews). No AI and no contact service is asked.
 *
 * `useMatch`: the people picked come onto the job with their LinkedIn, emails and phones, and the two clients are one.
 */
import type { Prisma } from '../generated/prisma/client.js';
import { randomBytes } from 'node:crypto';
import { prisma } from '../prisma.js';
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { isRestricted } from './activity.js';
import { keepReviewsOfJob } from './client-reviews.js';
import { joinClients, linkJob } from './clients.js';
import { savedContact } from './contact.service.js';
import { clientNames, domainOf, realCompany, squash, squashCompany } from './contact-text.js';
import { countryCode } from './countries.js';
import { onceEach, peopleJson, peopleOf, personView, samePerson, shownTexts, withJobLock, type UpworkPerson } from './people.js';
import { worthKeeping } from './saved-people.js';
import { english, learnEnglish } from './translate.js';

export const PICKED = 'Taken from the same client’s other job, picked by you.';

const FACTS = {
  id: true,
  title: true,
  clientId: true,
  clientUpworkId: true,
  clientName: true,
  clientNames: true,
  clientCompany: true,
  clientCity: true,
  clientCountry: true,
  clientMemberSince: true,
  clientSpent: true,
  clientReviews: true,
  clientHires: true,
  clientJobsPosted: true,
  clientHours: true,
  createdAt: true,
} as const;
type Facts = Prisma.UpworkJobGetPayload<{ select: typeof FACTS }>;

const TEXTS = { id: true, clientHistory: true, clientReviewText: true, freelancerReviewText: true, people: true, contact: true } as const;
type Texts = Prisma.UpworkJobGetPayload<{ select: typeof TEXTS }>;

// ------------------------------------------------------------------ the numbers

const NUMBERS = ['clientSpent', 'clientReviews', 'clientHires', 'clientJobsPosted', 'clientHours'] as const;
type Numbers = Pick<Facts, (typeof NUMBERS)[number]>;

/**
 * An account's numbers only grow. `no`: one is higher here and another higher there, so these are two accounts.
 * `close`: the same account a short time apart. `grown`: possible, but far apart. `unknown`: they say too little.
 * The spent is compared loosely (5%): one page says "$56K", another $55,751.
 */
export function growth(a: Numbers, b: Numbers): 'close' | 'grown' | 'no' | 'unknown' {
  let up = false;
  let down = false;
  for (const field of NUMBERS) {
    const [x, y] = [a[field], b[field]];
    if (x === null || y === null) continue;
    const slack = field === 'clientSpent' ? Math.max(x, y) * 0.05 : Math.max(1, Math.max(x, y) * 0.01);
    if (Math.abs(x - y) <= slack) continue;
    if (x > y) up = true;
    else down = true;
  }
  if (up && down) return 'no';
  const [spentA, spentB] = [a.clientSpent, b.clientSpent];
  if (spentA === null || spentB === null || Math.min(spentA, spentB) < 500) return 'unknown';
  const near = Math.max(spentA, spentB) <= Math.min(spentA, spentB) * 1.5;
  const [reviewsA, reviewsB] = [a.clientReviews ?? 0, b.clientReviews ?? 0];
  return near && Math.abs(reviewsA - reviewsB) <= Math.max(5, Math.max(reviewsA, reviewsB) * 0.25) ? 'close' : 'grown';
}

// ------------------------------------------------------------------ the reviews

const MONTHS = /([A-Z][a-z]{2} \d{4})\s*[-–]\s*(?:[A-Z][a-z]{2} \d{4}|Present|Now)|^([A-Z][a-z]{2} \d{4})$/;
const NOT_REVIEW = /^(?:To freelancer|From (?:the freelancer|\S)|Billed|Rating|No feedback|Freelancers.{0,2} reviews of|Client.{0,2}s recent history|Jobs? in progress|View more)/i;

/** The client's past jobs (title with its start month) and long reviews in their history, by what they compare as. */
export function pastOf(row: Pick<Texts, 'clientHistory' | 'clientReviewText' | 'freelancerReviewText'>): Map<string, string> {
  const out = new Map<string, string>();
  for (const text of [row.freelancerReviewText, row.clientHistory, row.clientReviewText]) {
    let before = '';
    for (const line of (text ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) {
      const dates = MONTHS.exec(line);
      if (dates) {
        const start = dates[1] ?? dates[2]!;
        // "Logo design · Jun 2026 - Jul 2026" on one line, or the dates under the title.
        const title = line.slice(0, dates.index).replace(/[\s·]+$/, '') || before;
        // "A job" and Jan 2000 stand in for what betaU did not read (`historyOf`).
        if (squash(title).length >= 8 && start !== 'Jan 2000' && !NOT_REVIEW.test(title)) out.set(`j:${squash(title)}/${squash(start)}`, `${title} · ${start}`);
      } else if (!NOT_REVIEW.test(line) && squash(line).length >= 40) {
        // The first 80 letters: a page may cut the rest ("… more").
        out.set(`r:${squash(line).slice(0, 80)}`, line);
      }
      before = line;
    }
  }
  return out;
}

// ------------------------------------------------------------------ same client?

export type Strength = 'sure' | 'likely' | 'possible';
const RANK: Record<Strength, number> = { sure: 0, likely: 1, possible: 2 };

const same = (a: string | null, b: string | null) => Boolean(squash(a) && squash(a) === squash(b));
const differ = (a: string | null, b: string | null) => Boolean(squash(a) && squash(b) && squash(a) !== squash(b));
const country = (text: string | null) => countryCode(text) ?? (squash(text) || null);
const namesOf = (row: Facts) => [...new Set([...clientNames(row), ...(row.clientName ? [row.clientName] : [])])];

/** Another Upwork account, another country or another join month: never the same client. */
function impossible(a: Facts, b: Facts): boolean {
  if (a.clientUpworkId && b.clientUpworkId) return a.clientUpworkId !== b.clientUpworkId;
  const [here, there] = [country(a.clientCountry), country(b.clientCountry)];
  return Boolean(here && there && here !== there) || differ(a.clientMemberSince, b.clientMemberSince);
}

/** How sure two jobs are one client's, and what says so. Null: nothing much does. */
export function compare(a: Facts, b: Facts, shared: string[]): { strength: Strength; why: string[] } | null {
  if (impossible(a, b)) return null;
  const name = namesOf(a).some((one) => namesOf(b).some((other) => samePerson(one, other)));
  const [mine, theirs] = [realCompany(a.clientCompany, a.title), realCompany(b.clientCompany, b.title)];
  const company = Boolean(mine && theirs && squashCompany(mine) === squashCompany(theirs));
  const since = same(a.clientMemberSince, b.clientMemberSince);
  const city = same(a.clientCity, b.clientCity);
  const moved = differ(a.clientCity, b.clientCity);
  const numbers = growth(a, b);
  const known = name || company;
  const account = Boolean(a.clientUpworkId && a.clientUpworkId === b.clientUpworkId) || Boolean(a.clientId && a.clientId === b.clientId);

  let strength: Strength | null = null;
  if (account) strength = 'sure';
  else if (shared.length > 0) strength = since || city || known || shared.length > 1 ? 'sure' : 'likely';
  else if (numbers === 'no') return null;
  else if (since && city && known) strength = 'sure';
  else if (since && known) strength = numbers === 'close' && !moved ? 'likely' : 'possible';
  else if (since && city) strength = numbers === 'close' ? 'likely' : numbers === 'grown' ? 'possible' : null;
  else if (since && !moved && numbers === 'close') strength = 'possible';
  else if (known && city && numbers === 'close') strength = 'possible';
  if (!strength) return null;

  const why = [
    account ? 'Same Upwork client' : null,
    shared.length > 0 ? `${shared.length} same past ${shared.length === 1 ? 'job or review' : 'jobs or reviews'}` : null,
    name ? 'Same name' : null,
    company ? 'Same company' : null,
    since ? `Both joined ${a.clientMemberSince}` : null,
    city ? 'Same city' : null,
    numbers === 'close' ? 'Spent and reviews fit' : numbers === 'grown' ? 'Spent and reviews could have grown' : null,
  ].filter((one): one is string => one !== null);
  return { strength, why };
}

// ------------------------------------------------------------------ the search

/** A client whose jobs were all deleted, as facts: their last numbers are in their `s:` keys (`client-key.ts`). */
function factsOfClient(client: NonNullable<Awaited<ReturnType<typeof prisma.upworkClient.findUnique>>>): Facts {
  const stats = client.keys.filter((key) => key.startsWith('s:')).map((key) => key.split('/').slice(2).map(Number));
  const last = stats.sort((a, b) => (b[0] ?? 0) - (a[0] ?? 0))[0];
  return {
    id: '',
    title: '',
    clientId: client.id,
    clientUpworkId: client.upworkId,
    clientName: client.name,
    clientNames: client.names,
    clientCompany: client.company,
    clientCity: client.city,
    clientCountry: client.country,
    clientMemberSince: client.memberSince,
    clientSpent: last?.[0] ?? null,
    clientHours: last?.[1] || null,
    clientReviews: last?.[2] ?? null,
    clientHires: null,
    clientJobsPosted: null,
    createdAt: client.updatedAt,
  };
}

const digits = (phone: string) => phone.replace(/\D/g, '');
/** Every way to reach a person, to tell what a job does not have yet. */
function reaches(person: UpworkPerson): Set<string> {
  const info = person.contact.info;
  return new Set(
    [
      ...[person.linkedin, info?.linkedin].map((url) => url && `l:${squash(/linkedin\.com\/in\/([^/?#]+)/i.exec(url)?.[1] ?? url)}`),
      ...[info?.email, ...(info?.emails ?? [])].map((email) => email && `e:${email.toLowerCase()}`),
      ...[info?.phone, ...(info?.phones ?? [])].map((phone) => phone && `p:${digits(phone)}`),
    ].filter((one): one is string => Boolean(one)),
  );
}

interface Found {
  id: string;
  clientId: string | null;
  strength: Strength;
  why: string[];
  shared: string[];
  facts: Facts;
  jobs: Facts[];
  people: UpworkPerson[];
  company: string | null;
  website: string | null;
}

const LIGHT = 1_000;
const DEEP = 150;

/** The clients that may be this job's, surest first; `bare`: how many matched with nothing new to take. */
async function search(jobId: string): Promise<{ job: Facts; found: Found[]; bare: number }> {
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId }, select: { ...FACTS, ...TEXTS } });
  const past = pastOf(job);
  const names = namesOf(job).map((one) => one.split(/\s+/)[0]!).filter((one) => one.length >= 2);
  const byName = (field: 'clientName' | 'name') => names.map((one) => ({ [field]: { startsWith: one, mode: 'insensitive' as const } }));

  const jobs = await prisma.upworkJob.findMany({
    where: {
      id: { not: jobId },
      OR: [
        ...(job.clientId ? [{ clientId: job.clientId }] : []),
        ...(job.clientUpworkId ? [{ clientUpworkId: job.clientUpworkId }] : []),
        ...(job.clientMemberSince ? [{ clientMemberSince: job.clientMemberSince }] : []),
        ...byName('clientName'),
      ],
    },
    select: FACTS,
    orderBy: { createdAt: 'desc' },
    take: LIGHT,
  });
  // The nearest first: only so many histories are read.
  const nearness = (one: Facts) =>
    Number(Boolean(job.clientId && one.clientId === job.clientId)) * 8 +
    Number(same(one.clientMemberSince, job.clientMemberSince)) * 2 +
    Number(same(one.clientCity, job.clientCity)) * 2 +
    Number(growth(job, one) === 'close') * 2;
  const near = jobs.filter((one) => !impossible(job, one)).sort((a, b) => nearness(b) - nearness(a)).slice(0, DEEP);
  const texts = new Map((await prisma.upworkJob.findMany({ where: { id: { in: near.map((one) => one.id) } }, select: TEXTS })).map((row) => [row.id, row]));

  const groups = new Map<string, Found>();
  const add = (facts: Facts, shared: string[]) => {
    const said = compare(job, facts, shared);
    if (!said) return;
    const id = facts.clientId ?? `job-${facts.id}`;
    const group = groups.get(id);
    if (!group) {
      groups.set(id, { id, clientId: facts.clientId, ...said, shared, facts, jobs: facts.id ? [facts] : [], people: [], company: null, website: null });
      return;
    }
    if (facts.id) group.jobs.push(facts);
    group.shared = [...new Set([...group.shared, ...shared])];
    // The surest job speaks for the client.
    if (RANK[said.strength] < RANK[group.strength]) Object.assign(group, { ...said, facts });
  };
  for (const one of near) {
    const theirs = pastOf(texts.get(one.id)!);
    add(one, [...past.keys()].filter((key) => theirs.has(key)).map((key) => past.get(key)!));
  }

  const clients = await prisma.upworkClient.findMany({
    where: {
      OR: [
        { id: { in: [...groups.values()].flatMap((group) => group.clientId ?? []) } },
        { jobs: { none: {} }, OR: [...(job.clientMemberSince ? [{ memberSince: job.clientMemberSince }] : []), ...byName('name')] },
      ],
    },
    take: LIGHT,
  });
  for (const client of clients) if (!groups.has(client.id)) add(factsOfClient(client), []);
  const clientOf = new Map(clients.map((client) => [client.id, client]));

  const own = peopleOf(job.people);
  const found: Found[] = [];
  let bare = 0;
  for (const group of groups.values()) {
    const client = group.clientId ? clientOf.get(group.clientId) : undefined;
    const theirs = [...peopleOf(client?.people), ...group.jobs.flatMap((one) => peopleOf(texts.get(one.id)?.people))];
    group.people = onceEach(theirs)
      .filter(worthKeeping)
      .filter((person) => {
        const had = new Set(own.filter((mine) => samePerson(mine.name, person.name)).flatMap((mine) => [...reaches(mine)]));
        return [...reaches(person)].some((one) => !had.has(one));
      });
    const contacts = [savedContact(client?.contact), ...group.jobs.map((one) => savedContact(texts.get(one.id)?.contact))];
    group.company = realCompany(client?.company) ?? group.jobs.map((one) => realCompany(one.clientCompany, one.title)).find(Boolean) ?? null;
    group.website = contacts.map((info) => domainOf(info?.website)).find(Boolean) ?? null;
    if (group.people.length > 0) found.push(group);
    else bare += 1;
  }
  found.sort((a, b) => RANK[a.strength] - RANK[b.strength] || b.shared.length - a.shared.length || b.facts.createdAt.getTime() - a.facts.createdAt.getTime());
  return { job, found: found.slice(0, 20), bare };
}

const shownFacts = (facts: Facts) => ({
  name: english(namesOf(facts)[0] ?? null),
  city: facts.clientCity,
  country: facts.clientCountry,
  memberSince: facts.clientMemberSince,
  spent: facts.clientSpent,
  reviews: facts.clientReviews,
  hires: facts.clientHires,
  jobsPosted: facts.clientJobsPosted,
  hours: facts.clientHours,
});

const RESTRICTED = 'Your account sees only what its own searches found, so other jobs’ contacts are not shown.';

/** What the pop-up shows. `userId`: whose jobs are linked (another user's job is named, not opened). */
export async function clientMatches(userId: string, jobId: string) {
  if (await isRestricted(userId)) return { matches: [], bare: 0, job: null, message: RESTRICTED };
  const { job, found, bare } = await search(jobId);
  const ids = found.flatMap((match) => match.jobs.map((one) => one.id));
  const links = await prisma.upworkJobUser.findMany({ where: { userId, jobId: { in: ids }, deletedAt: null }, select: { id: true, jobId: true } });
  const linkOf = new Map(links.map((link) => [link.jobId, link.id]));
  await learnEnglish(found.flatMap((match) => [match.company, ...namesOf(match.facts), ...match.people.flatMap(shownTexts)]));
  return {
    message: null,
    /** Clients that match but have no LinkedIn, email or phone this job lacks. */
    bare,
    job: shownFacts(job),
    matches: found.map((match) => ({
      id: match.id,
      strength: match.strength,
      why: match.why,
      client: { ...shownFacts(match.facts), company: english(match.company), website: match.website },
      shared: match.shared.slice(0, 5).map((text) => (text.length > 220 ? `${text.slice(0, 220)}…` : text)),
      sharedCount: match.shared.length,
      jobs: match.jobs.slice(0, 5).map((one) => ({ id: linkOf.get(one.id) ?? null, title: one.title, savedAt: one.createdAt.toISOString() })),
      jobCount: match.jobs.length,
      people: match.people.map(personView),
    })),
  };
}

/** The people picked in the pop-up onto the job, and one client from now on. The searches running on the job stop. */
export async function useMatch(userId: string, jobId: string, matchId: string, personIds: string[]): Promise<void> {
  if (await isRestricted(userId)) throw new BadRequestError(RESTRICTED);
  const match = (await search(jobId)).found.find((one) => one.id === matchId);
  if (!match) throw new NotFoundError('This client is no longer a match. Search again.');
  const picked = match.people.filter((person) => personIds.includes(person.id));
  if (picked.length === 0) throw new NotFoundError('This person is no longer there. Search again.');

  // What was asked for is here: no AI or service goes on looking for it.
  const { stopSearch } = await import('./ai-tasks.js');
  const before = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
  await stopSearch(jobId, 'linkedin', null);
  await stopSearch(jobId, 'contact', null);
  for (const person of peopleOf(before.people)) if (person.contact.status === 'finding') await stopSearch(jobId, 'contact', person.id);

  if (match.clientId) await joinClients(jobId, match.clientId);
  const now = new Date();
  await withJobLock(jobId, async (tx, job) => {
    const own = peopleOf(job.people);
    const given = picked.map((person) => ({ ...person, id: randomBytes(6).toString('base64url'), right: false, addedAt: now.toISOString() }));
    const reached = new Set(given.flatMap((person) => [...reaches(person)]));
    const people = onceEach([...own, ...given]).map((person) =>
      [...reaches(person)].some((one) => reached.has(one))
        ? { ...person, contact: { ...person.contact, status: 'found' as const, message: PICKED, at: now.toISOString(), by: null } }
        : person,
    );
    const isGiven = (person: UpworkPerson) => [...reaches(person)].some((one) => reached.has(one));
    const rank = (person: UpworkPerson) => (person.right ? 0 : isGiven(person) ? 1 : person.role === 'poster' ? 2 : 3);
    people.sort((a, b) => rank(a) - rank(b));
    await tx.upworkJob.update({
      where: { id: jobId },
      data: { people: peopleJson(people.slice(0, 10)), linkedinStatus: 'found', linkedinMessage: PICKED, linkedinBy: null, linkedinAt: now },
    });
  });
  // The client's name, company, city and own contact, where the job has none.
  const row = await linkJob(await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } }));
  // A match that was one job without a client record: the same client now.
  if (!match.clientId && row.clientId) {
    await prisma.upworkJob.updateMany({ where: { id: { in: match.jobs.map((one) => one.id) }, clientId: null }, data: { clientId: row.clientId } });
    for (const one of match.jobs) await keepReviewsOfJob(one.id);
  }
}
