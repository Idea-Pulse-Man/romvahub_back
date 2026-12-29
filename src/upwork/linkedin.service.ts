/**
 * Find people (was "Find LinkedIn"): who the job's client is, and the person
 * who posted it and the owner, CEO or co-founder of their company, with their
 * LinkedIn, email and phone (`questions.ts`). Up to 5 people an AI suggests,
 * each "strong" or "possible" with a reason; the user picks one on romva.
 *
 * Three steps (UPWORK-QUICK-FIND-PLAN.md):
 * 1. Without AI (`findWithoutAi`): the poster's name betaU's rules read on the
 *    job page, and the people on the client's own website (its about and team
 *    pages), with the company's own email, phone and LinkedIn page.
 * 2. The quick find (`quickFind`), on its own for each saved job: the user's
 *    quick-find AI (Gemini unless they chose another, or "off") at the light
 *    level: a fast model, a normal search. betaU 1.5.0+ asks it BEFORE it saves
 *    (`quickFindQuestion`: the job title, description, the client's box and
 *    numbers, and their reviews), and sends the job once, with the answer: the
 *    poster's name, company and city it found fill what the rules missed.
 *    With an API key (or an older betaU) romva asks after the save, as before.
 *    Found nobody: the status says so; the user searches again with Find people
 *    (deep, with the client's reviews kept on the job). Never by itself.
 * 3. "Find people" clicked on romva: the user's AI at the deep level.
 *
 * The quick find and Find people are two methods (`methods.ts`): each asks its
 * own AI, in a window of the user's own browser (betaU, `ai-tasks.ts`) unless
 * the user put an API key on that method; then romva asks it here. A key that
 * fails is reported with "Use a new tab instead" and on Telegram; it never
 * switches by itself. People found (or nobody) for another job of the same
 * client are used again at no cost, from the client's record (`clients.ts`,
 * kept for good) or, for jobs older than it, another job of the last 90 days;
 * the client is never searched again by itself. The job is shared: its users see the
 * same people. What the AI found that betaU's rules missed goes to the study
 * log (`study.ts`).
 */
import { randomUUID } from 'node:crypto';
import { BadRequestError, ConflictError, NotFoundError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AI_KEY_SERVICE, AI_NAMES, AiError, AiKeyError, askWithWebSearch, type AiSite, type SearchLevel } from '../ai/web-search/index.js';
import { clientKey } from './client-key.js';
import { factsOf, lookupOf, resolveLookup, savedContact, searchEnded, uncheckedOf, type Started } from './contact.service.js';
import { clientNames, domainOf, EMPTY_CONTACT, isRemoved, realCompany, squash, squashCompany, withAll, type UpworkContact } from './contact-text.js';
import { readWebsite } from './contact-sources.js';
import { mergeCards, addPeople, byText, isRunning, jobWritten, knownAs, peopleJson, peopleOf, sameProfile, samePerson, searchView, withJobLock, type SearchStatus, type UpworkPerson } from './people.js';
import { isRestricted, newValues, recordSearch, viaOfBy, type Values } from './activity.js';
import { notePeopleEnd } from './work-log.js';
import { FOUND_BEFORE, NOBODY_BEFORE, clientOfInput, clientRetyped, fillFromClient, findClient, sameAccount } from './clients.js';
import { problemOfAiError, problemOfReason, reportProblem, reportWorks } from './problems.js';
import {
  FIX_QUESTION,
  hasAnything,
  baseFacts,
  linkedinQuestion,
  parseLinkedinAnswer,
  retryQuestion,
  type FoundProfile,
  type JobFacts,
  type PeopleAnswer,
  type PersonRole,
  type QuickFindContext,
} from './questions.js';
import { notAName } from './not-a-name.js';
import { afterUse } from './service-keys.js';
import { recordStudy } from './study.js';
import { onRouteKeys, routeFor, type Route } from './methods.js';
import type { WindowPick } from './ai-models.js';
import { jobHooks, type SavedExtra } from './upwork.service.js';
import type { UpworkJobInput } from './upwork.schemas.js';

const REUSE_MS = 90 * 86_400_000;

type JobRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkJob.findUnique>>>;

export const linkedinView = (job: Pick<JobRow, 'linkedinStatus' | 'linkedinMessage' | 'linkedinAt' | 'linkedinBy'>) =>
  searchView({ status: job.linkedinStatus, message: job.linkedinMessage, at: job.linkedinAt, by: job.linkedinBy });

export interface LinkedinTarget {
  jobId: string;
  at: string;
}

/** Marks Find LinkedIn started, unless one runs already. */
export async function claimLinkedin(jobId: string, by: string): Promise<LinkedinTarget | null> {
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
  if (isRunning({ status: job.linkedinStatus, message: job.linkedinMessage, at: job.linkedinAt, by: job.linkedinBy })) return null;
  const at = new Date();
  const { count } = await prisma.upworkJob.updateMany({
    where: { id: jobId, linkedinStatus: job.linkedinStatus, linkedinAt: job.linkedinAt },
    data: { linkedinStatus: 'finding', linkedinMessage: null, linkedinAt: at, linkedinBy: by },
  });
  return count === 1 ? { jobId, at: at.toISOString() } : null;
}

/** Ends Find LinkedIn, when it is still this search's turn. `userId`: whose failed search it was, for their work log. */
export async function endLinkedin(target: LinkedinTarget, outcome: { status: SearchStatus; message: string | null; by: string }, userId: string | null = null) {
  const { count } = await prisma.upworkJob.updateMany({
    where: { id: target.jobId, linkedinStatus: 'finding', linkedinAt: new Date(target.at) },
    data: { linkedinStatus: outcome.status, linkedinMessage: outcome.message, linkedinBy: outcome.by, linkedinAt: new Date() },
  });
  if (count === 1) await jobWritten(target.jobId);
  if (count === 1 && userId) await notePeopleEnd(userId, target.jobId, { ...outcome, startedAt: target.at });
  return count === 1;
}

const asJson = (contact: UpworkContact) => withAll(contact) as unknown as Prisma.InputJsonObject;

/** The job's own words, where a right name or company must stand (or a page must show it). */
const wordsOf = (job: JobRow) => [job.title, job.description, job.clientReviewText, job.freelancerReviewText, job.clientHistory].filter(Boolean).join('\n');

/**
 * The company a clicked Find people found in place of one a program read ("IC", 12-23): only when the AI says the old
 * one is wrong, nobody typed it, and the new one has its own site or LinkedIn page or stands in the job's words.
 */
function rightCompany(job: JobRow, answer: PeopleAnswer): string | null {
  const { client } = answer;
  const company = realCompany(client.company, job.title);
  if (!client.companyWrong || !company || !uncheckedOf(job).includes('company')) return null;
  if (squashCompany(company) === squashCompany(job.clientCompany) || isRemoved(company, job.clientNotCompany)) return null;
  return client.website || client.companyLinkedin || squash(wordsOf(job)).includes(squashCompany(company)) ? company.slice(0, 100) : null;
}

/** The same for the client's name: it must stand in the reviews or the description, and not as one of the freelancers. */
function rightName(job: JobRow, answer: PeopleAnswer): string | null {
  const { client } = answer;
  const name = client.posterName?.slice(0, 50).trim();
  if (!client.nameWrong || !name || notAName(name) || !uncheckedOf(job).includes('name')) return null;
  if (squash(name) === squash(job.clientName)) return null;
  const first = name.split(/\s+/)[0]!.toLowerCase();
  const freelancers = /^[^\S\n]*(?:To freelancer:|From)[^\S\n]+(\S+).*$/gim;
  const text = wordsOf(job);
  // The lines that only name a freelancer ("To freelancer: Maria N.", "From Maria N. · Rating 5") say nothing of the client.
  const said = text.replace(freelancers, '').toLowerCase().split(/[^\p{L}\p{M}'’-]+/u);
  if ([...text.matchAll(freelancers)].some((match) => match[1]!.toLowerCase() === first)) return null;
  return said.includes(first) ? name : null;
}

/**
 * Who the client is, as the AI worked it out, onto the job's own contact: only what is empty, marked "not checked".
 * `wrong`: the company found to be another one's; its details give way to the right one's.
 */
function clientOnto(contact: UpworkContact | null, answer: PeopleAnswer, foundBy: string, wrong: string | null = null): UpworkContact | null {
  const client = answer.client;
  const next: UpworkContact = contact ? { ...contact, sources: [...contact.sources] } : { ...EMPTY_CONTACT, sources: [] };
  const before = JSON.stringify(next);
  if (wrong && next.mode !== 'manual' && next.company && squashCompany(next.company) === squashCompany(wrong)) {
    Object.assign(next, { company: null, website: null, companyLinkedin: null, companyEmail: null, companyPhone: null });
  }
  next.company ??= client.company;
  next.website ??= client.website;
  next.companyLinkedin ??= client.companyLinkedin;
  next.companyEmail ??= client.companyEmail;
  next.companyPhone ??= client.companyPhone;
  withAll(next, { emails: client.companyEmails, phones: client.companyPhones });
  if (JSON.stringify(next) === before) return null;
  const source = `${foundBy} (not checked)`;
  if (!next.sources.includes(source)) next.sources.push(source);
  return next;
}

/**
 * "Base info only" (2026-12-28): the AI was not told the company the job shows. When it found another one, its people
 * stay as suggestions (each with their own company), but that company's website, email and phone do not go under this one.
 */
function withoutOtherCompany(answer: PeopleAnswer, known: { company: string | null; domain: string | null }): PeopleAnswer {
  const { client } = answer;
  if (!known.company && !known.domain) return answer;
  if (client.company && known.company && squashCompany(client.company) === squashCompany(known.company)) return answer;
  if (client.website && known.domain && domainOf(client.website) === known.domain) return answer;
  return {
    ...answer,
    client: { ...client, company: null, website: null, companyLinkedin: null, companyEmail: null, companyPhone: null, companyEmails: [], companyPhones: [] },
  };
}

/** The people and the client an AI found, added to the job's (under its lock). Returns where it stands. */
export async function applyPeople(
  target: LinkedinTarget,
  answer: PeopleAnswer | null,
  site: AiSite,
  by: string,
  userId: string | null = null,
  { base = false } = {},
): Promise<SearchStatus> {
  if (!answer) {
    const ended = await endLinkedin(target, { status: 'failed', message: `${AI_NAMES[site]}’s answer was not the JSON asked for. Try again.`, by });
    if (ended && userId) await recordSearch({ userId, kind: 'people', service: site, services: [site], jobId: target.jobId, status: 'failed', via: viaOfBy(by), message: 'The answer was not the JSON asked for.', startedAt: target.at });
    return 'failed';
  }
  const found = answer.people;
  /** What goes on the job of who the client is. */
  let used = answer;
  // What this search brought (the activity log, and what a restricted user sees: `activity.ts`).
  let brought: { people: string[]; values: Values } | null = null;
  const status = await withJobLock(target.jobId, async (tx, job): Promise<SearchStatus | null> => {
    if (job.linkedinStatus !== 'finding' || job.linkedinAt?.toISOString() !== target.at) return null;
    // Only the client's name and place to go on (no company, no website): whoever the AI found is "possible". What the
    // job shows only: a website an AI found before is not the client's word (2026-12-16).
    const right = rightCompany(job, answer);
    const { domain, company } = resolveLookup({ ...lookupOf(job), found: null, ...(right ? { company: right } : {}) });
    if (base) used = withoutOtherCompany(answer, { company, domain });
    // An email at another company's domain than the person's or the job's is one of their more emails (2026-12-16).
    const people = addPeople(peopleOf(job.people), found, AI_NAMES[site], { guess: !domain && !company, at: { companies: [company], domains: [domain] } });
    const status: SearchStatus = people.length > 0 ? 'found' : 'not_found';
    const contact = job.contactStatus === 'finding' ? null : clientOnto(savedContact(job.contact), used, AI_NAMES[site], right ? job.clientCompany : null);
    // Only what this answer added to the job's contact (not what someone found before).
    const ofClient = newValues(contact, savedContact(job.contact));
    brought = {
      people: people.filter((person) => found.some((one) => sameProfile(person, one))).map((person) => person.id),
      values: {
        emails: [...found.flatMap((one) => [one.email, ...(one.moreEmails ?? [])]), ...ofClient.emails].filter((v): v is string => Boolean(v)),
        phones: [...found.flatMap((one) => [one.phone, ...(one.morePhones ?? [])]), ...ofClient.phones].filter((v): v is string => Boolean(v)),
        linkedins: [...found.map((one) => one.linkedin), ...ofClient.linkedins].filter((v): v is string => Boolean(v)),
      },
    };
    const reach = contact && Boolean(contact.companyEmail || contact.companyPhone || contact.companyLinkedin || contact.email || contact.phone || contact.linkedin);
    await tx.upworkJob.update({
      where: { id: target.jobId },
      data: {
        people: peopleJson(people),
        linkedinStatus: status,
        linkedinMessage: status === 'found' ? null : 'No strong match was found.',
        linkedinBy: by,
        linkedinAt: new Date(),
        clientKey: job.clientKey || clientKey(job),
        ...(contact
          ? {
              contact: asJson(contact),
              ...(reach && job.contactStatus !== 'found' ? { contactStatus: 'found', contactAt: new Date(), contactBy: site, contactMessage: null } : {}),
            }
          : {}),
      },
    });
    return found.length > 0 ? 'found' : 'not_found';
  });
  if (status === null) return 'failed';
  if (userId && brought) {
    const { people, values } = brought as { people: string[]; values: Values };
    await recordSearch({ userId, kind: 'people', service: site, services: [site], jobId: target.jobId, status, people, values, via: viaOfBy(by), startedAt: target.at });
  }
  const job = await prisma.upworkJob.findUnique({ where: { id: target.jobId } });
  if (job) {
    await recordStudy(job, answer, AI_NAMES[site], userId);
    await fillFromAnswer(job, used);
  }
  return status;
}

/**
 * The poster's name, company, city and country the AI found, onto the job where
 * betaU's rules found nothing (after the study log compared the two). A value
 * the rules found is changed only by a clicked Find people that shows it is wrong
 * (`rightCompany`, `rightName`); one a user typed never is.
 */
async function fillFromAnswer(job: JobRow, answer: PeopleAnswer): Promise<void> {
  const client = answer.client;
  const poster = client.posterName?.slice(0, 50) || null;
  const data: { clientName?: string; clientNames?: string[]; clientCompany?: string; clientCity?: string; clientCountry?: string } = {};
  const name = rightName(job, answer);
  if (name) {
    data.clientName = name;
    data.clientNames = [name, ...job.clientNames.filter((one) => one !== job.clientName && !samePerson(one, name))].slice(0, 3);
  } else if (!job.clientName && poster) {
    data.clientName = poster;
    if (job.clientNames.length === 0) data.clientNames = [poster];
  }
  // Not the job's title or "Individual": an AI may give those as the company.
  const company = realCompany(client.company, job.title);
  // Nor the one the user removed on the Client card: the AI often finds the same wrong one again.
  if (!realCompany(job.clientCompany, job.title) && company && !isRemoved(company, job.clientNotCompany)) data.clientCompany = company.slice(0, 100);
  const right = rightCompany(job, answer);
  if (right) data.clientCompany = right;
  if (!job.clientCity && client.city) data.clientCity = client.city.slice(0, 100);
  if (!job.clientCountry && client.country) data.clientCountry = client.country.slice(0, 100);
  if (Object.keys(data).length === 0) return;
  // An AI's word, kept as such: the next clicked search may correct it (`uncheckedOf`).
  const facts = (job.rulesFacts ?? {}) as Prisma.InputJsonObject;
  const byAi = {
    ...((facts['byAi'] ?? {}) as Prisma.InputJsonObject),
    ...(data.clientName ? { clientName: data.clientName } : {}),
    ...(data.clientCompany ? { clientCompany: data.clientCompany } : {}),
  };
  await prisma.upworkJob.update({
    where: { id: job.id },
    data: { ...data, rulesFacts: { ...facts, byAi }, clientKey: job.clientKey || clientKey({ ...job, ...data }) },
  });
  // A wrong one replaced: the client's record and their other jobs take the right one, and the wrong key goes.
  if (name || right) await clientRetyped(job, job.id);
  // The client keeps the name, company and city found (`clients.ts`).
  await jobWritten(job.id);
}

// ------------------------------------------------------------------ step 1: without AI

/** "Founder & CEO" → ceo. */
export function roleOfTitle(title: string | null | undefined): PersonRole | null {
  const t = (title ?? '').toLowerCase();
  if (/\bco-?\s?founder\b/.test(t)) return 'cofounder';
  if (/\bceo\b|chief executive/.test(t)) return 'ceo';
  if (/\bfounder\b/.test(t)) return 'founder';
  if (/\bowner\b|\bproprietor\b/.test(t)) return 'owner';
  return null;
}

type PosterJob = { url: string; title: string; clientCompany: string | null; clientCity: string | null; clientCountry: string | null };

/** One of the client's people from the job page, as a person of the job. */
function posterProfile(job: PosterJob, name: string): FoundProfile {
  return {
    name,
    title: null,
    role: 'poster',
    company: realCompany(job.clientCompany, job.title),
    location: [job.clientCity, job.clientCountry].filter(Boolean).join(', ') || null,
    linkedin: null,
    email: null,
    phone: null,
    match: 'strong',
    reason: 'Posted this job (from the job page)',
    source: job.url,
  };
}

/** The id of the job's person `name` (one of the client's people), added when not there yet (removed by hand, say). */
export async function posterPerson(jobId: string, name: string): Promise<string> {
  return withJobLock(jobId, async (tx, job) => {
    // Under a name of a card merged into theirs too ("Cresi" on Michael Cresci's).
    const same = (person: UpworkPerson) => samePerson(person.name, name) || knownAs(person, name);
    const before = peopleOf(job.people);
    const there = before.find(same);
    if (there) return there.id;
    const people = addPeople(before, [posterProfile(job, name)], 'Job page');
    await tx.upworkJob.update({ where: { id: jobId }, data: { people: peopleJson(people) } });
    return people.find(same)!.id;
  });
}

/**
 * The people known without AI: the poster's name from the job page (betaU's
 * rules), and the people on the client's own website with the company's own
 * email, phone and LinkedIn page. The website is read once per job.
 */
export async function findWithoutAi(jobId: string): Promise<void> {
  const job = await prisma.upworkJob.findUnique({ where: { id: jobId } });
  if (!job) return;
  const found: FoundProfile[] = [];
  // Every person the reviews name (an account of two, or changed hands), newest first.
  for (const poster of clientNames(job)) found.push(posterProfile(job, poster));

  const before = savedContact(job.contact);
  const { domain } = resolveLookup(lookupOf(job));
  let website: Awaited<ReturnType<typeof readWebsite>> | null = null;
  if (domain && !before?.sources.includes('Website')) {
    website = await readWebsite(domain).catch(() => null);
    for (const person of website?.people ?? []) {
      const role = roleOfTitle(person.title);
      found.push({
        name: person.name,
        title: person.title,
        role,
        company: website?.companyName ?? realCompany(job.clientCompany, job.title),
        location: null,
        linkedin: person.linkedin,
        email: person.email,
        phone: null,
        match: role ? 'strong' : 'possible',
        reason: `On the company’s website (${domain})`,
        source: `https://${domain}`,
      });
    }
  }
  if (found.length === 0 && !website) return;

  await withJobLock(jobId, async (tx, row) => {
    const people = addPeople(peopleOf(row.people), found.filter((p) => p.role === 'poster'), 'Job page');
    const all = addPeople(people, found.filter((p) => p.role !== 'poster'), 'Website');
    let contact = savedContact(row.contact);
    if (website && row.contactStatus !== 'finding') {
      const next: UpworkContact = contact ? { ...contact, sources: [...contact.sources] } : { ...EMPTY_CONTACT, sources: [] };
      next.company ??= website.companyName;
      next.website ??= domain ? `https://${domain}` : null;
      next.companyEmail ??= website.emails[0] ?? null;
      next.companyPhone ??= website.phones[0] ?? null;
      next.companyLinkedin ??= website.companyLinkedin;
      // Every email and phone on the website, 5 each at most.
      withAll(next, { emails: website.emails, phones: website.phones });
      if (!next.sources.includes('Website')) next.sources.push('Website');
      contact = next;
    }
    const reach = contact && Boolean(contact.companyEmail || contact.companyPhone || contact.companyLinkedin);
    await tx.upworkJob.update({
      where: { id: jobId },
      data: {
        people: peopleJson(all),
        ...(contact && website ? { contact: asJson(contact) } : {}),
        ...(reach && !row.contactStatus ? { contactStatus: 'found', contactAt: new Date(), contactBy: 'website' } : {}),
      },
    });
  });
}

/**
 * What the client's record has (`clients.ts`: people found, or nobody, for another job of
 * theirs, kept for good): onto the job, at no cost. True: nothing more to do.
 */
async function fromClient(job: JobRow): Promise<boolean> {
  const client = (job.clientId ? await prisma.upworkClient.findUnique({ where: { id: job.clientId } }) : null) ?? (await findClient(job.clientUpworkId, job.clientKey || clientKey(job), job));
  if (!client || (client.peopleStatus !== 'found' && client.peopleStatus !== 'not_found')) return false;
  return withJobLock(job.id, async (tx, row) => {
    if (isRunning({ status: row.linkedinStatus, message: row.linkedinMessage, at: row.linkedinAt, by: row.linkedinBy })) return true;
    const fill = fillFromClient({ ...row, linkedinStatus: null }, client);
    if (fill.people === undefined) return false;
    await tx.upworkJob.update({ where: { id: job.id }, data: { ...fill, clientId: client.id } });
    return true;
  });
}

/** People found for another job of this client: copied, at no cost. True: nothing more to do. */
async function reuse(job: JobRow): Promise<boolean> {
  if (await fromClient(job)) return true;
  const key = job.clientKey || clientKey(job);
  if (!key) return false;
  const other = await prisma.upworkJob.findFirst({
    where: {
      clientKey: key,
      linkedinStatus: 'found',
      linkedinAt: { gt: new Date(Date.now() - REUSE_MS) },
      id: { not: job.id },
      ...sameAccount(job.clientUpworkId),
    },
    orderBy: { linkedinAt: 'desc' },
    select: { people: true, linkedinBy: true },
  });
  const people = peopleOf(other?.people);
  if (people.length === 0) return false;
  return withJobLock(job.id, async (tx, row) => {
    // Another user's search runs: it is waited for.
    if (isRunning({ status: row.linkedinStatus, message: row.linkedinMessage, at: row.linkedinAt, by: row.linkedinBy })) return true;
    await tx.upworkJob.update({
      where: { id: job.id },
      data: {
        people: peopleJson(people.map((person) => ({ ...person, right: false }))),
        linkedinStatus: 'found',
        linkedinMessage: 'Found for another job of this client.',
        linkedinBy: other?.linkedinBy ?? null,
        linkedinAt: new Date(),
        clientKey: key,
      },
    });
    return true;
  });
}

export interface StartLinkedinInput {
  ai?: AiSite | null;
  via?: 'api' | 'tab' | null;
  /** Search again, though people were found for another job of this client. */
  again?: boolean;
  /** "Base info only" ticked: the job, the reviews, the place and the industry; no name, company or website (`baseFacts`). */
  base?: boolean;
  /** The key to use this one time (`keys/key-access.ts`); left out: the user's choice. */
  keyId?: string | null;
  /** `light`: the quick find. Left out: `deep` (a search started on romva). */
  level?: SearchLevel;
  /** The quick find, started by itself after a save: waits in betaU's queue, and needs no click. */
  auto?: boolean;
  /** What betaU read on the page for the question (the client's box, their reviews). */
  context?: QuickFindContext | null;
  /** Worked out already (the quick find): how this run asks. */
  route?: Route;
}

/**
 * Find people's question with the key the route names (a second turn when the
 * answer was not the JSON asked for), with the method's model and effort; the
 * run is counted on the key, and the key's use and the AI working are noted.
 * Throws AiKeyError / AiError as the AI's API does.
 */
async function askApi(userId: string, route: Route & { key: NonNullable<Route['key']> }, question: string): Promise<{ answer: string; found: PeopleAnswer | null }> {
  const { site: ai, level, api } = route;
  // The route's key, else (no credits, too many requests, refused) its owner's next ones.
  const { answer, found } = await onRouteKeys(route, userId, async (key) => {
    let answer = await askWithWebSearch(ai, key.key, [{ role: 'user', text: question }], level, api);
    let found = parseLinkedinAnswer(answer);
    if (!found) {
      answer = await askWithWebSearch(
        ai,
        key.key,
        [
          { role: 'user', text: question },
          { role: 'assistant', text: answer },
          { role: 'user', text: FIX_QUESTION },
        ],
        level,
        api,
      );
      found = parseLinkedinAnswer(answer);
    }
    return { answer, found };
  });
  afterUse(route.key, AI_KEY_SERVICE[ai], userId);
  await reportWorks(userId, ai);
  return { answer, found };
}

const withKey = (route: Route): route is Route & { key: NonNullable<Route['key']> } => route.key !== null;

/** Starts Find people for the job (`jobId`: the shared job) by `userId`. Returns at once. */
export async function startLinkedin(userId: string, jobId: string, input: StartLinkedinInput): Promise<Started> {
  const level: SearchLevel = input.level ?? 'deep';
  // Two methods with their own AI and key: the quick find (light, after a save) and Find people (clicked).
  const route =
    input.route ?? (await routeFor(userId, level === 'light' ? 'quickFind' : 'findPeople', { site: input.ai ?? null, via: input.via ?? null, keyId: input.keyId ?? null }));
  if (!route) throw new BadRequestError('The quick find is off on My profile.');
  const ai = route.site;
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
  // Find people clicked by the user: their own notes on the job go with it (what they found by hand).
  const notes = level === 'light' || input.auto ? null : ((await prisma.upworkJobUser.findFirst({ where: { userId, jobId }, select: { notes: true } }))?.notes ?? null);
  const known = factsOf(job, input.context ?? null);
  const facts = input.base ? baseFacts(known) : { ...known, notes, fresh: level !== 'light' && !input.auto };
  const via = route.via;

  if (!hasAnything(facts)) {
    await prisma.upworkJob.update({
      where: { id: jobId },
      data: { linkedinStatus: 'need_info', linkedinMessage: 'The job tells nothing about its client to look for.', linkedinAt: new Date() },
    });
    return { task: null, done: Promise.resolve() };
  }

  // A restricted user never gets another job's people for free: they are someone else's find (2026-12-21).
  if (!input.again && (await isRestricted(userId))) input = { ...input, again: true };
  // Found for another job of this client: free. Only on the first search: "Search again" asks anew.
  if (!input.again && (job.linkedinMessage === FOUND_BEFORE || job.linkedinMessage === NOBODY_BEFORE)) return { task: null, done: Promise.resolve() };
  if (!input.again && peopleOf(job.people).every((person) => person.foundBy === 'Job page' || person.foundBy === 'Website') && (await reuse(job))) {
    return { task: null, done: Promise.resolve() };
  }

  if (via === 'tab') {
    const { startTabSearch } = await import('./ai-tasks.js');
    return startTabSearch(userId, jobId, { kind: 'linkedin', site: ai, personId: null, level, auto: input.auto === true, context: input.context ?? null, notes, base: input.base });
  }

  const target = await claimLinkedin(jobId, byText(ai, 'api'));
  if (!target) return { task: null, done: Promise.resolve() };
  const question = linkedinQuestion(facts);
  const done = (async () => {
    if (!withKey(route)) {
      await endLinkedin(target, { status: 'failed', message: `No ${AI_NAMES[ai]} API key on My profile.`, by: byText(ai, 'key') }, userId);
      return;
    }
    try {
      const { found } = await askApi(userId, route, question);
      const status = await applyPeople(target, found, ai, byText(ai, 'api'), userId, { base: input.base });
      if (!input.auto) await searchEnded(userId, jobId, 'linkedin', status);
    } catch (error) {
      // The key that failed last (`onRouteKeys` noted it).
      const keyFailed = error instanceof AiKeyError;
      const problem = problemOfAiError(error);
      if (problem) await reportProblem(userId, problem, ai);
      if (!keyFailed && !(error instanceof AiError)) logger.error({ err: error, jobId }, 'Find people failed');
      const message = error instanceof AiKeyError || error instanceof AiError ? error.message : 'The search failed. Try again.';
      await endLinkedin(target, { status: 'failed', message, by: byText(ai, keyFailed ? 'key' : 'api') }, userId);
    }
  })().catch((error: unknown) => logger.error({ err: error, jobId }, 'Find people could not be saved'));
  return { task: null, done };
}

/** Quick finds waiting for betaU per user at most: a watch that saves many jobs does not pile up windows. */
const MAX_QUEUED = 10;

/** The facts of a job betaU has read but not saved yet, for its question. */
function factsOfInput(job: UpworkJobInput): JobFacts {
  const description = job.description ?? '';
  const { domain, company } = resolveLookup({
    name: job.clientName ?? null,
    company: realCompany(job.clientCompany, job.title),
    website: null,
    city: job.clientCity ?? null,
    country: job.clientCountry ?? null,
    description,
  });
  return {
    title: job.title,
    description,
    name: job.clientName ?? null,
    city: job.clientCity ?? null,
    country: job.clientCountry ?? null,
    company,
    website: domain,
    industry: job.clientIndustry ?? null,
    companySize: job.clientCompanySize ?? null,
    memberSince: job.clientMemberSince ?? null,
    paymentVerified: job.clientPaymentVerified ?? null,
    rating: job.clientRating ?? null,
    reviewsCount: job.clientReviews ?? null,
    totalSpent: job.clientSpent ?? null,
    hires: job.clientHires ?? null,
    jobsPosted: job.clientJobsPosted ?? null,
    hireRate: job.clientHireRate ?? null,
    avgHourlyPaid: job.clientAvgHourly ?? null,
    hoursPaid: job.clientHours ?? null,
    about: job.context?.about ?? null,
    reviews: job.context?.reviews ?? null,
  };
}

export interface QuickFindAsk {
  site: AiSite;
  level: SearchLevel;
  question: string;
  /** For a new chat when the first answer was not the JSON asked for. */
  retry: string;
  /** What betaU picks in the AI's page (betaU 1.5.2+): the user's choice for the quick find. */
  choice: WindowPick;
}

/**
 * The quick find's backup (My profile → AI per method, 2026-12-08): the AI betaU
 * gives a job to while the quick find's own AI is busy with another job in its
 * window (or could not answer it). Another AI's window, with the same question,
 * or a key romva asks with (`POST /quick-find/run` with `backup`).
 */
export type QuickFindBackup = { site: AiSite; via: 'window'; level: SearchLevel; choice: WindowPick } | { site: AiSite; via: 'key' };

/**
 * betaU 1.5.0+, before it saves a job: the question for the user's quick-find AI
 * in betaU's window, or null with why romva asks nothing now — `off` (no quick
 * find), `searched` (this shared job was searched already), `known` (people
 * found for another job of this client: copied after the save, free), `nobody`
 * (this client was searched before and nobody was found: betaU 2.3.0+ skips a
 * watch's job that names nobody, else saves it without asking), `key`
 * (romva asks with the user's API key after the save), `nothing` (no client to
 * look for). With the window, the backup when the user set one (betaU 2.1.0+).
 */
export async function quickFindQuestion(
  userId: string,
  job: UpworkJobInput,
): Promise<{ ask: QuickFindAsk | null; why: string | null; backup?: QuickFindBackup }> {
  noteAsked(userId, job.upworkId);
  const plan = await quickFindPlan(userId, job);
  if (plan.why) return { ask: null, why: plan.why };
  const { route, question } = plan;
  const backup = await backupOf(userId, route);
  return { ask: { site: route.site, level: 'light', question, retry: retryQuestion(question), choice: route.window }, why: null, ...(backup ? { backup } : {}) };
}

/** The backup for a job the quick find's own AI asks in betaU's window; null: none set, or the same window (one lane). */
async function backupOf(userId: string, main: Route): Promise<QuickFindBackup | null> {
  const route = await routeFor(userId, 'quickFindBackup');
  if (!route) return null;
  if (route.via === 'api' && withKey(route)) return { site: route.site, via: 'key' };
  if (route.site === main.site) return null;
  return { site: route.site, via: 'window', level: 'light', choice: route.window };
}

/**
 * The jobs each user's betaU asked romva about before a save (the question, or a run with a key), for an
 * hour (PLAN.md §3 A.2): "nobody found" (`POST /quick-find/nobody`) counts only for one of them, so a
 * token can't mark any client it likes as searched for everybody. In memory: after a restart, a skip
 * that comes in is simply not noted.
 */
const asked = new Map<string, number>();
const ASKED_MS = 60 * 60_000;

export function noteAsked(userId: string, upworkId: string): void {
  const now = Date.now();
  if (asked.size > 20_000) for (const [key, at] of asked) if (now - at > ASKED_MS) asked.delete(key);
  asked.set(`${userId} ${upworkId}`, now);
}

/** This user's betaU asked romva about this job in the last hour. */
export function askedAbout(userId: string, upworkId: string): boolean {
  const at = asked.get(`${userId} ${upworkId}`);
  return at !== undefined && Date.now() - at <= ASKED_MS;
}

type QuickFindPlan =
  | { why: 'off' | 'searched' | 'nothing' | 'known' | 'nobody' }
  | { why: 'key'; route: Route & { key: NonNullable<Route['key']> }; question: string }
  | { why: null; route: Route; question: string };

/**
 * What the quick find of a job betaU has read (not saved yet) needs: nothing
 * (`why`), romva with the key the user put on the quick find, or betaU's window.
 */
async function quickFindPlan(userId: string, job: UpworkJobInput): Promise<QuickFindPlan> {
  const route = await routeFor(userId, 'quickFind');
  if (!route) return { why: 'off' };
  const row = await prisma.upworkJob.findUnique({ where: { upworkId: job.upworkId }, select: { linkedinStatus: true } });
  if (row?.linkedinStatus) return { why: 'searched' };
  // A client searched before, for another job of theirs (`clients.ts`): never asked about again by itself.
  const client = await clientOfInput(job);
  if (client?.peopleStatus === 'found') return { why: 'known' };
  if (client?.peopleStatus === 'not_found') return { why: 'nobody' };
  const facts = factsOfInput(job);
  if (!hasAnything(facts)) return { why: 'nothing' };
  const key = clientKey({
    description: facts.description,
    clientCompany: job.clientCompany ?? null,
    title: job.title ?? null,
    clientName: job.clientName ?? null,
    clientCity: job.clientCity ?? null,
    clientCountry: job.clientCountry ?? null,
    clientMemberSince: job.clientMemberSince ?? null,
  });
  if (key) {
    const other = await prisma.upworkJob.findFirst({
      where: { clientKey: key, linkedinStatus: 'found', linkedinAt: { gt: new Date(Date.now() - REUSE_MS) }, upworkId: { not: job.upworkId }, ...sameAccount(job.clientUpworkId) },
      select: { id: true },
    });
    if (other) return { why: 'known' };
  }
  const question = linkedinQuestion(facts);
  if (route.via === 'api' && withKey(route)) return { why: 'key', route, question };
  return { why: null, route, question };
}

/**
 * The quick find with the user's API key BEFORE the save (betaU 1.6.7+), so a
 * watch's job that the AI found nothing about is never sent: romva starts the
 * search and answers at once with its id; betaU asks `quickFindRun` every few
 * seconds (a request of an extension's worker may not wait 30 s), then saves
 * the job once with the answer (`quickFind.via: 'api'`) or skips it. Kept in
 * memory 15 minutes: after a restart betaU saves the job and romva searches then.
 */
interface QuickFindRun {
  userId: string;
  site: AiSite;
  at: number;
  answer?: string;
  failed?: string;
}
const runs = new Map<string, QuickFindRun>();
const RUN_KEEP_MS = 15 * 60_000;
/** Searches running at once per user at most (a watch opens up to 5 tabs); more: saved, romva searches after. */
const MAX_RUNS = 10;

export async function startQuickFindRun(
  userId: string,
  job: UpworkJobInput,
  { backup = false }: { backup?: boolean } = {},
): Promise<{ run: { id: string; site: AiSite } | null; why: string | null }> {
  const now = Date.now();
  for (const [id, run] of runs) if (now - run.at > RUN_KEEP_MS) runs.delete(id);
  noteAsked(userId, job.upworkId);
  let plan = await quickFindPlan(userId, job);
  if (backup) {
    // betaU 2.1.0: the quick find's own AI (in betaU's window) is busy: the backup's key asks.
    if (plan.why !== null) return { run: null, why: plan.why };
    const route = await routeFor(userId, 'quickFindBackup');
    if (!route || route.via !== 'api' || !withKey(route)) return { run: null, why: 'window' };
    plan = { why: 'key', route, question: plan.question };
  }
  if (plan.why !== 'key') return { run: null, why: plan.why ?? 'window' };
  const running = [...runs.values()].filter((run) => run.userId === userId && run.answer === undefined && run.failed === undefined).length;
  if (running >= MAX_RUNS) return { run: null, why: 'busy' };
  const id = randomUUID();
  const site = plan.route.site;
  const run: QuickFindRun = { userId, site, at: now };
  runs.set(id, run);
  void (async () => {
    try {
      run.answer = (await askApi(userId, plan.route, plan.question)).answer;
    } catch (error) {
      const problem = problemOfAiError(error);
      if (problem) await reportProblem(userId, problem, site);
      const known = error instanceof AiKeyError || error instanceof AiError;
      if (!known) logger.error({ err: error }, 'Upwork: the quick find with a key failed');
      run.failed = known ? error.message : 'The search failed.';
    }
  })().catch(() => undefined);
  return { run: { id, site }, why: null };
}

/** A run of `startQuickFindRun`: still searching, or its answer / why it has none; null: unknown (or another user's). */
export function quickFindRun(userId: string, id: string): { status: 'running' | 'done'; site: AiSite; answer?: string; failed?: string } | null {
  const run = runs.get(id);
  if (!run || run.userId !== userId) return null;
  if (run.answer === undefined && run.failed === undefined) return { status: 'running', site: run.site };
  // Kept until it is 15 minutes old: a reply betaU did not get is asked for again.
  return run.answer !== undefined ? { status: 'done', site: run.site, answer: run.answer } : { status: 'done', site: run.site, failed: run.failed };
}

/** One line for the job, without links. */
const shortReason = (reason: string) => reason.replace(/\s+/g, ' ').replace(/https?:\/\/\S+/gi, '(link)').trim().slice(0, 300);

/** The answer betaU got before it saved the job (or why it has none): the job's quick find, asked nothing more. */
async function fromBetaU(userId: string, jobId: string, given: NonNullable<SavedExtra['quickFind']>): Promise<void> {
  const site = given.site;
  // `api`: romva asked with the user's key before the save (startQuickFindRun), which noted the key's use and problems.
  const api = given.via === 'api';
  const by = byText(site, api ? 'api' : 'tab');
  const target = await claimLinkedin(jobId, by);
  if (!target) return;
  if (!given.answer?.trim()) {
    const reason = shortReason(given.failed || '') || `betaU could not ask ${AI_NAMES[site]}.`;
    // Signed out, a "verify you are human" check, or a limit: the user's Telegram (once until it works again).
    const problem = api ? null : problemOfReason(reason);
    if (problem === 'signout' || problem === 'verify human' || problem === 'limited') await reportProblem(userId, problem, site);
    await endLinkedin(target, { status: 'failed', message: reason, by }, userId);
    return;
  }
  await applyPeople(target, parseLinkedinAnswer(given.answer), site, by, userId);
  if (!api) await reportWorks(userId, site);
}

/**
 * The quick find for a job `userId` just saved: the people known without AI,
 * then — when nobody searched this shared job before — the answer betaU sent
 * with the job, else the user's quick-find AI at the light level. Never throws
 * (it runs after the save has answered).
 */
export async function quickFind(userId: string, jobId: string, extra: SavedExtra | null = null): Promise<Started> {
  try {
    await findWithoutAi(jobId);
    const row = await prisma.upworkJob.findUnique({ where: { id: jobId } });
    if (!row || row.linkedinStatus) return { task: null, done: Promise.resolve() };
    // The client's record (`clients.ts`): found or nobody before, for another job of theirs — no AI.
    if (await fromClient(row)) return { task: null, done: Promise.resolve() };
    if (extra?.quickFind) return { task: null, done: fromBetaU(userId, jobId, extra.quickFind) };
    // Another job of this client is being searched now: its find comes here when it ends (`clients.ts`).
    if (row.clientId) {
      const running = await prisma.upworkJob.findFirst({ where: { clientId: row.clientId, id: { not: jobId }, linkedinStatus: 'finding' }, select: { id: true } });
      if (running) return { task: null, done: Promise.resolve() };
    }
    // The quick find's own AI: in betaU's window, unless the user put a key on the quick find.
    const route = await routeFor(userId, 'quickFind');
    if (!route) return { task: null, done: Promise.resolve() };
    if (route.via === 'tab') {
      const queued = await prisma.upworkAiTask.count({ where: { userId, auto: true, status: 'waiting' } });
      if (queued >= MAX_QUEUED) return { task: null, done: Promise.resolve() };
    }
    return await startLinkedin(userId, jobId, { level: 'light', auto: true, route, context: extra?.context ?? null });
  } catch (error) {
    logger.warn({ jobId, why: error instanceof Error ? error.message : String(error) }, 'Upwork: the quick find did not run');
    return { task: null, done: Promise.resolve() };
  }
}

/** Each user's quick finds run one after another: a watch's batch does not ask an AI many times at once. */
const queues = new Map<string, Promise<unknown>>();

function queueQuickFind(userId: string, jobIds: string[], extras: Record<string, SavedExtra> = {}) {
  let chain = queues.get(userId) ?? Promise.resolve();
  for (const jobId of jobIds) {
    chain = chain.then(async () => (await quickFind(userId, jobId, extras[jobId] ?? null)).done).catch(() => undefined);
  }
  const end = chain.finally(() => {
    if (queues.get(userId) === end) queues.delete(userId);
  });
  queues.set(userId, end);
}

/** Turns the quick find on: each job a user saves gets one (the server; tests call `quickFind` themselves). */
export function startQuickFind(): void {
  jobHooks.saved = (userId, jobIds, extras) => queueQuickFind(userId, jobIds, extras);
}

// ------------------------------------------------------------------ the people

/** "Right person": one person of the job (marking another unmarks the first). */
export async function markPerson(jobId: string, personId: string, right: boolean): Promise<void> {
  await withJobLock(jobId, async (tx, job) => {
    const people = peopleOf(job.people);
    if (!people.some((p) => p.id === personId)) throw new NotFoundError('No such person on this job.');
    for (const person of people) person.right = person.id === personId ? right : right ? false : person.right;
    await tx.upworkJob.update({ where: { id: jobId }, data: { people: peopleJson(people) } });
  });
}

/** "Merge": the card `withId` goes into `personId`'s; the copies users keep of it (Person cards) go too. */
export async function mergePerson(jobId: string, personId: string, withId: string): Promise<void> {
  await withJobLock(jobId, async (tx, job) => {
    const people = peopleOf(job.people);
    if (people.some((p) => (p.id === personId || p.id === withId) && isRunning(p.contact))) {
      throw new ConflictError('A search is running on one of the two cards. Wait for it, or press Stop.');
    }
    const merged = mergeCards(people, personId, withId);
    if (!merged) throw new NotFoundError('No such person on this job.');
    await tx.upworkJob.update({ where: { id: jobId }, data: { people: peopleJson(merged) } });
    await tx.upworkSavedPerson.deleteMany({ where: { jobId, personId: withId } });
  });
}

export async function removePerson(jobId: string, personId: string): Promise<void> {
  await withJobLock(jobId, async (tx, job) => {
    const people = peopleOf(job.people);
    if (!people.some((p) => p.id === personId)) throw new NotFoundError('No such person on this job.');
    const left = people.filter((p) => p.id !== personId);
    await tx.upworkJob.update({
      where: { id: jobId },
      data: {
        people: peopleJson(left),
        ...(left.length === 0 && job.linkedinStatus === 'found' ? { linkedinStatus: 'not_found', linkedinMessage: 'Everyone suggested was removed.' } : {}),
      },
    });
  });
}
