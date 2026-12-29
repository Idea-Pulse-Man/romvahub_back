/**
 * Find contact info: the phone, email and LinkedIn of one person Find LinkedIn
 * suggested, or — with no person chosen — of the client who posted the job, or
 * the CEO, co-founder or owner of their company (the job's own contact).
 *
 * 1. The client's own website is read first: it is free. (For a person, only
 *    when it was not read for the job before; what it says about the company
 *    goes to the job's contact.)
 * 2. Then only the service the user chose runs, with the user's own key:
 *    Hunter (email), Tavily (LinkedIn), Icypeas (CEO or founder, then email),
 *    Prospeo (mobile and email), SignalHire (email and phone), or an AI (`ai-tasks.ts` when in a new tab). A
 *    service that has nothing to look with, or nothing to add, does not run, so
 *    no credit is spent.
 * 3. New values fill empty ones and say where they came from. What was typed
 *    by hand is never overwritten.
 *
 * A job is shared by its users: what is found shows for all of them. A contact
 * found for another job of the same client in the last 90 days is used again
 * at no cost. Searches run in the background; the job says where they stand.
 */
import { Prisma } from '../generated/prisma/client.js';
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import {
  AI_KEY_SERVICE,
  AI_NAMES,
  AiError,
  AiKeyError,
  askWithWebSearch,
  type AiSite,
} from '../ai/web-search/index.js';
import {
  EMPTY_CONTACT,
  FREE_MAIL,
  otherCompanyEmail,
  companyByDomain,
  companyForms,
  domainName,
  domainOf,
  emailsIn,
  isGenericEmail,
  isSharedHost,
  withoutFamous,
  linkedinUrl,
  namedLike,
  ownWebsite,
  realCompany,
  rootDomain,
  samePhone,
  splitTitle,
  squash,
  squashCompany,
  titleRank,
  withAll,
  type EmailContext,
  type UpworkContact,
} from './contact-text.js';
import {
  fitsName,
  isFullName,
  nameForms,
  nameFromLinkedin,
  nameParts,
  nearFirstName,
  sameFirstName,
  sameName,
  shortFormOf,
  wholeName,
} from './person-name.js';
import {
  SourceError,
  hunterCompany,
  hunterEmail,
  icypeasEmail,
  icypeasProfile,
  icypeasPeople,
  prospeoCompanies,
  prospeoPerson,
  prospeoPlaces,
  prospeoSearch,
  readWebsite,
  contactoutPeople,
  contactoutPerson,
  signalhirePerson,
  signalhireSearch,
  webSearch,
  type FoundPerson,
  type ProspeoExtra,
  type ProspeoLead,
  type ProspeoPlace,
  type ProspeoPlaceName,
  type ContactoutExtra,
  type ContactoutLead,
  type SignalhireExtra,
  type SignalhireLead,
} from './contact-sources.js';
import { clientKey } from './client-key.js';
import { sameAccount } from './clients.js';
import { countryCode, hasStates, placeOfText, stateName } from './countries.js';
import {
  GUESS_REASON,
  NO_CONTACT,
  byText,
  isRunning,
  jobWritten,
  peopleJson,
  peopleOf,
  samePerson,
  searchView,
  withJobLock,
  type SearchStatus,
  type UpworkPerson,
} from './people.js';
import { problemOfAiError, problemOfService, reportProblem, reportWorks } from './problems.js';
import { FIX_QUESTION, contactQuestion, onlyNameAndPlace, parseContactAnswer, type FoundDetails, type JobFacts, type PersonFacts, type QuickFindContext, type Unchecked } from './questions.js';
import { SERVICE_NAMES, afterUse, keyProblem, type ContactService } from './service-keys.js';
import { onRouteKeys, routeFor, type Route } from './methods.js';
import { keyFailedOver, keysToTry, type ResolvedKey } from '../keys/key-access.js';
import { isAiSite, upworkChoices, type SearchService } from './upwork-settings.js';
import type { SaveContactInput } from './upwork.schemas.js';
import { emptyOwn, isRestricted, mergeContact, newValues, ownFinds, recordSearch, seenContact, serviceOfBy, valuesOf, viaOfBy } from './activity.js';

/** The same client's contact, found for another job, is used again for this long. */
const REUSE_MS = 90 * 86_400_000;

interface ContactRow {
  contactStatus: string | null;
  contact: Prisma.JsonValue;
  contactMessage: string | null;
  contactAt: Date | null;
  contactBy: string | null;
}

export const savedContact = (value: Prisma.JsonValue | UpworkContact | null | undefined): UpworkContact | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? withoutFamous(
        withAll({ ...EMPTY_CONTACT, ...(value as unknown as Partial<UpworkContact>), emails: [], phones: [] }, {
          emails: (value as { emails?: unknown }).emails,
          phones: (value as { phones?: unknown }).phones,
        }),
      )
    : null;

/** The job's own contact as the API sends it. `none`: never looked for. */
export function contactView(row: ContactRow) {
  return {
    ...searchView({ status: row.contactStatus, message: row.contactMessage, at: row.contactAt, by: row.contactBy }),
    info: savedContact(row.contact),
  };
}

export const reachable = (c: UpworkContact | null) =>
  Boolean(c && (c.email || c.phone || c.linkedin || c.companyEmail || c.companyPhone || c.companyLinkedin));

const asJson = (contact: UpworkContact) => withAll(contact) as unknown as Prisma.InputJsonObject;

// ------------------------------------------------------------------ what is looked for

export interface Lookup {
  name: string | null;
  company: string | null;
  website: string | null;
  city: string | null;
  country: string | null;
  description: string;
  /** Upwork's company size: "Mid-sized company (10-99 people)", "2 people". */
  size?: string | null;
  /** The website found before (an AI's, a service's): used when none is typed in or written in the job. */
  found?: string | null;
}

/** Where a search looks: a company's website, its name, and its LinkedIn page when known. */
export interface Where {
  domain: string | null;
  company: string | null;
  linkedin?: string | null;
}

// The names' rules are in `person-name.ts` (2026-12-16); said here too for the code that read them from here.
export { fitsName, isFullName, nameForms, sameFirstName, sameName, shortFormOf } from './person-name.js';

/**
 * What is looked for: the website and company, typed in or read from the description, else the website found
 * before (an AI's Find people, a service: 2026-12-16; it was never given to Prospeo or Icypeas before).
 */
export function resolveLookup(input: Lookup) {
  const typed = domainOf(input.website);
  const found = domainOf(input.found);
  const domain =
    (typed && !isSharedHost(typed) ? typed : null) ?? ownWebsite(input.description, input.company) ?? (found && !isSharedHost(found) ? found : null);
  const company = input.company || (domain ? companyByDomain(input.description, domain) : null);
  return { domain, company };
}

type JobRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkJob.findUnique>>>;

/** The job, with a company or website typed in by hand on its contact, and the website found before. */
export function lookupOf(job: JobRow): Lookup {
  const typed = savedContact(job.contact);
  const manual = typed?.mode === 'manual' ? typed : null;
  return {
    name: manual?.name ?? job.clientName,
    company: manual?.company ?? realCompany(job.clientCompany, job.title),
    // Typed on the Client card (12-21): "" = the user emptied it, so the website found before is not used either.
    website: manual?.website ?? (job.clientWebsite || null),
    found: manual || job.clientWebsite === '' ? null : (typed?.website ?? null),
    city: job.clientCity,
    country: job.clientCountry,
    description: job.description,
    size: job.clientCompanySize,
  };
}

/**
 * Which of the client's name, company and website nobody checked: read from the page by the rules, or found by an
 * AI (`rulesFacts`, `byAi`). What a user typed is not in it: that is never replaced by a search.
 */
export function uncheckedOf(job: Pick<JobRow, 'rulesFacts' | 'clientName' | 'clientCompany' | 'clientWebsite' | 'contact'>): Unchecked[] {
  const contact = savedContact(job.contact);
  if (contact?.mode === 'manual') return [];
  type Facts = { clientName?: string | null; clientCompany?: string | null };
  const facts = (job.rulesFacts ?? {}) as Facts & { byAi?: Facts };
  const read = (key: keyof Facts) => Boolean(job[key]) && (facts[key] === job[key] || facts.byAi?.[key] === job[key]);
  return [
    ...(read('clientName') ? (['name'] as const) : []),
    ...(read('clientCompany') ? (['company'] as const) : []),
    ...(!job.clientWebsite && contact?.website ? (['website'] as const) : []),
  ];
}

/** What a question to an AI says about the job (`questions.ts`). */
export function factsOf(job: JobRow, context: QuickFindContext | null = null): JobFacts {
  const lookup = lookupOf(job);
  const { domain, company } = resolveLookup(lookup);
  return {
    title: job.title,
    description: job.description,
    name: lookup.name,
    city: job.clientCity,
    country: job.clientCountry,
    company,
    notCompany: job.clientNotCompany,
    website: domain,
    industry: job.clientIndustry,
    companySize: job.clientCompanySize,
    memberSince: job.clientMemberSince,
    paymentVerified: job.clientPaymentVerified,
    rating: job.clientRating,
    reviewsCount: job.clientReviews,
    totalSpent: job.clientSpent,
    hires: job.clientHires,
    jobsPosted: job.clientJobsPosted,
    hireRate: job.clientHireRate,
    avgHourlyPaid: job.clientAvgHourly,
    hoursPaid: job.clientHours,
    // What betaU sent with this save, else what it read when the job was saved before.
    about: context?.about ?? job.clientAbout ?? null,
    // Some saves kept the freelancers' reviews or the history only: they name the client just as well.
    reviews: context?.reviews ?? (job.clientReviewText || job.freelancerReviewText || job.clientHistory || null),
    // The website only when it is the one found before (one written in the job is the client's word).
    unchecked: uncheckedOf(job).filter((one) => (one === 'website' ? domain && !resolveLookup({ ...lookup, found: null }).domain : one === 'company' ? company : lookup.name)),
  };
}

/** "Jane Doe - Founder & CEO - Acme | LinkedIn" → the name, and the rest. */
function linkedinTitle(title: string) {
  const [name = '', ...rest] = title.replace(/\s*[|–-]\s*LinkedIn.*$/i, '').split(/\s+[-–—|]\s+/);
  return { name: name.replace(/,.*$/, '').trim(), rest: rest.join(' - ').trim() };
}

/** The job poster (by their name), else whoever is nearest the top. With a full name, only that person will do. */
function best<T extends { name: string; title: string | null }>(people: T[], wanted: string | null): T | undefined {
  const isWanted = (p: T) => (isFullName(wanted) ? sameName(p.name, wanted) : Boolean(wanted) && sameFirstName(p.name, wanted));
  return people
    .map((p) => ({ p, score: (isWanted(p) ? 10 : 0) + titleRank(p.title) }))
    .filter((r) => r.score >= (isFullName(wanted) ? 10 : 1))
    .sort((a, b) => b.score - a.score)[0]?.p;
}

// ------------------------------------------------------------------ one search

interface Search {
  /** The services asked so far (the activity log: `activity.ts`). */
  asked?: string[];
  /** Who is looked for: a person Find LinkedIn suggested, or (null) the job's poster, CEO or founder. */
  person: UpworkPerson | null;
  lookup: Lookup;
  /** What was found before (the job's own contact, or the person's). */
  contact: UpworkContact;
  problems: string[];
  /** A service ran (its credits are read again after). */
  used: boolean;
  /** The key the chosen service uses now (its owner's credits are spent). */
  key: ResolvedKey | null;
  /** The owner's next keys of the service: each takes over when the one before fails (no credits, too many requests, refused). */
  backups: ResolvedKey[];
  /** Keys that failed in this search and were replaced by the next one. */
  replaced: string[];
  /** The key was refused, or its credits are gone (Telegram was told). */
  keyFailed?: boolean;
  /** Why the service found nothing (shown with "not found"). */
  note?: string;
  /**
   * The job's company, when the card's own company is another one and is asked first (2026-12-16: John Foley of
   * Recharged was asked for at the job's Grace Auto Sales only). Null: one company only.
   */
  also: Where | null;
  /** A service found an email in this search (the next service of the chain is not asked then). */
  emailBy?: string | null;
  /** The person's company websites a service told (Prospeo's record at their company): for the next service. */
  learned: string[];
}

function add(contact: UpworkContact, source: string) {
  if (!contact.sources.includes(source)) contact.sources.push(source);
}

/** The email shown was found by a contact service, the website or by hand, not only "not checked" from an AI. */
export function serviceEmail(c: UpworkContact | null | undefined): boolean {
  if (!c?.email) return false;
  if (c.emailBy) return !c.emailBy.includes('(not checked)');
  // Saved before 2026-12-16: any source that is not an AI's.
  return c.sources.some((source) => !source.includes('(not checked)'));
}

/** The email is a service's, and not only a possible match's ("Possible match: … It may be another person."). */
const settledEmail = (c: UpworkContact) => serviceEmail(c) && !c.warning?.startsWith('Possible match');

/**
 * A person found, or (the same person) what is still missing. Another person's details are not taken.
 * Every email and phone found is kept (5 each). `newest`: what this service found becomes the
 * email and phone shown (Prospeo: a phone comes with its email), the ones known before stay in the lists.
 */
function take(search: Search, person: Partial<FoundPerson> & { name: string }, source: string, newest = false, samePerson = false) {
  const c = search.contact;
  // `samePerson`: found by the person's own LinkedIn, so it is them whatever the name says. A short name of the
  // same person ("Markos" for "Markos Pappas", found at their company) is them too.
  const same = !c.name || sameName(c.name, person.name) || shortFormOf(c.name, person.name) || squash(c.name) === squash(person.name);
  if (!samePerson && !same) return false;
  const before = { email: c.email, phone: c.phone };
  if (!c.name || (same && shortFormOf(c.name, person.name))) c.name = person.name;
  c.title ??= person.title ?? null;
  if (newest) {
    c.email = person.email ?? c.email;
    c.phone = person.phone ?? c.phone;
  } else {
    // A service's email is shown before an AI's "not checked" one (that stays in the list, 2026-12-16).
    c.email = c.email && serviceEmail(c) ? c.email : (person.email ?? c.email);
    c.phone ??= person.phone ?? null;
  }
  c.linkedin ??= person.linkedin ?? null;
  withAll(c, { emails: [before.email, person.email], phones: [before.phone, person.phone] });
  if (person.email) {
    search.emailBy = source;
    if (c.email?.toLowerCase() === person.email.toLowerCase()) c.emailBy = source;
  }
  add(c, source);
  return true;
}

/**
 * One call to a source; `work` is given the key in use. A key problem (no
 * credits, too many requests, refused) with another key of the owner left:
 * the next key takes over and the call is made again on it (the failed key
 * goes to the end of the owner's order: `keyFailedOver`).
 */
async function attempt<T>(search: Search, userId: string, service: ContactService | null, work: (key: string) => Promise<T>): Promise<T | null> {
  for (;;) {
    try {
      if (service) search.used = true;
      return await work(search.key?.key ?? '');
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      if (error.keyProblem && service && search.key && search.backups.length) {
        await keyFailedOver(search.key.id, error.message);
        search.replaced.push(`····${search.key.last4}`);
        search.key = search.backups.shift()!;
        continue;
      }
      if (!search.problems.includes(error.message)) search.problems.push(error.message);
      if (error.keyProblem && service && search.key) {
        await keyProblem(search.key, error.message);
        search.keyFailed = true;
        await reportProblem(userId, problemOfService(error.message), service);
      }
      return null;
    }
  }
}

/** The client's website: the company's own email, phone and LinkedIn page, and a person at the top. */
async function websiteStep(search: Search, userId: string, domain: string) {
  const site = await attempt(search, userId, null, () => readWebsite(domain));
  if (!site) return null;
  const c = search.contact;
  if (!search.person) {
    const person = best(site.people, search.lookup.name);
    if (person) take(search, person, 'Website');
  }
  const own = [...new Set([...emailsIn(search.lookup.description), ...site.emails])].filter((address) => {
    const at = address.split('@')[1]!;
    return at === domain || at.endsWith(`.${domain}`) || isSharedHost(at);
  });
  c.companyEmail ??= own.find(isGenericEmail) ?? own.find((address) => address !== c.email) ?? null;
  c.companyPhone ??= site.phones[0] ?? null;
  c.companyLinkedin ??= site.companyLinkedin;
  // The company's other emails and phones on its website, kept too (5 each at most).
  if (!search.person) withAll(c, { emails: own, phones: site.phones });
  if (!search.person && (c.companyEmail || c.companyPhone || c.companyLinkedin)) add(c, 'Website');
  return site;
}

/** Tavily: LinkedIn, from what the search results say. */
async function tavilyStep(search: Search, userId: string, where: { domain: string | null; company: string | null }) {
  const c = search.contact;
  const place = [search.lookup.city, search.lookup.country].filter(Boolean).join(' ');
  const query = c.name ? `${c.name} ${where.company ?? place}` : `${where.company} ${search.lookup.name ?? ''} founder CEO owner ${place}`;
  const results = (await attempt(search, userId, 'tavily', (key) => webSearch(key, query, ['linkedin.com']))) ?? [];
  const at = squashCompany(where.company);
  const near = squash(search.lookup.city || search.lookup.country);
  const people = results.flatMap((r) => {
    const linkedin = linkedinUrl(r.url, 'in');
    const { name, rest } = linkedinTitle(r.title);
    if (!linkedin || !isFullName(name)) return [];
    // The profile has to name the company; without one, the place.
    const needed = at.length >= 3 ? at : near;
    if (!needed || !squash(`${r.title} ${r.text}`).includes(needed)) return [];
    return [{ name, title: titleRank(rest) > 0 ? rest.slice(0, 100) : null, linkedin }];
  });
  const person = c.name ? people.find((p) => sameName(p.name, c.name!)) : best(people, search.lookup.name);
  if (person) {
    take(search, person, 'Tavily');
    if (!where.domain) c.sure = false;
  }
  if (!search.person && !c.companyLinkedin && at.length >= 3) {
    const page = results.find((r) => linkedinUrl(r.url, 'company') && squashCompany(linkedinTitle(r.title).name) === at);
    if (page) {
      c.companyLinkedin = linkedinUrl(page.url, 'company');
      add(c, 'Tavily');
    }
  }
}

/**
 * Prospeo's companies for a person (names, websites) include the job's company:
 * the same website, or the same name, one within the other ("Sterling Consulting"
 * in "Sterling Consulting Group").
 */
export function worksAt(employers: string[], where: { domain: string | null; company: string | null }): boolean {
  // Each name the company goes by ("Miestro, Inc. / Apps Built With AI": Miestro, and Apps Built With AI).
  const names = [squashCompany(where.company), ...companyForms(where.company).map(squashCompany)];
  const wanted = [...new Set([...names, where.domain ? domainName(where.domain) : ''])].filter((w) => w.length >= 3);
  return employers.some((employer) => {
    const site = /\s/.test(employer.trim()) ? null : domainOf(employer);
    if (site && where.domain && (site === where.domain || domainName(site) === domainName(where.domain))) return true;
    const names = [squashCompany(employer), ...(site ? [domainName(site)] : [])].filter((n) => n.length >= 3);
    return names.some((n) => wanted.some((w) => n === w || (n.length >= 4 && w.includes(n)) || (w.length >= 4 && n.includes(w))));
  });
}

/** Why a service has nothing to look with (no credit is spent then), or null. */
function missing(service: ContactService, search: Search, where: { domain: string | null; company: string | null }): string | null {
  const c = search.contact;
  const name = search.person?.name ?? c.name ?? search.lookup.name;
  if (service === 'prospeo') {
    // Their LinkedIn is all Prospeo needs; else the full name, or the role ("Founder"), at the company; else the full name near the client's city.
    if (c.linkedin || where.domain || where.company) return null;
    return wholeName(name) && search.lookup.city ? null : 'Prospeo needs the person’s LinkedIn, or the company or its website (or their full name and the client’s city).';
  }
  if (service === 'signalhire') {
    // Their LinkedIn is all SignalHire needs; else its people search at the company.
    if (c.linkedin) return null;
    return where.domain || where.company ? null : 'SignalHire needs the person’s LinkedIn, or the company or its website.';
  }
  if (service === 'contactout') {
    // As SignalHire: their LinkedIn alone, else the full name (or the top) at the company.
    if (c.linkedin) return null;
    return where.domain || where.company ? null : 'ContactOut needs the person’s LinkedIn, or the company or its website.';
  }
  if (service === 'tavily') return where.company || isFullName(name) ? null : 'Tavily needs the client’s company or a full name.';
  // Icypeas reads a LinkedIn alone (user, 2026-12-09): who it is and where they work, then their email there.
  if (service === 'icypeas' && c.linkedin) return null;
  return where.domain || where.company ? null : `${SERVICE_NAMES[service]} needs the client’s company or website. Add it with the pencil.`;
}

/**
 * Nothing for the service to add: it is not paid for. Prospeo always runs again when asked: it may
 * find another email or phone (all are kept), and the same person again within 90 days is free.
 */
function nothingToAdd(service: ContactService, c: UpworkContact): boolean {
  // An AI's email ("not checked") is no reason to skip a service: it may find the real one, or check it (2026-12-16).
  const email = settledEmail(c);
  if (service === 'hunter') return email;
  if (service === 'tavily') return Boolean(c.linkedin);
  if (service === 'prospeo') return false;
  if (service === 'signalhire' || service === 'contactout') return Boolean(email && c.phone && c.linkedin);
  return Boolean(email && c.linkedin);
}

/** The company's website from a record at it (Prospeo's company domain): for the next service of the chain. */
function learn(search: Search, employers: string[]) {
  for (const employer of employers) {
    const site = /\s/.test(employer.trim()) ? null : domainOf(employer);
    if (site && !isSharedHost(site) && !search.learned.includes(rootDomain(site))) search.learned.push(rootDomain(site));
  }
}

/** An email's host is the company's (the one asked, or the job's): its website, or named like it ("worldoneintl.com"). */
const hostAt = (search: Search, host: string, where: Where) =>
  atEither(search, [host], where) || namedLike(host, where.company) || Boolean(search.also && namedLike(host, search.also.company));

/** A host of the person's email at another company: never taken as their company's website later (`siteOfEmails`). */
function awayHost(c: UpworkContact, host: string) {
  const root = rootDomain(host);
  if (!(c.elsewhere ?? []).includes(root)) c.elsewhere = [...(c.elsewhere ?? []), root].slice(-10);
}

/** The full name a card's own LinkedIn's address spells, when it fits the card's (first) name: "Eliza" → "Elizabeth Earley". */
function spelledName(linkedin: string | null, cardName: string | null | undefined): string | null {
  const spelled = nameFromLinkedin(linkedin);
  return spelled && (!cardName || sameFirstName(spelled, cardName)) ? spelled : null;
}

/** Their employers include the company looked at first, or the other one (`Search.also`). */
const atEither = (search: Search, employers: string[], where: Where) =>
  worksAt(employers, where) || Boolean(search.also && worksAt(employers, search.also));

// ------------------------------------------------------------------ Prospeo: places and other records

/** "USA", "GBR" (Upwork's three letters), "UK" and "United Kingdom": one country each (`countries.ts`). */
const countryKey = (country: string | null | undefined) => countryCode(country) ?? squash(country);

/** A place in words: "Sykesville, Maryland, United States". */
export const placeText = (place: ProspeoPlace | null | undefined) =>
  [...new Set([place?.city, place?.state, place?.country].filter((part): part is string => Boolean(part)))].join(', ');

const hasPlace = (place: ProspeoPlace | null | undefined): place is ProspeoPlace => Boolean(place && (place.city || place.state || place.country));

/** How near two places are: 3 the same city, 2 the same state, 1 the same country, 0 not known, -1 another country. */
export function nearness(a: ProspeoPlace, b: ProspeoPlace): number {
  const [x, y] = [countryKey(a.country), countryKey(b.country)];
  if (x && y && x !== y) return -1;
  if (a.city && b.city && squash(a.city) === squash(b.city)) return 3;
  if (a.state && b.state && squash(a.state) === squash(b.state)) return 2;
  return x && y ? 1 : 0;
}

/** A place the person is known to be near, and what says so ("the client on Upwork", "Factual Minds"). */
interface Near {
  place: ProspeoPlace;
  label: string;
}

interface Nearest {
  level: number;
  /** The lead's place that is near: where they live, or where their company is. */
  own: ProspeoPlace | null;
  mine: 'person' | 'company';
  other: Near | null;
}

/** How near a lead is (where they live, or where their company is) to the nearest of the places. */
function leadNear(lead: ProspeoLead, near: Near[]): Nearest {
  let best: Nearest = { level: 0, own: null, mine: 'person', other: null };
  let seen = false;
  for (const [mine, own] of [['person', lead.place], ['company', lead.companyPlace]] as const) {
    if (!hasPlace(own)) continue;
    for (const other of near) {
      const level = nearness(own, other.place);
      if (!seen || level > best.level) best = { level, own, mine, other };
      seen = true;
    }
  }
  return best;
}

/** Upwork's company size ("Mid-sized company (10-99 people)", "2 people"): 'big' from 100 people up, 'mid' above 25, else (or not said) 'small'. */
export function sizeClass(size: string | null | undefined): 'big' | 'mid' | 'small' {
  const text = size ?? '';
  if (/\b(large|enterprise)\b/i.test(text)) return 'big';
  const most = Math.max(0, ...(text.replace(/,/g, '').match(/\d+/g) ?? []).map(Number));
  return most >= 100 ? 'big' : most > 25 ? 'mid' : 'small';
}

const bareUrl = (url: string | null | undefined) => (url ?? '').toLowerCase().replace(/\/+$/, '');

/** The last name's last word, squashed ("silva" of "Isabelle Da Silva"). */
const lastKey = (name: string | null | undefined) => squash(nameParts(name).last?.split(/\s+/).at(-1));

/**
 * A LinkedIn's record that may be someone else's (nothing ties it to the job): another surname than the
 * person's ("Isabelle Fps" for "Isabelle Da Silva"), or in another country than the client and the card.
 * Null: nothing against it.
 */
function linkedinDoubt(record: FoundPerson & ProspeoExtra, wanted: string | null, search: Search): string | null {
  const why: string[] = [];
  if (wholeName(wanted) && wholeName(record.name) && !sameName(record.name, wanted) && lastKey(record.name) !== lastKey(wanted)) {
    why.push(`another name than ${wanted}`);
  }
  const place = record.place;
  const clientCountry = search.lookup.country;
  // Where their card says they are, when it says another country than the client's (2026-12-16: Gary Spencer's card is
  // in Portsmouth, UK; Prospeo's record of the LinkedIn an AI gave is in Portsmouth, New Hampshire, like the client).
  const cardCountry = placeOfText(search.person?.location ?? null, clientCountry)?.country ?? null;
  const differs = (country: string) => nearness(place ?? { city: null, state: null, country: null }, { city: null, state: null, country }) < 0;
  const asClient = !cardCountry || countryKey(cardCountry) === countryKey(clientCountry);
  if (place?.country && asClient && clientCountry && differs(clientCountry)) why.push(`another country than the client (${clientCountry})`);
  else if (place?.country && !asClient && differs(cardCountry!)) why.push(`another country than their card (${cardCountry})`);
  if (!why.length) return null;
  const about = [record.title, record.employer].filter(Boolean).join(' at ');
  return `Prospeo says this LinkedIn is ${record.name}${about ? `, ${about}` : ''}${hasPlace(place) ? `, in ${placeText(place)}` : ''}: ${why.join(', and ')}. It may be another person.`;
}

/**
 * The places as Prospeo's people search takes them (its own list, free to ask): the city ("Sykesville,
 * Maryland"), else the state ("Maryland, United States"). Several cities of that name (Upwork gives no
 * state): all of them.
 */
async function prospeoPlaceNames(search: Search, near: Near[]): Promise<string[]> {
  const names: string[] = [];
  const asked = new Set<string>();
  for (const { place } of near) {
    const word = place.city ?? place.state;
    if (!word || !search.key || asked.has(squash(word))) continue;
    asked.add(squash(word));
    let found: ProspeoPlaceName[] = [];
    try {
      found = await prospeoPlaces(search.key.key, word);
    } catch {
      // Only a help: without it, nobody is narrowed down.
      continue;
    }
    const fit = found.filter(
      (p) =>
        p.type === (place.city ? 'CITY' : 'STATE') &&
        squash(p.name.split(',')[0]) === squash(word) &&
        (place.city || !place.country || countryKey(p.name.split(',').at(-1)) === countryKey(place.country)),
    );
    const inState = place.city && place.state ? fit.filter((p) => squash(p.name).includes(squash(place.state))) : [];
    names.push(...(inState.length ? inState : fit).slice(0, 5).map((p) => p.name));
  }
  return [...new Set(names)].slice(0, 10);
}

/**
 * Prospeo's people search by the full name alone, anywhere: the person on another of Prospeo's records
 * (another company of theirs, a second profile) with an email (or mobile), when the record at the job's
 * company has none, or there is none there. Real answers, 2026-12-08: Nash Ogden, not listed at Factual
 * Minds (Sandy Springs), is listed at TargetBay (Sandy Springs) with a verified email; Jerome Licata of
 * Manzarena (Sykesville, no email) has a second record at GOMARSALL (Sykesville) with a verified one.
 *
 * Taken only when one of that name with a verified email (or mobile) is near — the same city or state as the
 * client, the company, or Prospeo's own record of them (the one with the person's LinkedIn is that record) —
 * and no other one is as near: a possible match, said on the card. Many of that name (more than one page of
 * 25): those living in the place only (Prospeo's place filter); still too many: nobody. Before any place:
 * one at the client's company under another website ending or name (`company`; real job, 2026-12-09: Jenny
 * Niemela of yescreativechange.org is listed at "Creative CareTech", yescreativechange.com, in St Paul, the
 * client in White Bear Lake). 1 credit for each search that finds anyone, then 1 for the email (10 for a
 * mobile). Null: a problem (said in the problems).
 */
async function prospeoElsewhere(
  search: Search,
  userId: string,
  name: string,
  near: Near[],
  skip: { ids: Array<string | null | undefined>; linkedins: Array<string | null | undefined> },
  why: string,
  company: { domain: string | null; company: string | null } | null = null,
): Promise<{ taken: boolean; note: string } | null> {
  const ids = skip.ids.filter((id): id is string => Boolean(id));
  const linkedins = skip.linkedins.filter((url): url is string => Boolean(url)).map(bareUrl);
  const places = near.filter((n) => n.place.city || n.place.state);
  // The company asked, and the job's when the card's own company was asked first (2026-12-16).
  const companies = [company, company ? search.also : null].filter((co): co is { domain: string | null; company: string | null } => Boolean(co && (co.domain || co.company)));
  const knownCompany = companies.length > 0;
  // Nowhere to compare them with, no LinkedIn to find their record by, no company: nothing asked, nothing spent.
  if (!places.length && !linkedins.length && !knownCompany) return { taken: false, note: '' };
  const before = search.problems.length;
  const failed = () => search.problems.length > before;
  const forms = nameForms(name);
  const first = await attempt(search, userId, 'prospeo', (key) => prospeoSearch(key, { at: null, names: forms }));
  if (failed() || !first) return null;
  let leads = first.leads;
  let complete = first.total <= first.leads.length;
  // The person's own record (their LinkedIn): where it is tells where they are.
  const ownRecord = (lead: ProspeoLead) => Boolean(lead.linkedin && linkedins.includes(bareUrl(lead.linkedin)));
  const anchors = leads.filter(ownRecord).flatMap((lead): Near[] => {
    const label = `Prospeo’s record of their LinkedIn${lead.employers[0] ? ` (${lead.employers[0]})` : ''}`;
    return [
      { place: lead.place, label },
      { place: lead.companyPlace, label },
    ].filter((n) => n.place.city || n.place.state);
  });
  const around = [...places, ...anchors];
  const finds = search.key?.finds ?? 'email';
  const what = finds === 'phone' ? 'mobile' : 'email';
  const others = () => leads.filter((lead) => sameName(lead.name, name) && !ids.includes(lead.id) && !ownRecord(lead));
  if (!others().length && complete) return { taken: false, note: `Prospeo has no other record of ${name}.` };
  const status = (lead: ProspeoLead) => (finds === 'phone' ? lead.mobileStatus : lead.emailStatus);
  const withIt = `a${finds === 'phone' ? ' mobile' : 'n email'}`;
  // At the client's company (its website under another ending, its name), not in another country: one only.
  const companyText = company?.domain ?? company?.company ?? '';
  const matchAt = (lead: ProspeoLead) => companies.map((co) => lead.employers.find((e) => worksAt([e], co))).find(Boolean) ?? null;
  const atCompany = () => {
    const there = others().filter((lead) => matchAt(lead) && status(lead) === 'VERIFIED' && leadNear(lead, around).level >= 0);
    return there.length === 1 ? there[0]! : null;
  };
  // Many of that name: those living in the places. Only they count then: the rest of the first page is not all
  // of that name near (nobody of 127 "David Goldman" lives in Tampa; one in Lake Mary, Florida, is someone else).
  let inPlaces: Set<string> | null = null;
  if (!complete && around.length && !atCompany()) {
    const named = await prospeoPlaceNames(search, around);
    if (named.length) {
      const there = await attempt(search, userId, 'prospeo', (key) => prospeoSearch(key, { at: null, names: forms, places: named }));
      if (failed() || !there) return null;
      leads = [...leads, ...there.leads.filter((lead) => !leads.some((l) => l.id === lead.id))];
      complete = there.total <= there.leads.length;
      inPlaces = new Set(there.leads.map((lead) => lead.id));
    }
  }
  /**
   * Their company's own website is the client's (under another ending), or spells the client's company:
   * "yescreativechange.com" for "Yes Creative Change", though Prospeo names it "Creative CareTech" (real answer,
   * 2026-12-09). That is the company itself, not a company of a like name.
   */
  const companySite = (lead: ProspeoLead) =>
    lead.employers.some((employer) => {
      const site = /\s/.test(employer.trim()) ? null : domainOf(employer);
      if (!site) return false;
      const stem = domainName(site);
      return companies.some(
        (co) => (co.domain ? stem === domainName(co.domain) : false) || (stem.length >= 6 && companyForms(co.company).some((form) => stem === squashCompany(form))),
      );
    });
  /** Looked up by Prospeo's id; its email (or mobile) taken as a possible match, said on the card (`certain`: taken as theirs). */
  const lookUp = async (lead: ProspeoLead, own: ProspeoPlace | null, warning: (who: string) => string, note: (who: string) => string, certain = false) => {
    const asked = search.problems.length;
    const person = await attempt(search, userId, 'prospeo', (key) =>
      prospeoPerson(key, { name: lead.name, domain: null, company: null, linkedin: null, personId: lead.id }, finds),
    );
    if (search.problems.length > asked) return null;
    const about = [lead.title, lead.employers[0]].filter(Boolean).join(', ');
    const who = `${lead.name}${about ? ` (${about})` : ''}`;
    if (!person || !(finds === 'phone' ? person.phone : person.email)) {
      return { taken: false, note: `Prospeo lists another ${lead.name}${hasPlace(own) ? ` in ${placeText(own)}` : ''}${about ? ` (${about})` : ''}, but gave no ${what} for them.` };
    }
    const c = search.contact;
    // Their email and phone; a LinkedIn only when none is known (this record may be a second profile).
    take(search, { name: c.name ?? person.name, title: null, email: person.email, phone: person.phone, linkedin: c.linkedin ? null : (person.linkedin ?? lead.linkedin) }, 'Prospeo', true, true);
    // At another company than theirs (Ross & Moncure for Bluefields Bay Villas): never their company's website later.
    const host = person.email?.split('@')[1]?.toLowerCase();
    if (host && !FREE_MAIL.test(host) && companies.length && !companies.some((co) => worksAt([host], co) || namedLike(host, co.company))) awayHost(c, host);
    if (certain) return { taken: true, note: note(who) };
    c.sure = false;
    c.warning = warning(who);
    return { taken: true, note: note(who) };
  };
  const colleague = atCompany();
  if (colleague) {
    const matched = matchAt(colleague)!;
    const match = /\s/.test(matched.trim()) ? matched : (domainOf(matched) ?? matched);
    const living = hasPlace(colleague.place) ? `, in ${placeText(colleague.place)}` : '';
    // At the company's own website, in the client's country: them, not a possible match.
    if (companySite(colleague) && leadNear(colleague, around).level >= (around.length ? 1 : 0)) {
      const site = colleague.employers.map((e) => (/\s/.test(e.trim()) ? null : domainOf(e))).find((d) => d && companySite({ ...colleague, employers: [d] })) ?? match;
      return lookUp(
        colleague,
        colleague.place,
        () => '',
        (who) => `By the name alone, Prospeo found ${who} at ${site}, the website of ${company?.company ?? companyText}${living}.`,
        true,
      );
    }
    return lookUp(
      colleague,
      colleague.place,
      (who) => `Possible match: ${why} Prospeo has ${who} with ${withIt}: the same name, at ${match}, like the client’s ${companyText}${living}. It may be another person.`,
      (who) => `By the name alone, Prospeo found ${who} at ${match}${living}.`,
    );
  }
  const count = others().length;
  const many = count === 1 ? `one other ${name}` : `${count} other people named ${name}`;
  if (!around.length) return { taken: false, note: count && knownCompany ? `Prospeo has ${many}, none at ${companyText} with ${withIt}.` : '' };
  // A page of them all: a city without a state gets its state when that can make one of them near (free).
  const placed = complete ? await withStates(search, around, others()) : around;
  const graded = others()
    .filter((lead) => !inPlaces || inPlaces.has(lead.id))
    .map((lead) => ({ lead, ...leadNear(lead, placed) }))
    .filter((g) => g.level >= 0);
  const usable = graded.filter((g) => status(g.lead) === 'VERIFIED');
  const best = Math.max(0, ...usable.map((g) => g.level));
  const top = usable.filter((g) => g.level === best);
  // Each place once, as written with capitals ("annapolis" from one card, "Annapolis" from another: Annapolis).
  const spots = new Map<string, string>();
  for (const spot of around.map((n) => n.place.city ?? n.place.state)) {
    if (!spot) continue;
    const seen = spots.get(spot.toLowerCase());
    if (!seen || (seen === seen.toLowerCase() && spot !== spot.toLowerCase())) spots.set(spot.toLowerCase(), spot);
  }
  const whereText = [...spots.values()].join(' or ');
  if (!complete) return { taken: false, note: `Prospeo has too many people named ${name} to tell which one is them.` };
  if (best < 2 || !top.length) {
    return { taken: false, note: count ? `Prospeo has ${many}, none in ${whereText} with ${withIt}.` : `Prospeo has no other record of ${name}.` };
  }
  if (top.length > 1) return { taken: false, note: `Prospeo has ${top.length} people named ${name} in ${whereText}: it cannot tell which one is them.` };
  const pick = top[0]!;
  const employer = pick.lead.employers[0] ?? null;
  const ownText = pick.mine === 'company' && employer ? `${employer} is` : 'they are';
  const spot = pick.level === 3 ? pick.own?.city : pick.own?.state;
  return lookUp(
    pick.lead,
    pick.own,
    (who) => `Possible match: ${why} Prospeo has ${who} with ${withIt}: the same name, and ${ownText} in ${spot}, like ${pick.other?.label ?? 'the client'}. It may be another person.`,
    (who) => `By the name alone, Prospeo found ${who} in ${placeText(pick.own)}.`,
  );
}

/**
 * Where the company is, by Prospeo's company search (its website, else its name): for the search by the name
 * alone when Prospeo lists none of its people and Upwork gives no city. One place that fits (the company's
 * name too, not a school Prospeo lists under its website; the client's country); none or several: nothing.
 * 1 credit when it finds any.
 */
async function prospeoCompanyNear(search: Search, userId: string, where: { domain: string | null; company: string | null }): Promise<Near[]> {
  const found = await attempt(search, userId, 'prospeo', (key) => prospeoCompanies(key, where));
  if (!found?.length) return [];
  const client: ProspeoPlace = { city: search.lookup.city, state: null, country: search.lookup.country };
  const fit = found.filter((co) => {
    const sameSite = Boolean(where.domain && co.domain && domainName(co.domain) === domainName(where.domain));
    const sameName = Boolean(where.company && worksAt([co.name], { domain: null, company: where.company }));
    return (where.domain ? sameSite && (!where.company || sameName) : sameName) && Boolean(co.place.city || co.place.state) && nearness(co.place, client) >= 0;
  });
  if (new Set(fit.map((co) => placeText(co.place))).size !== 1) return [];
  return [{ place: fit[0]!.place, label: fit[0]!.name }];
}

/**
 * Where the person may be: the client on Upwork, their own card's location (often with the state: "Tampa, Florida",
 * "Mississauga, ON", 2026-12-16), and the places given (their company as Prospeo knows it).
 */
function nearOf(search: Search, places: Near[] = []): Near[] {
  const client: Near = { place: { city: search.lookup.city, state: null, country: search.lookup.country }, label: 'the client on Upwork' };
  const card = placeOfText(search.person?.location ?? null, search.lookup.country);
  const own: Near[] = card ? [{ place: card, label: 'their card' }] : [];
  const all = [client, ...own, ...places].filter((n) => hasPlace(n.place));
  return all.filter((n, i) => all.findIndex((m) => placeText(m.place) === placeText(n.place)) === i);
}

/**
 * The state of a city without one (Upwork gives none) from Prospeo's own place list, free: only when one state
 * of the country (United States, Canada, Australia) has a city of that name ("White Bear Lake" → Minnesota; never
 * "Richmond"), and only when a lead elsewhere in that country could be near by it. A lead in the same state is a
 * possible match then (Jenny Niemela, St Paul, Minnesota, for a client in White Bear Lake, real job 2026-12-09).
 */
async function withStates(search: Search, near: Near[], leads: ProspeoLead[]): Promise<Near[]> {
  const out: Near[] = [];
  for (const n of near) {
    const code = countryCode(n.place.country);
    const city = n.place.city;
    const sameCity = (p: ProspeoPlace) => Boolean(p.city && city && squash(p.city) === squash(city));
    const helps =
      city && !n.place.state && code && hasStates(code) && search.key &&
      !leads.some((l) => sameCity(l.place) || sameCity(l.companyPlace)) &&
      leads.some((l) => [l.place, l.companyPlace].some((p) => p.state && countryCode(p.country) === code));
    if (!helps) {
      out.push(n);
      continue;
    }
    let found: ProspeoPlaceName[] = [];
    try {
      found = await prospeoPlaces(search.key!.key, city!);
    } catch {
      // Only a help: without it, the city alone.
    }
    const states = new Set(
      found
        .filter((p) => p.type === 'CITY' && squash(p.name.split(',')[0]) === squash(city))
        .map((p) => stateName(p.name.split(',')[1] ?? null, code!))
        .filter((s): s is string => Boolean(s)),
    );
    out.push(states.size === 1 ? { ...n, place: { ...n.place, state: [...states][0]! } } : n);
  }
  return out;
}

/**
 * Prospeo's people search at the company: for a person with no LinkedIn and no full name
 * ("Ben", "Founder, Kohabit"), for the job's own contact, or (`missed`) for a LinkedIn or full name Prospeo
 * did not know there. A person's card takes only someone with their first name; the job's own
 * contact the poster by name, else whoever is nearest the top. Then the one picked is looked up
 * by Prospeo's id for their email (or phone). 1 credit for each search that finds anyone. Nobody of the full
 * name there, or no email there: the name alone, near the company or the client (`prospeoElsewhere`).
 */
async function prospeoAtCompany(
  search: Search,
  userId: string,
  where: Where,
  missed: { name: string | null; linkedin: string | null } | null,
  /** The full name to look for instead of the card's one-word name: read from its LinkedIn's address (2026-12-16). */
  named: string | null = null,
) {
  const c = search.contact;
  // Prospeo looks again now: its old doubt, if any, goes.
  c.warning = null;
  const at = where.company ?? where.domain ?? '';
  const title = search.person?.title ?? c.title;
  const role = splitTitle(title)?.role ?? (titleRank(title) > 0 ? title : null);
  // A card is one person: only they will do. The job's own contact: the poster, else the top.
  const wanted = named ?? search.person?.name ?? c.name ?? search.lookup.name;
  const onlyWanted = Boolean(search.person) || Boolean(c.name);
  // Prospeo's search shows small companies' people with an initial ("Robin S."): it fits "Robin Sisk".
  const fits = fitsName;
  // The person's own LinkedIn among them: surely them, whatever their name is now ("Robin Sisk" is "Robin Neuss" on LinkedIn).
  const ownLinkedin = (l: ProspeoLead) => Boolean(missed?.linkedin && l.linkedin && bareUrl(l.linkedin) === bareUrl(missed.linkedin));
  const searchedBefore = search.problems.length;
  const failed = () => search.problems.length > searchedBefore;
  // Upwork's size is the client's company's: not this one's when the card's own company is another (`Search.also`).
  const size = sizeClass(search.also ? null : search.lookup.size);
  const finds = search.key?.finds ?? 'email';
  // What the key is for, as the search says before any credit is spent.
  const status = (lead: ProspeoLead) => (finds === 'phone' ? lead.mobileStatus : lead.emailStatus);
  // An "Owner" of a company of hundreds owns another business of that name: Prospeo's Intercom (1,117 people)
  // lists 15 such "owners" and "propietarios" (real answer, 2026-12-08). Its founders and chiefs still count.
  const rank = (lead: ProspeoLead) => {
    const t = lead.title ?? '';
    const ownerOnly = /\b(owner|proprietor)\b/i.test(t) && !/\b(founder|ceo|chief|president|managing director)\b/i.test(t);
    return ownerOnly && (lead.companySize ?? 0) >= 200 ? 0 : titleRank(t);
  };
  /**
   * The people Prospeo lists at the company. A full name at a company that is not big: everyone there first
   * (a page of 25 holds a small one's people, the person among them, maybe by an initial: "Alexandra C." at
   * Sonrisa Studio), and nobody there means Prospeo does not know the company: nothing more is asked there.
   * More than a page, or a big company: the name (its forms: "Mike" is listed as "Michael"). A card is that
   * person only; the job's own contact, not found by the name, takes the founders and chiefs (or the role).
   * No full name: the founders and chiefs first for a big company or no name at all, else everyone (Prospeo's
   * small companies rarely say who leads them, real answers 2026-12-08). `keep`: the people who may be at
   * this company; none of them after a search (another company of the same name): nothing more is asked.
   * Real jobs, 2026-12-09: asked the old way, a full name took 4 to 6 of the free plan's 50 searches a day.
   * Null: the search failed (said in the problems). A search that finds nobody costs nothing.
   */
  const gather = async (place: { domain: string | null; company: string | null }, keep: ((lead: ProspeoLead) => boolean) | null = null): Promise<ProspeoLead[] | null> => {
    let found: ProspeoLead[] = [];
    const merge = (more: ProspeoLead[] | undefined) => {
      found = [...found, ...(more ?? []).filter((m) => !found.some((l) => l.id === m.id))];
    };
    const someone = () => found.some((l) => ownLinkedin(l) || fits(l.name, wanted));
    const notThisCompany = () => keep !== null && !found.some(keep);
    const ask = async (filters: { names?: string[]; role?: string }) => {
      const more = await attempt(search, userId, 'prospeo', (key) => prospeoSearch(key, { at: place, ...filters }));
      if (failed()) return null;
      merge(more?.leads);
      return more ?? { leads: [], total: 0 };
    };
    const all = (page: { leads: ProspeoLead[]; total: number }) => page.total <= page.leads.length;
    const big = size === 'big';
    if (isFullName(wanted)) {
      if (!big) {
        const everyone = await ask({});
        if (!everyone) return null;
        if (all(everyone) || someone() || notThisCompany()) return found;
      }
      if (!(await ask({ names: nameForms(wanted) }))) return null;
      if (someone() || onlyWanted || notThisCompany()) return found;
      return (await ask({ role: role ?? 'top' })) ? found : null;
    }
    let topped = false;
    if (!wanted || big) {
      topped = true;
      if (!(await ask({ role: role ?? 'top' }))) return null;
      if (big || found.some((l) => rank(l) >= 1) || notThisCompany()) return found;
    }
    const everyone = await ask({});
    if (!everyone) return null;
    // All of them listed (or nobody there): nothing more to ask.
    if (all(everyone) || someone() || topped || notThisCompany()) return found;
    return (await ask({ role: role ?? 'top' })) ? found : null;
  };
  let leads = await gather(where);
  if (!leads) return;
  // Nobody at the website: Prospeo may know the company by its name without that website. One with another
  // website is another company of the same name ("ZYNTRA" of zyntra.tec.br; "Powerhouse" of powerhousenow.com,
  // 292 people, for powerhouse.center): left out, and nothing more is asked about it.
  let byCompanyName = false;
  if (!leads.length && where.domain && where.company) {
    const sites = (lead: ProspeoLead) => lead.employers.filter((e) => !/\s/.test(e.trim())).map((e) => domainOf(e)).filter((d): d is string => Boolean(d));
    const maybeHere = (lead: ProspeoLead) => {
      const own = sites(lead);
      return !own.length || own.some((d) => domainName(d) === domainName(where.domain!));
    };
    const named = await gather({ domain: null, company: where.company }, maybeHere);
    if (!named) return;
    leads = named.filter(maybeHere);
    byCompanyName = leads.length > 0;
  }
  // Known by its name only: a company of that name in another country than the client (its people there too)
  // is another company ("ZYNTRA" of Brazil for a client in the United States).
  const clientPlace: ProspeoPlace = { city: search.lookup.city, state: null, country: search.lookup.country };
  const farAway = (lead: ProspeoLead) => {
    const marks = [lead.companyPlace, lead.place].filter((p) => p.country);
    return marks.length > 0 && marks.every((p) => nearness(p, clientPlace) < 0);
  };
  // Kept, but only as a possible match (said on the card), never as where the company is: the client may post for
  // a company based abroad.
  const away = new Set<string>();
  let abroad: string | null = null;
  if (!where.domain || byCompanyName) {
    for (const lead of leads) if (!ownLinkedin(lead) && farAway(lead)) away.add(lead.id);
    const one = leads.find((lead) => away.has(lead.id));
    if (one) abroad = `Prospeo’s ${one.employers[0] ?? at} is in ${one.companyPlace.country ?? one.place.country}, the client in ${search.lookup.country}: it may be another company.`;
  }
  const roleWord = squash(role?.split(/\s*(?:[,&/]|\band\b)\s*/i)[0]);
  // The company itself before one whose name only has it in it ("Kohabit", not "Kohabit Shoes").
  const exactly = (lead: ProspeoLead) =>
    lead.employers.some((e) => (where.company && squashCompany(e) === squashCompany(where.company)) || (where.domain && domainOf(e) && domainName(domainOf(e)!) === domainName(where.domain)));
  // Below the top, still senior: a head, a VP, a director ("Head of Growth and Strategy", the only one Prospeo lists at
  // FacilityOps AI, 2026-12-08). The job's own contact takes one when nobody nearer the top is listed.
  const senior = (lead: ProspeoLead) => /\b(head|vp|vice[- ]president|director|general manager)\b/i.test(lead.title ?? '');
  // A verified email (or mobile) says they really work there: Prospeo also lists people who only wrote the
  // company's name ("CEO" at Intercom, its email UNAVAILABLE, while its real people's are VERIFIED).
  // A first name spelled another way ("Aron" for "Aaron", "Markos" for "Marcos"): only a possible match (2026-12-16).
  const firstFits = (lead: ProspeoLead) => sameFirstName(lead.name, wanted) || nearFirstName(lead.name, wanted);
  const score = (lead: ProspeoLead) =>
    (fits(lead.name, wanted) ? 20 : sameFirstName(lead.name, wanted) ? 10 : nearFirstName(lead.name, wanted) ? 6 : 0) +
    (exactly(lead) ? 8 : 0) +
    (away.has(lead.id) ? -8 : 0) +
    (status(lead) === 'VERIFIED' ? 6 : 0) +
    (roleWord && squash(lead.title).includes(roleWord) ? 5 : 0) +
    (rank(lead) || (senior(lead) ? 0.5 : 0));
  const here = leads.filter((lead) => ownLinkedin(lead) || !lead.employers.length || worksAt(lead.employers, where));
  // Where the company is, as Prospeo says (its people there): to look for the person near it.
  let companyNear: Near[] = here
    .filter((lead) => hasPlace(lead.companyPlace) && !away.has(lead.id))
    .slice(0, 3)
    .map((lead) => ({ place: lead.companyPlace, label: lead.employers[0] ?? at }));
  const asked = `Prospeo’s people search at ${byCompanyName ? `the name ${where.company} (it has no company with the website ${where.domain})` : at}${role ? ` (${role})` : ''}`;
  const missedText = missed
    ? `Prospeo has no match for ${missed.linkedin ? `this LinkedIn${missed.name ? `, nor for ${missed.name} at ${at}` : ''}` : `${missed.name} at ${at}`}.`
    : null;
  const intro = (...parts: Array<string | null | undefined>) => [missedText, abroad, ...parts].filter(Boolean).join(' ');
  /** The person, by the full name alone near the company or the client: their record here has no email, or there is none. */
  const elsewhere = (name: string, record: ProspeoLead | null, why: string) =>
    prospeoElsewhere(
      search,
      userId,
      name,
      nearOf(search, [...(record ? [{ place: record.place, label: `Prospeo’s record of them at ${record.employers[0] ?? at}` }] : []), ...companyNear]),
      { ids: [record?.id], linkedins: [record?.linkedin, missed?.linkedin, c.linkedin] },
      why,
      where,
    );
  // Nobody of the full name there (not by an initial, not by their LinkedIn): the name alone, near.
  let elsewhereNote = '';
  if (wholeName(wanted) && !here.some((l) => ownLinkedin(l) || fits(l.name, wanted))) {
    // Nowhere known to look near (Prospeo lists none of its people, Upwork gives no city): Prospeo's company search says where it is.
    if (!here.length && !companyNear.length && !search.lookup.city) {
      companyNear = await prospeoCompanyNear(search, userId, where);
      if (failed()) return;
    }
    const other = await elsewhere(wanted, null, `Prospeo has nobody named ${wanted} at ${at}.`);
    if (!other) return;
    if (other.taken) {
      search.note = intro(here.length === 0 ? `${asked} found nobody.` : `${asked} found ${here.length}, none named ${wanted}.`, other.note);
      return;
    }
    elsewhereNote = other.note;
  }
  const lead = here
    .filter(
      (l) =>
        ownLinkedin(l) ||
        (onlyWanted ? firstFits(l) : sameFirstName(l.name, wanted) || rank(l) >= 1 || senior(l) || Boolean(roleWord && squash(l.title).includes(roleWord))),
    )
    .sort((a, b) => Number(ownLinkedin(b)) - Number(ownLinkedin(a)) || score(b) - score(a))[0];
  // Listed at the company: its website, for the next service (Icypeas asks the email there).
  if (lead && worksAt(lead.employers, where)) learn(search, lead.employers);
  if (!lead) {
    const first = (wanted ?? '').trim().split(/\s+/)[0] || null;
    search.note = intro(here.length === 0 ? `${asked} found nobody.` : `${asked} found ${here.length}, none ${onlyWanted && first ? `named ${first}` : 'at the top'}.`, elsewhereNote);
    return;
  }
  // The one asked for (their LinkedIn, or their full name): looked for on Prospeo's other records when this one has no email.
  const isThem = ownLinkedin(lead) || (isFullName(wanted) && fits(lead.name, wanted));
  const themName = wholeName(lead.name) ? lead.name : wholeName(wanted) ? wanted : null;
  const tryElsewhere = async (text: string) => {
    if (!isThem || !themName) return;
    const other = await elsewhere(themName, lead, `Prospeo has no ${finds === 'phone' ? 'mobile' : 'email'} for ${themName} at ${lead.employers[0] ?? at}.`);
    if (other) search.note = intro(text, other.note);
  };
  // The search says it has no email (or mobile) for them: nothing to look up, nothing spent; their LinkedIn kept.
  if (status(lead) === 'UNAVAILABLE') {
    const what = finds === 'phone' ? 'mobile' : 'email';
    const text = `${asked} found ${lead.name}${lead.title ? `, ${lead.title}` : ''}, but Prospeo has no ${what} for them (its search says ${what}: UNAVAILABLE).${lead.linkedin && !c.linkedin ? ` Their LinkedIn: ${lead.linkedin}` : ''}`;
    // Their LinkedIn only for the one asked for: a stranger's would be taken for the client's.
    if (lead.linkedin && !c.linkedin && isThem) {
      take(search, { name: c.name ?? lead.name, linkedin: lead.linkedin }, 'Prospeo', true, true);
      if (byCompanyName) c.sure = false;
    }
    search.note = intro(text, elsewhereNote);
    await tryElsewhere(text);
    return;
  }
  const problemsBefore = search.problems.length;
  const person = await attempt(search, userId, 'prospeo', (key) =>
    prospeoPerson(key, { name: lead.name, domain: where.domain, company: where.company, linkedin: null, personId: lead.id }, finds),
  );
  if (search.problems.length > problemsBefore) return;
  // Listed in the search, but nothing behind it (a small company's "Robin S." at Wow House Studio, 2026-12-08): nothing taken, said plainly.
  if (!person) {
    const thin = /\s\p{L}\.$/u.test(lead.name) ? ` (Prospeo shows only “${lead.name}”)` : '';
    const keep = finds === 'phone' ? ' with a mobile' : '';
    const text = `${asked} lists ${lead.name}${lead.title ? `, ${lead.title}` : ''}, but Prospeo has no contact details${keep} for them${thin}.${lead.linkedin && !c.linkedin ? ` Their LinkedIn: ${lead.linkedin}` : ''}`;
    if (lead.linkedin && !c.linkedin && isThem) take(search, { name: c.name ?? lead.name, linkedin: lead.linkedin }, 'Prospeo', true, true);
    search.note = intro(text, elsewhereNote);
    await tryElsewhere(text);
    return;
  }
  const found: FoundPerson & ProspeoExtra = person;
  // The fuller name ("Ben" → "Benjamin Desmarez") and their LinkedIn: found by the role at the company.
  if (!c.name || (sameFirstName(c.name, found.name) && found.name.length > c.name.length)) c.name = found.name;
  c.title ??= found.title ?? lead.title;
  take(search, { ...found, linkedin: found.linkedin ?? lead.linkedin }, 'Prospeo', true, true);
  const host = found.email?.split('@')[1]?.toLowerCase();
  if (host && !FREE_MAIL.test(host) && !hostAt(search, host, where)) awayHost(c, host);
  // Not by their full name at the company's own website: a guess to check.
  const sure = ownLinkedin(lead);
  if (!sure && (!where.domain || byCompanyName || !fits(lead.name, wanted))) c.sure = false;
  // A possible person's email is kept, and the card says why it is only possible (user, 2026-12-08).
  const who = `${lead.name}${lead.title ? ` (${lead.title})` : ''}`;
  const namedLike = exactly(lead) ? '' : ` at ${lead.employers[0] ?? 'another company'}, a company named like ${at}`;
  if (sure || !(found.email || found.phone)) {
    // Their own LinkedIn: no doubt, only a new name, if any. Nothing taken: nothing to doubt.
  } else if (missed?.name && !fits(lead.name, missed.name)) {
    const first = sameFirstName(lead.name, missed.name) ? 'the same first name' : 'a first name written like theirs';
    c.warning = `Possible match: Prospeo has no ${missed.name} at ${at}, but found ${who}${namedLike || ' there'}, with ${first}. It may be another person.`;
  } else if (search.person && wanted && !fits(lead.name, wanted) && !sameFirstName(lead.name, wanted) && nearFirstName(lead.name, wanted)) {
    c.warning = `Possible match: Prospeo’s people search found ${who}${namedLike || ` at ${at}`}: the first name is written “${nameParts(lead.name).first}” there, not “${nameParts(wanted).first}”. It may be another person.`;
  } else if (search.person && wanted && !fits(lead.name, wanted)) {
    c.warning = `Possible match: Prospeo’s people search found ${who}${namedLike || ` at ${at}`}: only the first name “${wanted.trim().split(/\s+/)[0]}” and the company fit. It may be another person.`;
  } else if (namedLike && search.person) {
    c.warning = `Possible match: Prospeo found ${who}${namedLike}. It may be another company.`;
  } else if (away.has(lead.id)) {
    c.sure = false;
    c.warning = `Possible match: Prospeo found ${who} at ${lead.employers[0] ?? at} in ${lead.companyPlace.country ?? lead.place.country}, the client is in ${search.lookup.country}. It may be another company.`;
  } else if (!onlyWanted && !isThem && !sameFirstName(lead.name, wanted) && rank(lead) === 0) {
    // The job's own contact, below the top: the most senior Prospeo lists there, said so.
    c.sure = false;
    c.warning = `Possible contact: Prospeo lists no founder or chief at ${at}; ${who} is the most senior it has. They may not be the one who posted the job.`;
  }
  const what = found.email || found.phone ? '' : finds === 'phone' ? ', without a mobile' : found.noEmail === 'hidden' ? ', with an email it did not reveal' : `, without an email${found.emailSaid ? ` (Prospeo: ${found.emailSaid})` : ''}`;
  const again = sure && wanted && !sameName(lead.name, wanted) ? ` (the same LinkedIn; the name is ${lead.name} now)` : sure ? ' (the same LinkedIn)' : '';
  const text = `${asked} found ${lead.name}${lead.title ? `, ${lead.title}` : ''}${again}${what}.`;
  search.note = intro(text, elsewhereNote);
  // Found there without the email (or mobile): their other records.
  if (!(finds === 'phone' ? found.phone : found.email)) await tryElsewhere(text);
}

/** What SignalHire found, taken: every email and phone kept, the best shown. Says what it found, or why nothing. */
function keepSignalhire(search: Search, person: FoundPerson & SignalhireExtra, samePerson: boolean, intro: string) {
  const c = search.contact;
  if (!person.email && !person.phone) {
    const why = person.quick ? ' in its own records (romva has no public address here, so SignalHire could not look further)' : '';
    search.note = `${intro}, without an email or phone${why}.`;
    if (person.linkedin && !c.linkedin) take(search, { name: c.name ?? person.name, linkedin: person.linkedin }, 'SignalHire', true, true);
    return;
  }
  if (take(search, person, 'SignalHire', true, samePerson)) {
    withAll(c, { emails: person.emails, phones: person.phones });
    search.note = `${intro}.`;
  }
}

/**
 * SignalHire: by the person's LinkedIn (1 credit when found); else, or when it
 * does not know it, its people search at the company (free, a daily limit) by
 * the full name, then by the role ("Founder"), and the one picked by its uid.
 */
async function signalhireStep(search: Search, userId: string, where: { domain: string | null; company: string | null }) {
  const c = search.contact;
  // SignalHire looks again now: an old doubt, if any, goes.
  c.warning = null;
  const at = where.company ?? where.domain ?? '';
  const problemsBefore = search.problems.length;
  const failed = () => search.problems.length > problemsBefore;
  let missedText = '';
  if (c.linkedin) {
    const linkedin = c.linkedin;
    const person = await attempt(search, userId, 'signalhire', (key) => signalhirePerson(key, linkedin));
    if (failed()) return;
    if (person) {
      if (at && person.employers.length && !atEither(search, person.employers, where)) {
        c.warning = `SignalHire says this LinkedIn is ${person.name} at ${person.employer ?? person.employers[0]}, not ${at}. It may be another person.`;
      }
      keepSignalhire(search, person, true, `SignalHire found ${person.name} by this LinkedIn`);
      return;
    }
    missedText = 'SignalHire has no match for this LinkedIn. ';
  }
  const company = where.company ?? (where.domain ? domainName(where.domain) : null);
  if (!company) {
    search.note = missedText.trim() || 'SignalHire needs the person’s LinkedIn, or the company or its website.';
    return;
  }
  const title = search.person?.title ?? c.title;
  const role = splitTitle(title)?.role ?? (titleRank(title) > 0 ? title : null);
  // A card is one person: only they will do. The job's own contact: the poster, else the top.
  const wanted = search.person?.name ?? c.name ?? search.lookup.name;
  const onlyWanted = Boolean(search.person) || Boolean(c.name);
  const here = (leads: SignalhireLead[]) => leads.filter((lead) => !lead.employers.length || worksAt(lead.employers, where));
  let leads: SignalhireLead[] = [];
  if (isFullName(wanted)) {
    leads = here((await attempt(search, userId, 'signalhire', (key) => signalhireSearch(key, { name: wanted, company, role: null }))) ?? []);
    if (failed()) return;
  }
  // Not by the name (or none known): the role, or the top, there; a card still needs its first name.
  if (!leads.some((lead) => fitsName(lead.name, wanted))) {
    const more = (await attempt(search, userId, 'signalhire', (key) => signalhireSearch(key, { name: null, company, role }))) ?? [];
    if (failed()) return;
    leads = [...leads, ...here(more).filter((lead) => !leads.some((l) => l.uid === lead.uid))];
  }
  const roleWord = squash(role?.split(/\s*(?:[,&/]|\band\b)\s*/i)[0]);
  const score = (lead: SignalhireLead) =>
    (fitsName(lead.name, wanted) ? 20 : sameFirstName(lead.name, wanted) ? 10 : 0) +
    (where.company && lead.employers.some((e) => squashCompany(e) === squashCompany(where.company)) ? 8 : 0) +
    (roleWord && squash(lead.title).includes(roleWord) ? 5 : 0) +
    titleRank(lead.title);
  const lead = leads.filter((l) => (onlyWanted ? sameFirstName(l.name, wanted) : score(l) >= 1)).sort((a, b) => score(b) - score(a))[0];
  const asked = `SignalHire’s people search at ${at}${role ? ` (${role})` : ''}`;
  if (!lead) {
    const first = (wanted ?? '').trim().split(/\s+/)[0] || null;
    search.note = `${missedText}${leads.length === 0 ? `${asked} found nobody.` : `${asked} found ${leads.length}, none ${onlyWanted && first ? `named ${first}` : 'at the top'}.`}`;
    return;
  }
  const person = await attempt(search, userId, 'signalhire', (key) => signalhirePerson(key, lead.uid));
  if (failed()) return;
  const who = `${lead.name}${lead.title ? `, ${lead.title}` : ''}`;
  if (!person) {
    search.note = `${missedText}${asked} lists ${who}, but SignalHire has no contact details for them.`;
    return;
  }
  // The fuller name ("Ben" → "Benjamin Desmarez"): found by the role at the company.
  if (!c.name || (sameFirstName(c.name, person.name) && person.name.length > c.name.length)) c.name = person.name;
  c.title ??= person.title ?? lead.title;
  const exact = fitsName(lead.name, wanted);
  if (!where.domain || !exact) c.sure = false;
  if (search.person && wanted && !exact && (person.email || person.phone)) {
    // A possible person's email is kept, and the card says why it is only possible (user, 2026-12-08).
    c.warning = `Possible match: ${asked} found ${who}: only the first name “${wanted.trim().split(/\s+/)[0]}” and the company fit. It may be another person.`;
  }
  keepSignalhire(search, person, true, `${missedText}${asked} found ${who}`);
}

/** What ContactOut found, taken: every email and phone kept, the best shown. Says what it found, or why nothing. */
function keepContactout(search: Search, person: FoundPerson & ContactoutExtra, intro: string) {
  const c = search.contact;
  const phones = person.noPhoneCredits ? ' The key has no phone credits left, so only the email was asked.' : '';
  // Asked by the LinkedIn alone, its answer has no name: the card's own.
  const found = { ...person, name: person.name || c.name || search.person?.name || '' };
  if (!person.email && !person.phone) {
    if (person.linkedin && !c.linkedin) take(search, { name: found.name, linkedin: person.linkedin }, 'ContactOut', true, true);
    search.note = `${intro}, without an email${person.noPhoneCredits ? '' : ' or phone'}.${phones}`;
    return;
  }
  take(search, found, 'ContactOut', true, true);
  withAll(c, { emails: person.emails, phones: person.phones });
  search.note = `${intro}.${phones}`;
}

/**
 * ContactOut (2026-12-23): by the person's LinkedIn; else by the full name at the company (its website, then its
 * name, then the job's when the card's is another); else, with no full name, its people search there (the first
 * name, or the top), and the one picked by their LinkedIn.
 */
async function contactoutStep(search: Search, userId: string, where: Where) {
  const c = search.contact;
  // ContactOut looks again now: an old doubt, if any, goes.
  c.warning = null;
  const problemsBefore = search.problems.length;
  const failed = () => search.problems.length > problemsBefore;
  const wanted = search.person?.name ?? c.name ?? search.lookup.name;
  const full = wholeName(c.name) && search.person && sameFirstName(c.name, search.person.name) ? c.name : wholeName(wanted) ? wanted : null;
  const at = where.company ?? where.domain ?? '';
  let missed = '';
  if (c.linkedin) {
    const linkedin = c.linkedin;
    const person = await attempt(search, userId, 'contactout', (key) => contactoutPerson(key, { linkedin, named: Boolean(full) }));
    if (failed()) return;
    if (person) {
      if (at && person.employers.length && !atEither(search, person.employers, where)) {
        c.warning = `ContactOut says this LinkedIn is ${person.name} at ${person.employers[0]}, not ${at}. It may be another person.`;
      }
      // Their own LinkedIn spells out the card's short name ("Ab" → "Abby Harris").
      if (person.name && shortFormOf(c.name, person.name)) c.name = person.name;
      keepContactout(search, person, `ContactOut found ${person.name || full || 'the person'} by this LinkedIn`);
      return;
    }
    missed = 'ContactOut has no match for this LinkedIn. ';
  }
  const places = [
    ...(where.domain ? [{ domain: where.domain, company: null }] : []),
    ...(where.company ? [{ domain: null, company: where.company }] : []),
    ...(search.also?.domain || search.also?.company ? [{ domain: search.also.domain, company: search.also.domain ? null : search.also.company }] : []),
  ];
  if (!places.length) {
    search.note = missed.trim() || 'ContactOut needs the person’s LinkedIn, or the company or its website.';
    return;
  }
  if (full) {
    for (const place of places) {
      const person = await attempt(search, userId, 'contactout', (key) => contactoutPerson(key, { name: full, ...place }));
      if (failed()) return;
      // Another name at that company is another person.
      if (!person || !(sameName(full, person.name) || shortFormOf(full, person.name))) continue;
      if (!place.domain) c.sure = false;
      keepContactout(search, person, `${missed}ContactOut found ${person.name} at ${place.domain ?? place.company}`);
      return;
    }
    search.note = `${missed}ContactOut has no match for ${full} at ${places.map((place) => place.domain ?? place.company).join(', then ')}.`;
    return;
  }
  // No full name: a card's first name there, or (the job's own contact) the poster's, else the top.
  const first = nameParts(wanted).first || null;
  const onlyWanted = Boolean(search.person) || Boolean(c.name);
  const place = { domain: where.domain, company: where.company };
  let leads: ContactoutLead[] = [];
  if (first) leads = (await attempt(search, userId, 'contactout', (key) => contactoutPeople(key, place, first))) ?? [];
  if (failed()) return;
  leads = leads.filter((lead) => sameFirstName(lead.name, wanted));
  const named = leads.length > 0;
  if (!named && !onlyWanted) leads = (await attempt(search, userId, 'contactout', (key) => contactoutPeople(key, place, null))) ?? [];
  if (failed()) return;
  const lead = leads
    .filter((l) => !l.employers.length || worksAt(l.employers, where))
    .sort((a, b) => titleRank(b.title) - titleRank(a.title))[0];
  const asked = `ContactOut’s people search at ${at}`;
  if (!lead) {
    search.note = `${missed}${asked} found nobody${onlyWanted && first ? ` named ${first}` : ' at the top'}.`;
    return;
  }
  const person = await attempt(search, userId, 'contactout', (key) => contactoutPerson(key, { linkedin: lead.linkedin, named: true }));
  if (failed()) return;
  const who = `${lead.name}${lead.title ? `, ${lead.title}` : ''}`;
  if (!person) {
    search.note = `${missed}${asked} lists ${who}, but ContactOut has no contact details for them.`;
    return;
  }
  c.sure = false;
  if (search.person && (person.email || person.phone)) {
    c.warning = `Possible match: ${asked} found ${who}: only the first name “${first}” and the company fit. It may be another person.`;
  }
  keepContactout(search, { ...person, name: lead.name, title: lead.title, linkedin: lead.linkedin }, `${missed}${asked} found ${who}`);
}

async function serviceStep(search: Search, userId: string, service: ContactService, where: Where) {
  const c = search.contact;
  // A full name a service before this one found for them ("Markos" → "Markos Pappas") is the one to ask with.
  const name = wholeName(c.name) && search.person && sameFirstName(c.name, search.person.name) ? c.name : (search.person?.name ?? (isFullName(c.name) ? c.name : null));
  // The company's website a service told before (the chain): asked where none was known.
  const near: Where = where.domain || !search.learned.length ? where : { ...where, domain: search.learned[0]! };
  switch (service) {
    case 'hunter': {
      if (name) {
        const before = search.problems.length;
        let found = await attempt(search, userId, 'hunter', (key) => hunterEmail(key, name, near));
        // Not at the card's own company: at the job's (2026-12-16).
        if (!found?.email && search.also && search.problems.length === before) found = await attempt(search, userId, 'hunter', (key) => hunterEmail(key, name, search.also!));
        if (found?.email) take(search, { ...found, name }, 'Hunter');
      } else {
        const found = await attempt(search, userId, 'hunter', (key) => hunterCompany(key, where));
        const person = found ? best(found.people, search.lookup.name) : undefined;
        if (found && person) {
          if (!where.domain) c.sure = false;
          take(search, person, 'Hunter');
        }
      }
      return;
    }
    case 'tavily':
      return tavilyStep(search, userId, where);
    case 'signalhire':
      return signalhireStep(search, userId, where);
    case 'contactout':
      return contactoutStep(search, userId, near);
    case 'icypeas': {
      const cardName = search.person?.name ?? c.name ?? null;
      // A full name to ask the email with (2026-12-16): a card's short name ("Markos") or a brand ("Oxit") gets the
      // full one first, never an empty last name by default.
      let who: string | null = wholeName(name) ? name : null;
      const before = search.problems.length;
      // The LinkedIn alone first (user, 2026-12-09): who it is, where they work, any email or phone on it.
      let read = '';
      const asks: string[] = [];
      if (c.linkedin) {
        const linkedin = c.linkedin;
        const profile = await attempt(search, userId, 'icypeas', (key) => icypeasProfile(key, linkedin));
        if (search.problems.length > before) return;
        if (!profile) {
          read = 'Icypeas does not know this LinkedIn. ';
        } else {
          const at = profile.company ?? profile.domain;
          const job = where.company ?? where.domain;
          if (job && profile.employers.length && !atEither(search, profile.employers, where)) {
            c.warning = `Icypeas says this LinkedIn is ${profile.name}${at ? ` at ${at}` : ''}, not ${job}. It may be another person.`;
          }
          take(search, profile, 'Icypeas', true, true);
          // Their own LinkedIn spells out the card's short name: "Ab" → "Abby Harris" (user, 2026-12-14).
          if (shortFormOf(c.name, profile.name)) c.name = profile.name;
          // The card's own LinkedIn: its full name is asked with when the card has none (a first name, a brand).
          if (isFullName(profile.name) && (!who || sameName(who, profile.name) || shortFormOf(who, profile.name))) {
            who = who && who.length >= profile.name.length ? who : profile.name;
          }
          // The employer's website, else its name ("Astor Row Tour" with no website on the LinkedIn).
          const employer = profile.domain ?? profile.company;
          if (employer) asks.push(employer);
          const found = [profile.email, profile.phone].filter(Boolean).join(' and ');
          if (found) {
            search.note = `Icypeas read this LinkedIn: ${profile.name}${at ? ` at ${at}` : ''}, with ${found}.`;
            return;
          }
          read = `Icypeas read this LinkedIn: ${profile.name}${at ? ` at ${at}` : ''}, no email on it. `;
        }
      }
      // The websites first (the company's, the job's when the card's is another, the one a service before told), then
      // the companies' names, then their employer's from the LinkedIn (a miss costs nothing).
      const name1 = (co: Where | null) => (co?.company ? (companyForms(co.company)[0] ?? co.company) : null);
      const places = [...new Set([where.domain, search.also?.domain, ...search.learned, name1(where), name1(search.also), ...asks].filter((v): v is string => Boolean(v)))];
      if (!who && !places.length) {
        search.note = `${read}Icypeas needs the company or its website to look further.`;
        return;
      }
      // A one-word name ("Markos"): the full one at the company, by Icypeas' people search of that first name.
      const short = !who && cardName && !nameParts(cardName).last ? nameParts(cardName).first : null;
      if (!who && (near.domain || near.company)) {
        const people = (await attempt(search, userId, 'icypeas', (key) => icypeasPeople(key, near, { firstname: short }))) ?? [];
        if (search.problems.length > before) return;
        const person = short ? people.find((p) => sameFirstName(p.name, cardName)) : best(people, search.lookup.name);
        if (person && take(search, person, 'Icypeas')) who = person.name;
        if (person && !near.domain) c.sure = false;
      }
      // Still no full name: the one its LinkedIn's address spells, else the first name alone (Icypeas allows it). Possible only.
      let asked = '';
      if (!who && c.linkedin) {
        const spelled = spelledName(c.linkedin, cardName);
        if (spelled) [who, asked] = [spelled, `the name ${spelled} its LinkedIn’s address spells`];
      }
      if (!who && short) [who, asked] = [short, `the first name ${short} alone`];
      if (!who) {
        search.note = `${read}Icypeas needs the person’s full name: its people search at ${near.domain ?? near.company} found nobody at the top.`;
        return;
      }
      // A service found their email already: nothing to add (an AI's "not checked" one, or a possible match's, is
      // looked again, 2026-12-16).
      if (settledEmail(c)) return;
      if (!places.length) {
        search.note = `${read}Icypeas needs the company or its website to look for the email.`;
        return;
      }
      const missed: string[] = [];
      const possible = c.warning?.startsWith('Possible match') ? c.warning : null;
      for (const at of places) {
        const found = await attempt(search, userId, 'icypeas', (key) => icypeasEmail(key, who!, at));
        if (!found) return;
        // Icypeas' email is checked by the mail server: it is shown, an AI's one before stays in the list.
        if (found.email && take(search, { name: who, email: found.email }, 'Icypeas', true)) {
          if (asked) c.sure = false;
          // Their own full name at their company: no longer only a possible match (its email stays in the list).
          else if (possible) c.warning = null;
          search.note = `${read}Icypeas found ${found.email} for ${who} at ${at}${asked ? ` (asked with ${asked}: check it is them)` : ''}.${missed.length ? ` (Nothing at ${missed.join(', ')}.)` : ''}`;
          return;
        }
        missed.push(`${at} (${found.said})`);
      }
      search.note = `${read}Icypeas has no email for ${who}: asked at ${missed.join(', then ')}.`;
      return;
    }
    case 'prospeo': {
      // The job's own contact: the client who posted it, by their full name, as on a person's card.
      const poster = !search.person && !c.name && isFullName(search.lookup.name) ? search.lookup.name : null;
      const who = name ?? poster;
      // No LinkedIn and no full name ("Ben", or the job's own contact): Prospeo's people search at the company.
      if (!c.linkedin && !isFullName(who)) return prospeoAtCompany(search, userId, where, null);
      const finds = search.key?.finds ?? 'email';
      // No LinkedIn and no company: the full name alone, near the client (Upwork's city).
      if (!c.linkedin && !where.company && !where.domain) {
        c.warning = null;
        if (!wholeName(who)) {
          search.note = 'Prospeo needs the person’s LinkedIn, or the company or its website.';
          return;
        }
        const other = await prospeoElsewhere(search, userId, who, nearOf(search), { ids: [], linkedins: [] }, 'No company is known for them.');
        if (other) search.note = other.note || `Prospeo needs the company, or the client’s city to look ${who} up by the name alone.`;
        return;
      }
      const problemsBefore = search.problems.length;
      const ask = (linkedin: string | null, linkedinOnly = false, as: string | null = who, place: Where = where) =>
        attempt(search, userId, 'prospeo', (key) =>
          prospeoPerson(
            key,
            { name: as ?? search.lookup.name ?? '', domain: place.domain, company: place.company, companyLinkedin: place.linkedin ?? null, linkedin, linkedinOnly },
            search.key?.finds ?? 'email',
          ),
        );
      const byLinkedin = Boolean(c.linkedin);
      // Prospeo looks again now: its old doubt, if any, goes.
      c.warning = null;
      // 1. The LinkedIn with the full name and the website (all three when known), else 2. the LinkedIn alone.
      let person = await ask(c.linkedin);
      // All three missed (a website the person has left can spoil it): 2. the LinkedIn alone. A miss costs no credit.
      if (byLinkedin && !person && search.problems.length === problemsBefore && isFullName(who) && where.domain) {
        person = await ask(c.linkedin, true);
      }
      // No LinkedIn, not at the card's own company: the full name at the job's company (2026-12-16).
      if (!byLinkedin && !person && search.problems.length === problemsBefore && search.also) person = await ask(null, false, who, search.also);
      // A card with one name, its LinkedIn unknown to Prospeo: the full name its LinkedIn's address spells ("Eliza" →
      // "Elizabeth Earley", 2026-12-16) for the asks by the name. Whatever it finds is a possible match.
      const spelled = byLinkedin && !person && search.problems.length === problemsBefore && !isFullName(who) ? spelledName(c.linkedin, search.person?.name ?? c.name) : null;
      const asName = isFullName(who) ? who : spelled;
      let byName = false;
      const at = where.company ?? where.domain;
      // The LinkedIn unknown to Prospeo: the full name at the company instead, then at the job's when the card's is another (no match costs nothing).
      if (byLinkedin && !person && search.problems.length === problemsBefore && asName && at) {
        let other = await ask(null, false, asName);
        if (!other && search.also && search.problems.length === problemsBefore) other = await ask(null, false, asName, search.also);
        if (other) {
          person = other;
          byName = true;
          if (other.linkedin && c.linkedin && other.linkedin.toLowerCase() !== c.linkedin.toLowerCase() && sameName(other.name, asName)) {
            c.warning = `Prospeo does not know this LinkedIn, but found ${other.name} at ${other.employer ?? at} with another LinkedIn: ${other.linkedin}. Check which one is right.`;
          }
        }
      }
      // Found by the LinkedIn, at another company: still them. Prospeo's company is often an old one (user, 2026-12-09:
      // "the person info of prospeo is not current status, so company is different is okay"): said, not a warning.
      // The card's own company and the job's both count (2026-12-16).
      const oldEmployer =
        byLinkedin && !byName && person && at && person.employers.length && !atEither(search, person.employers, where) ? (person.employer ?? person.employers[0]!) : null;
      // Found by the LinkedIn with nothing tying it to the job (no company known, or none in common): under another
      // surname, or in another country than the client and the card, it may be someone else's LinkedIn (real job,
      // 2026-12-09: "Isabelle Da Silva" of Winter Garden; the LinkedIn an AI gave is Prospeo's "Isabelle Fps" of Rio
      // de Janeiro). Said on the card, and that record's job title is not taken.
      const confirmed = Boolean(at && person?.employers.length && atEither(search, person.employers, where));
      const doubt = byLinkedin && !byName && person && !c.warning && !confirmed ? linkedinDoubt(person, who, search) : null;
      if (doubt) c.warning = doubt;
      // Their record at the company: its website, for the next service (Icypeas asks the email there).
      if (person && confirmed) learn(search, person.employers);
      // The LinkedIn and the full name unknown to Prospeo at the company: its people search there, by the role ("Founder").
      if (!person && search.problems.length === problemsBefore && at) {
        return prospeoAtCompany(search, userId, where, { name: isFullName(who) ? who : null, linkedin: byLinkedin ? c.linkedin : null }, spelled);
      }
      // The LinkedIn unknown (or without a mobile) and no company: the full name alone, near the client or their LinkedIn's record.
      if (!person && search.problems.length === problemsBefore && byLinkedin && wholeName(asName)) {
        const missedText = `Prospeo has no ${finds === 'phone' ? 'mobile (the key is set to Phone)' : 'match'} for this LinkedIn.`;
        const other = await prospeoElsewhere(search, userId, asName, nearOf(search), { ids: [], linkedins: [c.linkedin] }, missedText);
        if (other) search.note = [missedText, spelled ? `Its address spells the name ${spelled}.` : '', other.note].filter(Boolean).join(' ');
        return;
      }
      // Its email and phone are the newest: they are shown, the ones known before stay in the lists.
      const sameAsAsked = byLinkedin && !byName;
      // Asked by the name, Prospeo gave a similar one ("Ben Desmarez" for "Benjamin Desmarez"): kept, and said why it is only possible.
      // Only the first or the last name the same: "John Smith" for "Jane Doe" is someone else, never taken.
      const lastSame = (a: string, b: string) => isFullName(a) && lastKey(a) === lastKey(b);
      const named = spelled ?? c.name ?? poster;
      const similar = Boolean(
        person && !sameAsAsked && named && !sameName(named, person.name) && (sameFirstName(named, person.name) || lastSame(named, person.name)) && (person.phone || person.email),
      );
      if (person && similar) {
        c.warning = `Possible match: asked for ${named} at ${at}, Prospeo gave ${person.name}${person.title ? ` (${person.title})` : ''}${person.employer ? ` at ${person.employer}` : ''}, a similar name. It may be another person.`;
        c.sure = false;
      }
      // Asked for the poster by name, Prospeo gave another name: someone else, never taken.
      const someoneElse = Boolean(person && poster && !sameAsAsked && !similar && !sameName(poster, person.name));
      const got =
        person && !someoneElse && (person.phone || person.email || person.linkedin) && take(search, doubt ? { ...person, title: null } : person, 'Prospeo', true, sameAsAsked || similar);
      if (got && byName && !search.note) search.note = `Prospeo does not know this LinkedIn: found by the name at ${at}.`;
      // Asked by the name its LinkedIn's address spells: only possible, said.
      if (got && byName && spelled) {
        c.sure = false;
        search.note = `${search.note} The name ${spelled} was read from their LinkedIn’s address: check it is them.`;
      }
      // Them (the job's company is on their record), but the email is at the company Prospeo says they work at now
      // (real job, 2026-12-09: RadBytes' co-founder, his email at his NHS hospital trust): said, not hidden.
      const emailHost = person?.email?.split('@')[1]?.toLowerCase() ?? null;
      if (got && sameAsAsked && confirmed && emailHost && person?.employer && !c.warning && !FREE_MAIL.test(emailHost) && !atEither(search, [person.employer], where) && !atEither(search, [emailHost], where)) {
        search.note ??= `The email Prospeo has for ${person.name} is at ${person.employer} (${emailHost}), where Prospeo says they work now, not at ${at}.`;
      }
      // An email at another company than theirs: never taken as their company's website later (`siteOfEmails`, 2026-12-16).
      if (got && at && emailHost && !FREE_MAIL.test(emailHost) && !hostAt(search, emailHost, where)) awayHost(c, emailHost);
      if (!got && search.problems.length === problemsBefore) {
        const asked = byName || (byLinkedin && isFullName(asName) && at)
          ? `this LinkedIn, nor for ${asName} at ${at}`
          : byLinkedin
            ? 'this LinkedIn'
            : [who, where.domain ?? where.company].filter(Boolean).join(' at ');
        search.note = !person
          ? `Prospeo has no ${search.key?.finds === 'phone' ? 'mobile (the key is set to Phone)' : 'match'} for ${asked}.`
          : person.email || person.phone || someoneElse
            ? `Prospeo found ${person.name}, not this person: nothing taken.`
            : `Prospeo found ${person.name}, without an email or phone.${person.emailSaid ? ` Its answer: ${person.emailSaid}.` : ''}`;
      } else if (got && person && !person.email && person.noEmail) {
        // The phone came without an email: say whose fault, so it is not taken for a lost one.
        search.note =
          person.noEmail === 'hidden'
            ? `Prospeo has an email for ${person.name} but did not reveal it.`
            : `Prospeo has no email for ${person.name}${person.phone ? ' (only the phone)' : ''}.${person.emailSaid ? ` Its answer: ${person.emailSaid}.` : ''}`;
      }
      // Said on the card as its warning (user, 2026-12-09: "warning is okay, but you must show the warning info"),
      // with everything found shown under it. A doubt about the LinkedIn itself (name, country) goes first.
      if (got && person && oldEmployer) {
        const host = person.email && !worksAt([emailHost ?? ''], where) ? ` The email is at ${emailHost}.` : '';
        c.warning ??= `Prospeo’s record of this LinkedIn has ${person.name} at ${oldEmployer}, not ${at}: Prospeo’s company may be an old one.${host}`;
      }
      // Them, but this record of Prospeo's has no email (or mobile): their other records, by the full name, near this one.
      let lacking = person && !(finds === 'phone' ? person.phone : person.email);
      const them = person && !someoneElse && !similar && (sameAsAsked || (who !== null && sameName(person.name, who)));
      // A LinkedIn that may be someone else's: the card's own name, near the client only (not that record's place).
      const themName = doubt ? (wholeName(who) ? who : null) : person && wholeName(person.name) ? person.name : wholeName(who) ? who : null;
      // Their LinkedIn's record is at another company, without an email: the LinkedIn's full name at the job's company
      // (a possible email there; real card, 2026-12-09: Andre Alexopoulos, at SMSGlobal for Prospeo, CEO of BIQc on
      // Upwork). One enrich; a miss costs no credit.
      if (person && lacking && them && themName && oldEmployer && search.problems.length === problemsBefore) {
        const there0 = await ask(null, false, themName);
        // Not at the card's own company: at the job's (2026-12-16).
        const there = there0 ?? (search.also && search.problems.length === problemsBefore ? await ask(null, false, themName, search.also) : null);
        const value = there && (finds === 'phone' ? there.phone : there.email);
        if (there && value && sameName(there.name, themName) && !(there.prospeoId && there.prospeoId === person.prospeoId)) {
          take(search, { name: c.name ?? there.name, title: null, email: there.email, phone: there.phone, linkedin: c.linkedin ? null : there.linkedin }, 'Prospeo', true, true);
          if (!where.domain) c.sure = false;
          const own = there.linkedin && c.linkedin && bareUrl(there.linkedin) !== bareUrl(c.linkedin) ? ` (Prospeo lists them there with another LinkedIn: ${there.linkedin})` : '';
          search.note = [search.note, `By the name, Prospeo found ${there.name} at ${there.employer ?? at}${own}: the ${finds === 'phone' ? 'mobile' : 'email'} is from there.`].join(' ');
          lacking = false;
        }
      }
      if (person && lacking && them && themName && search.problems.length === problemsBefore) {
        const record = person.employer ? ` at ${person.employer}` : '';
        const what = finds === 'phone' ? 'mobile' : 'email';
        const other = await prospeoElsewhere(
          search,
          userId,
          themName,
          nearOf(
            search,
            doubt
              ? []
              : [
                  ...(person.place ? [{ place: person.place, label: `Prospeo’s record of them${record}` }] : []),
                  ...(person.companyPlace ? [{ place: person.companyPlace, label: person.employer ?? 'their company' }] : []),
                ],
          ),
          doubt ? { ids: [person.prospeoId], linkedins: [] } : { ids: [person.prospeoId], linkedins: [person.linkedin, c.linkedin] },
          doubt ? `Prospeo has no ${what} for this LinkedIn, which may be someone else’s.` : `Prospeo has no ${what} for ${themName}${record}.`,
          where,
        );
        if (other?.note) search.note = [search.note ?? `Prospeo has no ${finds === 'phone' ? 'mobile' : 'email'} for ${themName}${record}.`, other.note].join(' ');
      }
      return;
    }
  }
}

/**
 * An AI's email at another company's domain than the person's (`otherCompanyEmail`), with what tells it: the
 * person's company and website, the job's, their name, and the page the AI found it on.
 */
export const awayEmail = (details: Pick<FoundDetails, 'email' | 'emailSource'>, at: EmailContext) =>
  details.email && !isGenericEmail(details.email) && otherCompanyEmail(details.email, { ...at, source: details.emailSource ?? null }) ? details.email : null;

/**
 * What an AI found, kept as "not checked": it fills only what is empty. An email at another company's domain
 * (their old employer's, a namesake's) is kept in the list, never shown as theirs (2026-12-16); `at` tells it.
 */
export function takeDetails(contact: UpworkContact, details: FoundDetails, site: AiSite, forPerson: boolean, at: EmailContext = {}): boolean {
  const before = JSON.stringify(withAll(contact));
  if (!forPerson) {
    if (details.name && (!contact.name || sameName(contact.name, details.name))) contact.name ??= details.name;
    contact.title ??= details.title;
  }
  // A shared inbox ("clients@", "sales@") is the company's, never the person's own email (real ChatGPT answers, 2026-12-09).
  const shared = details.email && isGenericEmail(details.email) ? details.email : null;
  const away = awayEmail(details, at);
  const hadEmail = Boolean(contact.email);
  contact.email ??= shared || away ? null : details.email;
  if (!hadEmail && contact.email) contact.emailBy = `${AI_NAMES[site]} (not checked)`;
  contact.phone ??= details.phone;
  contact.linkedin ??= details.linkedin;
  if (shared && !forPerson) contact.companyEmail ??= shared;
  else if (shared) withAll(contact, { emails: [shared] });
  if (away) {
    withAll(contact, { emails: [away] });
    awayHost(contact, away.split('@')[1]!);
  }
  if (!forPerson) {
    contact.companyEmail ??= details.companyEmail;
    contact.companyPhone ??= details.companyPhone;
    contact.companyLinkedin ??= details.companyLinkedin;
    // The company's website it found (2026-12-16): the next searches ask there (`lookupOf`).
    contact.website ??= details.companyWebsite ?? null;
  }
  withAll(contact, { emails: details.moreEmails, phones: details.morePhones });
  const changed = JSON.stringify(contact) !== before;
  if (changed) add(contact, `${AI_NAMES[site]} (not checked)`);
  return changed;
}

// ------------------------------------------------------------------ keeping what was typed

/** What was typed in by hand stays; the search fills in the rest, for the same person only. */
export function keepManual(before: UpworkContact | null, found: UpworkContact): UpworkContact {
  if (!before || before.mode !== 'manual') return found;
  const same = !before.name || !found.name || sameName(before.name, found.name);
  const base: UpworkContact = same ? found : { ...found, name: null, title: null, email: null, phone: null, linkedin: null };
  const kept = Object.fromEntries(Object.entries(before).filter(([, value]) => value !== null)) as Partial<UpworkContact>;
  return withAll({
    ...base,
    ...kept,
    emails: [...(before.emails ?? []), ...(base.emails ?? [])],
    phones: [...(before.phones ?? []), ...(base.phones ?? [])],
    sure: before.sure && found.sure,
    sources: [...new Set([...before.sources, ...base.sources])],
  });
}

// ------------------------------------------------------------------ starting, and ending

export interface StartContactInput {
  service?: SearchService | null;
  personId?: string | null;
  via?: 'api' | 'tab' | null;
  /** Search again, though a contact of this client was found for another job. */
  again?: boolean;
  /** The key to use this one time (`keys/key-access.ts`); left out: the user's choice. */
  keyId?: string | null;
  /** An AI in a new window: waits in betaU's queue (one of several searches started at once). */
  queue?: boolean;
}

export interface Started {
  /** A question for the AI in a new tab: the website hands its id to betaU. */
  task: { id: string; site: AiSite } | null;
  /** Settles when a search run here has ended (the tests wait on it). */
  done: Promise<void>;
}

const NOTHING_RUNS: Started = { task: null, done: Promise.resolve() };

/**
 * Find contact info for every person of the job (the Jobs list's click, "All
 * people" on My profile), one search each; a person being searched is left
 * alone. No people yet: the company's poster, CEO or founder. An AI in a new
 * window: the searches wait in betaU's queue and are asked one after another
 * (`task` is the first, for the page to hand to betaU at once).
 */
export async function startContactAll(
  userId: string,
  jobId: string,
  input: Pick<StartContactInput, 'service' | 'via' | 'keyId'>,
): Promise<Started> {
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId }, select: { people: true } });
  const people = peopleOf(job.people).filter((person) => person.contact.status !== 'finding');
  if (peopleOf(job.people).length === 0) return startContact(userId, jobId, { ...input, personId: null });
  const runs: Started[] = [];
  for (const person of people) runs.push(await startContact(userId, jobId, { ...input, personId: person.id, queue: true }));
  return {
    task: runs.find((run) => run.task)?.task ?? null,
    done: Promise.all(runs.map((run) => run.done)).then(() => undefined),
  };
}

/** Called when a search ends, for the user who started it (Telegram); set by `telegram/upwork-alerts.ts`. */
export const searchHooks: {
  ended?: (event: { userId: string; jobId: string; kind: 'contact' | 'linkedin'; status: SearchStatus; title: string }) => Promise<void>;
} = {};

export async function searchEnded(userId: string, jobId: string, kind: 'contact' | 'linkedin', status: SearchStatus) {
  if (!searchHooks.ended || (status !== 'found' && status !== 'not_found')) return;
  const job = await prisma.upworkJob.findUnique({ where: { id: jobId }, select: { title: true } });
  await searchHooks.ended({ userId, jobId, kind, status, title: job?.title ?? '' }).catch((error: unknown) =>
    logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Upwork: a search alert was not sent'),
  );
}

/** Where a search is kept: the job's own contact, or one person's. */
interface Target {
  jobId: string;
  personId: string | null;
  /** When it started: only that search may end it (a newer one wins). */
  at: string;
  /** Who runs it (the activity log), and the contact it started from (what they see: `startingContact`). */
  userId?: string;
  seen?: UpworkContact | null;
  /** A restricted user's (`activity.ts`): what it finds is added to the shared contact, never over it. */
  restricted?: boolean;
}

/**
 * Where `userId`'s search starts: the contact as they see it. A restricted user (2026-12-21) sees only what their
 * own searches found, so someone else's email never makes their search "already has an email".
 */
export async function startingContact(userId: string | null | undefined, jobId: string, shared: UpworkContact | null): Promise<{ contact: UpworkContact | null; restricted: boolean }> {
  if (!userId || !(await isRestricted(userId))) return { contact: shared, restricted: false };
  const own = (await ownFinds(userId, [jobId])).get(jobId) ?? emptyOwn();
  return { contact: seenContact(shared, own), restricted: true };
}

/** A search ended: noted for the admin's Activity page, with what it brought. */
async function noteContactSearch(target: Target, outcome: { status: SearchStatus; message: string | null; by: string; contact?: UpworkContact | null; found?: FoundDetails | null; services?: string[] }) {
  if (!target.userId) return;
  const values = newValues(outcome.contact ?? null, target.seen ?? null);
  const linkedin = outcome.found?.linkedin;
  if (linkedin && !values.linkedins.some((one) => one.toLowerCase() === linkedin.toLowerCase())) values.linkedins.push(linkedin);
  const service = serviceOfBy(outcome.by);
  await recordSearch({
    userId: target.userId,
    kind: 'contact',
    service,
    services: outcome.services?.length ? outcome.services : [service],
    jobId: target.jobId,
    personId: target.personId,
    status: outcome.status,
    values,
    via: viaOfBy(outcome.by),
    message: outcome.message,
    startedAt: target.at,
  });
}

/** Ends a search: what was found, and where it stands. A contact typed in meanwhile, or a newer search, wins. */
export async function endContact(
  target: Target,
  outcome: { status: SearchStatus; message: string | null; by: string; contact?: UpworkContact | null; found?: FoundDetails | null; services?: string[] },
): Promise<boolean> {
  const restricted = target.restricted ?? (await isRestricted(target.userId));
  const ended = await endContactRow(target, outcome, restricted);
  if (ended) await noteContactSearch(target, outcome);
  return ended;
}

async function endContactRow(
  target: Target,
  outcome: { status: SearchStatus; message: string | null; by: string; contact?: UpworkContact | null; found?: FoundDetails | null },
  restricted: boolean,
): Promise<boolean> {
  if (!target.personId) {
    // A restricted user's search started from what they see: what it found is added to the shared contact.
    const shared = restricted && outcome.contact ? savedContact((await prisma.upworkJob.findUnique({ where: { id: target.jobId }, select: { contact: true } }))?.contact ?? null) : null;
    const contact = outcome.contact ? (restricted ? mergeContact(shared, outcome.contact) : outcome.contact) : null;
    const data: Prisma.UpworkJobUpdateManyMutationInput = {
      contactStatus: outcome.status,
      contactMessage: outcome.message,
      contactBy: outcome.by,
      contactAt: new Date(),
      ...(contact ? { contact: asJson(contact) } : {}),
    };
    const { count } = await prisma.upworkJob.updateMany({
      where: { id: target.jobId, contactStatus: 'finding', contactAt: new Date(target.at) },
      data,
    });
    // The client keeps the contact found (`clients.ts`).
    if (count === 1) await jobWritten(target.jobId);
    return count === 1;
  }
  return withJobLock(target.jobId, async (tx, job) => {
    const people = peopleOf(job.people);
    const person = people.find((p) => p.id === target.personId);
    if (!person || person.contact.status !== 'finding' || person.contact.at !== target.at) return false;
    // Only a name and a place in the job itself (a website an AI found before does not count): "possible".
    const shown = { ...factsOf(job), website: resolveLookup({ ...lookupOf(job), found: null }).domain };
    if (outcome.found) takePerson(person, outcome.found, onlyNameAndPlace(shown, personFacts(person, job)));
    // Their own LinkedIn read by a service spells out the card's short name: "Ab" → "Abby Harris" (user, 2026-12-14).
    const full = outcome.contact?.name;
    if (full && person.linkedin && outcome.contact?.linkedin === person.linkedin && shortFormOf(person.name, full)) person.name = full;
    // A service's doubt about who this is (Prospeo: "this LinkedIn is Nash Ogden at TargetBay, not Factual Minds")
    // makes the person a weak match, and a search that no longer doubts it makes them as before.
    if (outcome.contact) person.weak = outcome.contact.warning ?? null;
    person.contact = {
      status: outcome.status,
      message: outcome.message,
      at: new Date().toISOString(),
      by: outcome.by,
      info: outcome.contact ? (restricted ? mergeContact(person.contact.info, outcome.contact) : outcome.contact) : person.contact.info,
    };
    await tx.upworkJob.update({ where: { id: target.jobId }, data: { people: peopleJson(people) } });
    return true;
  });
}

/**
 * What an AI found in a person's own search, onto their card: the fuller name
 * ("Syed" → "Syed R."), their title and LinkedIn. Found from a name and a place
 * alone, or not sure ("possible"): the card says "possible", with the AI's reason,
 * as Find people marks such a person.
 */
export function takePerson(person: UpworkPerson, found: FoundDetails, guess: boolean): void {
  // Someone else's name: their details are on the contact (as before), not on this card.
  if (found.name && !samePerson(person.name, found.name)) return;
  let changed = false;
  if (found.name && found.name.length > person.name.length) {
    person.name = found.name;
    changed = true;
  }
  if (found.linkedin && !person.linkedin) {
    person.linkedin = found.linkedin;
    changed = true;
  }
  person.title ??= found.title;
  // Their company and its website, and whether they still work at the client's company (2026-12-16): the next
  // contact searches ask there first (`placesFor`).
  if (found.company && realCompany(found.company)) person.company ??= found.company;
  person.website ??= found.companyWebsite ?? null;
  if (found.atClient) person.atClient = found.atClient;
  if (changed && (guess || found.match !== 'strong')) {
    const reason = found.reason ?? 'LinkedIn profile found';
    person.match = 'possible';
    person.reason = guess && !reason.includes(GUESS_REASON) ? `${reason} · ${GUESS_REASON}` : reason;
  }
}

/** The website's company details, from a person's search, onto the job's own contact (never over what is there). */
async function companyDetails(jobId: string, found: UpworkContact) {
  if (!found.companyEmail && !found.companyPhone && !found.companyLinkedin) return;
  await withJobLock(jobId, async (tx, job) => {
    if (job.contactStatus === 'finding') return;
    const contact = savedContact(job.contact) ?? { ...EMPTY_CONTACT, sources: [] };
    contact.companyEmail ??= found.companyEmail;
    contact.companyPhone ??= found.companyPhone;
    contact.companyLinkedin ??= found.companyLinkedin;
    add(contact, 'Website');
    await tx.upworkJob.update({
      where: { id: jobId },
      data: {
        contact: asJson(contact),
        ...(job.contactStatus ? {} : { contactStatus: 'found', contactAt: new Date(), contactBy: 'website' }),
      },
    });
  });
}

/** Marks the search started (the job's own contact, or one person's), unless one runs already. */
export async function claimContact(
  jobId: string,
  personId: string | null,
  by: string,
  userId?: string,
): Promise<{ target: Target; person: UpworkPerson | null; before: UpworkContact | null } | null> {
  const claimed = await claimContactRow(jobId, personId, by);
  if (!claimed || !userId) return claimed;
  const { contact, restricted } = await startingContact(userId, jobId, claimed.before);
  return { ...claimed, before: contact, target: { ...claimed.target, userId, seen: contact, restricted } };
}

async function claimContactRow(jobId: string, personId: string | null, by: string): Promise<{ target: Target; person: UpworkPerson | null; before: UpworkContact | null } | null> {
  const at = new Date();
  if (!personId) {
    const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
    if (isRunning({ status: job.contactStatus, message: job.contactMessage, at: job.contactAt, by: job.contactBy })) return null;
    const { count } = await prisma.upworkJob.updateMany({
      where: { id: jobId, contactStatus: job.contactStatus, contactAt: job.contactAt },
      data: { contactStatus: 'finding', contactMessage: null, contactAt: at, contactBy: by },
    });
    return count === 1 ? { target: { jobId, personId: null, at: at.toISOString() }, person: null, before: savedContact(job.contact) } : null;
  }
  return withJobLock(jobId, async (tx, job) => {
    const people = peopleOf(job.people);
    const person = people.find((p) => p.id === personId);
    if (!person) throw new NotFoundError('No such person on this job.');
    if (isRunning(person.contact)) return null;
    person.contact = { ...person.contact, status: 'finding', message: null, at: at.toISOString(), by };
    await tx.upworkJob.update({ where: { id: jobId }, data: { people: peopleJson(people) } });
    return { target: { jobId, personId, at: at.toISOString() }, person, before: person.contact.info };
  });
}

/**
 * Starts Find contact info for the job (`jobId`: the shared job) by `userId`,
 * with their chosen service or AI. Returns at once; a second click while one
 * runs waits for that one.
 */
export async function startContact(userId: string, jobId: string, input: StartContactInput): Promise<Started> {
  const choices = await upworkChoices(userId);
  const service = input.service ?? choices.defaultService;
  if (!service) throw new BadRequestError('Choose a service for Find contact info first.');
  const personId = input.personId ?? null;

  if (isAiSite(service)) {
    // Find contact info with an AI is a method of its own: the window, unless the user put a key on it (`methods.ts`).
    const route = await routeFor(userId, 'contactAi', { site: service, via: input.via ?? null, keyId: input.keyId ?? null });
    const via = route?.via ?? 'tab';
    if (via === 'tab') {
      const { startTabSearch } = await import('./ai-tasks.js');
      return startTabSearch(userId, jobId, { kind: 'contact', site: service, personId, auto: input.queue === true });
    }
    const claimed = await claimContact(jobId, personId, byText(service, 'api'), userId);
    if (!claimed) return NOTHING_RUNS;
    const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
    const question = contactQuestion(factsOf(job), claimed.person ? personFacts(claimed.person, job) : null);
    const done = (async () => {
      const keyed = route?.key ? (route as Route & { key: ResolvedKey }) : null;
      if (!keyed) {
        await endContact(claimed.target, { status: 'failed', message: `No ${AI_NAMES[service]} API key on My profile.`, by: byText(service, 'key') });
        return;
      }
      try {
        // The model and effort chosen for Find contact info.
        const api = keyed.api;
        // The route's key, else (no credits, too many requests, refused) its owner's next ones.
        const details = await onRouteKeys(keyed, userId, async (key) => {
          const answer = await askWithWebSearch(service, key.key, [{ role: 'user', text: question }], 'deep', api);
          const details = parseContactAnswer(answer);
          if (details) return details;
          const again = await askWithWebSearch(
            service,
            key.key,
            [
              { role: 'user', text: question },
              { role: 'assistant', text: answer },
              { role: 'user', text: FIX_QUESTION },
            ],
            'deep',
            api,
          );
          return parseContactAnswer(again);
        });
        afterUse(keyed.key, AI_KEY_SERVICE[service], userId);
        await reportWorks(userId, service);
        const status = await applyDetails(claimed.target, claimed.before, details, service, byText(service, 'api'));
        await searchEnded(userId, jobId, 'contact', status);
      } catch (error) {
        // The key that failed last was noted by `onRouteKeys`.
        const keyFailed = error instanceof AiKeyError;
        const problem = problemOfAiError(error);
        if (problem) await reportProblem(userId, problem, service);
        const message = error instanceof AiKeyError || error instanceof AiError ? error.message : 'The search failed. Try again.';
        if (!keyFailed && !(error instanceof AiError)) logger.error({ err: error, jobId }, 'Find contact info with an AI failed');
        await endContact(claimed.target, { status: 'failed', message, by: byText(service, keyFailed ? 'key' : 'api') });
      }
    })().catch((error: unknown) => logger.error({ err: error, jobId }, 'Find contact info could not be saved'));
    return { task: null, done };
  }

  // Picked or chosen before the search is claimed: a key that cannot be used is a 400, not a failed search.
  const owned = await keysToTry(userId, 'upwork', service, input.keyId);
  const claimed = await claimContact(jobId, personId, service, userId);
  if (!claimed) return NOTHING_RUNS;
  // A restricted user never gets another job's contact for free: it is someone else's find.
  const done = runService(userId, claimed, service, input.again === true || claimed.target.restricted === true, owned).catch((error: unknown) =>
    logger.error({ err: error, jobId }, 'Find contact info could not be saved'),
  );
  return { task: null, done };
}

export function personFacts(person: UpworkPerson, job: JobRow): PersonFacts {
  return { name: person.name, title: person.title, company: person.company ?? factsOf(job).company, linkedin: person.linkedin };
}

/** An AI's answer onto the job's contact or the person's. Returns where it stands. */
export async function applyDetails(
  target: Target,
  before: UpworkContact | null,
  details: FoundDetails | null,
  site: AiSite,
  by: string,
): Promise<SearchStatus> {
  if (!details) {
    await endContact(target, { status: 'failed', message: `${AI_NAMES[site]}’s answer was not the JSON asked for. Try again.`, by });
    return 'failed';
  }
  const contact: UpworkContact = { ...EMPTY_CONTACT, ...(before ?? {}), sources: [...(before?.sources ?? [])], mode: before?.mode ?? 'easy' };
  const job = await prisma.upworkJob.findUnique({ where: { id: target.jobId } });
  const at = job ? emailContext(job, target.personId) : {};
  const changed = takeDetails(contact, details, site, Boolean(target.personId), at);
  const away = awayEmail(details, at);
  const status: SearchStatus = reachable(contact) ? 'found' : 'not_found';
  await endContact(target, {
    status,
    // The warning about AI details is on My profile, not on each job.
    message: changed
      ? away
        ? `${AI_NAMES[site]}’s email ${away} is at another company’s website (${away.split('@')[1]}): kept in the list, not shown as theirs.`
        : null
      : reachable(before)
        ? `${AI_NAMES[site]} found nothing new.`
        : `${AI_NAMES[site]} found no contact details on a public page.`,
    by,
    contact,
    found: details,
  });
  return status;
}

/** What tells whose company an AI's email is at, for a job's own contact or one of its people (`otherCompanyEmail`). */
function emailContext(job: JobRow, personId: string | null): EmailContext {
  const { domain, company } = resolveLookup(lookupOf(job));
  const person = personId ? peopleOf(job.people).find((p) => p.id === personId) : null;
  return { companies: [person?.company, company], domains: [person?.website, domain], name: person?.name ?? job.clientName };
}

/** Hosts of a contact's emails at another company: kept on it, and the one its warning names ("The email is at x."). */
const awayHosts = (contact: UpworkContact | null) => [
  ...(contact?.elsewhere ?? []),
  ...[...(contact?.warning ?? '').matchAll(/\bThe email is at ([a-z0-9.-]+\.[a-z]{2,})\b/gi)].map((m) => m[1]!.toLowerCase()),
];

/**
 * The website from the company emails found before, when none is known: an AI's "manager@decodingmoneyserenity.com"
 * (real job, 2026-12-09) gives Prospeo the website for the full name and its people search. Only the searched one's
 * own emails (a card's: its own; the job's contact: its own and its cards' at no other company), never free mail, a
 * shared host, or a host a service said is another company's. A company known: only a site named like it (Keith
 * Bailey's email at his other company, keithbaileycommunications.com, became "the website" of Sterling Consulting Group,
 * 2026-12-15); none known: the one found most often.
 */
function siteOfEmails(contacts: Array<UpworkContact | null | undefined>, company: string | null): { domain: string; email: string } | null {
  const away = new Set(contacts.flatMap((contact) => awayHosts(contact ?? null)).map((host) => rootDomain(host)));
  const seen = new Map<string, { count: number; email: string }>();
  for (const contact of contacts) {
    if (!contact) continue;
    const emails = new Set([contact.email, contact.companyEmail, ...(contact.emails ?? [])].filter((e): e is string => Boolean(e)));
    for (const email of emails) {
      const host = domainOf(email.split('@')[1] ?? '');
      if (!host || FREE_MAIL.test(host) || isSharedHost(host)) continue;
      const site = rootDomain(host);
      if (away.has(site)) continue;
      const known = seen.get(site);
      seen.set(site, { count: (known?.count ?? 0) + 1, email: known?.email ?? email });
    }
  }
  const all = [...seen.entries()];
  const [site, found] = (company ? all.find(([site]) => namedLike(site, company)) : all.sort((a, b) => b[1].count - a[1].count)[0]) ?? [];
  return site && found ? { domain: site, email: found.email } : null;
}

/**
 * Where a card is looked for (2026-12-16): at its own company and website first when they are another company than
 * the job's (John Foley of Recharged on a Grace Auto Sales job), the job's after it, unless the AI said they are not
 * at the client's company now. The same company (any of its names), or none of its own: the job's.
 */
function placesFor(person: UpworkPerson | null, job: Where): { first: Where; also: Where | null } {
  const card: Where = { domain: domainOf(person?.website ?? null), company: person?.company ?? null, linkedin: null };
  if (!person || (!card.domain && !card.company)) return { first: job, also: null };
  if (!job.domain && !job.company) return { first: card, also: null };
  const same =
    Boolean(card.domain && job.domain && rootDomain(card.domain) === rootDomain(job.domain)) ||
    worksAt([card.company, card.domain].filter((v): v is string => Boolean(v)), job);
  if (same) return { first: { domain: job.domain ?? card.domain, company: job.company ?? card.company, linkedin: job.linkedin ?? null }, also: null };
  return { first: card, also: person.atClient === 'no' ? null : job };
}

/** The emails a job's own contact may take its website from: its own, and its cards' at no other company. */
function jobEmails(job: JobRow, jobContact: UpworkContact | null, company: string | null): Array<UpworkContact | null> {
  const cards = peopleOf(job.people).filter((p) => !p.company || (company !== null && worksAt([p.company], { domain: null, company })));
  return [jobContact, ...cards.map((p) => p.contact.info)];
}

/** After a service ran: its key's credits read again, Telegram told it works, a key that failed over said. */
async function settle(search: Search, userId: string, service: ContactService) {
  if (search.used) (search.asked ??= []).push(service);
  if (search.used && search.key) {
    afterUse(search.key, service, userId);
    if (!search.keyFailed) await reportWorks(userId, service);
  }
  if (search.replaced.length && search.key && !search.keyFailed) {
    const said = `${SERVICE_NAMES[service]} key ${search.replaced.join(', ')} failed, so key ····${search.key.last4} was used.`;
    search.note = [search.note, said].filter(Boolean).join(' ');
  }
}

/** Still no email: none found by a service, or only a possible match's ("Possible match: … It may be another person."). */
const wantsEmail = (search: Search) =>
  !(search.emailBy || serviceEmail(search.contact)) || Boolean(search.contact.warning?.startsWith('Possible match'));

/**
 * The next services for the email (My profile → Contact services, 2026-12-16; default Prospeo, then Icypeas): when
 * the one clicked found no email, each next one with a key looks, in the user's order, with all that is known now
 * (the full name, the LinkedIn, the company's website Prospeo told: Icypeas asks the email there). Each spends only
 * when it finds; a problem of one is said in the card's note and does not fail the search.
 */
async function runChain(search: Search, userId: string, clicked: ContactService, where: Where) {
  const { contactChain } = await upworkChoices(userId);
  if (!contactChain.on) return;
  for (const next of contactChain.order) {
    if (next === clicked || !wantsEmail(search)) continue;
    if (missing(next, search, where) || nothingToAdd(next, search.contact)) continue;
    const keys = await keysToTry(userId, 'upwork', next).catch(() => [] as ResolvedKey[]);
    if (!keys.length) continue;
    const before = { note: search.note, problems: search.problems.length, emailBy: search.emailBy };
    Object.assign(search, { key: keys[0], backups: keys.slice(1), replaced: [], used: false, keyFailed: false, note: undefined, emailBy: null });
    await serviceStep(search, userId, next, where);
    await settle(search, userId, next);
    const trouble = search.problems.splice(before.problems).join(' ');
    const said = trouble || search.note || (search.emailBy ? 'found the email.' : 'no email.');
    search.note = [before.note, `Then ${SERVICE_NAMES[next]}: ${said}`].filter(Boolean).join(' ');
    search.emailBy ??= before.emailBy ?? null;
  }
}

async function runService(
  userId: string,
  claimed: { target: Target; person: UpworkPerson | null; before: UpworkContact | null },
  service: ContactService,
  again: boolean,
  keys: ResolvedKey[],
) {
  const { target, person, before } = claimed;
  const owned = keys[0] ?? null;
  try {
    const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: target.jobId } });
    const lookup = lookupOf(job);
    const jobContact = savedContact(job.contact);
    // A card at another company than the job's is looked for at its own first, the job's after it (2026-12-16).
    const { first, also } = placesFor(person, { ...resolveLookup(lookup), linkedin: jobContact?.companyLinkedin ?? null });
    let { domain, company } = first;
    // No website known: the one of a company email found before, for this search only (not saved as the website).
    const siteFrom = domain ? null : siteOfEmails(person ? [before] : jobEmails(job, jobContact, company), company);
    if (siteFrom) domain = siteFrom.domain;
    const search: Search = {
      person,
      lookup,
      contact: { ...EMPTY_CONTACT, ...(before ?? {}), sources: [...(before?.sources ?? [])], mode: 'easy', sure: before?.sure ?? true },
      problems: [],
      used: false,
      key: owned,
      backups: keys.slice(1),
      replaced: [],
      also,
      learned: [],
    };
    if (person) {
      search.contact.name = person.name;
      search.contact.title ??= person.title;
      search.contact.linkedin ??= person.linkedin;
    }

    // Another job of this client: what was found there, at no cost (the job's own contact only).
    const key = job.clientKey || clientKey(job);
    if (!person && !again && (key || job.clientId) && !reachable(before)) {
      // The client's record first (`clients.ts`, kept for good), else another job of the last 90 days.
      const client = job.clientId ? await prisma.upworkClient.findUnique({ where: { id: job.clientId }, select: { contact: true, contactStatus: true } }) : null;
      const fromClient = client?.contactStatus === 'found' && reachable(savedContact(client.contact)) ? client.contact : null;
      const other =
        fromClient || !key
          ? null
          : await prisma.upworkJob.findFirst({
              where: {
                clientKey: key,
                contactStatus: 'found',
                contactAt: { gt: new Date(Date.now() - REUSE_MS) },
                id: { not: target.jobId },
                contact: { path: ['mode'], equals: 'easy' },
                ...sameAccount(job.clientUpworkId),
              },
              orderBy: { contactAt: 'desc' },
              select: { contact: true },
            });
      const known = savedContact(fromClient ?? other?.contact ?? null);
      if (known) {
        search.contact = { ...known, sources: [...known.sources], mode: 'easy' };
        if (nothingToAdd(service, search.contact)) {
          await endContact(target, {
            status: 'found',
            message: 'Already found for another job of this client.',
            by: service,
            contact: keepManual(before, search.contact),
          });
          if (key) await prisma.upworkJob.update({ where: { id: target.jobId }, data: { clientKey: key } });
          await searchEnded(userId, target.jobId, 'contact', 'found');
          return;
        }
      }
    }

    // 1. The client's website: free. For a person, only when the job's own contact never read it (a card's own
    // company's website, another company's, is read for the card; its details never go onto the job's contact).
    if (domain && (!person || also || !jobContact?.sources.includes('Website'))) {
      const site = await websiteStep(search, userId, domain);
      company ??= site?.companyName ?? null;
      if (person && site && !also) await companyDetails(target.jobId, search.contact);
    }

    // 2. The chosen service, with the key chosen (own, provided by an admin, or a user's) — when it has something to look with and to add.
    const why = missing(service, search, { domain, company });
    let message: string | null = null;
    let status: SearchStatus | null = null;
    if (!owned) {
      message = `Add your ${SERVICE_NAMES[service]} key on My profile.`;
      status = 'need_info';
    } else if (why) {
      message = why;
      status = 'need_info';
    } else if (!nothingToAdd(service, search.contact)) {
      if (!domain && company && service === 'tavily') {
        // The company's website, when only its name is known. Another company may have that name.
        const results = await attempt(search, userId, 'tavily', (key) => webSearch(key, `${company} official website`));
        const match = results?.map((r) => domainOf(r.url)).find((d) => d && !isSharedHost(d) && domainName(d) === squashCompany(company));
        if (match) {
          domain = match;
          search.contact.sure = false;
        }
      }
      await serviceStep(search, userId, service, { domain, company, linkedin: first.linkedin ?? null });
    } else {
      // Said, not left blank (real card, 2026-12-09: "Found · Icypeas" with nothing under it on Walter Craven's card).
      const has =
        service === 'hunter' ? 'an email' : service === 'tavily' ? 'a LinkedIn' : service === 'signalhire' || service === 'contactout' ? 'an email, a phone and a LinkedIn' : 'an email and a LinkedIn';
      message = `${SERVICE_NAMES[service]} was not asked: ${person ? 'this card' : 'the contact'} already has ${has}, all it finds. Nothing spent.`;
    }
    await settle(search, userId, service);
    // 3. No email yet: the next services in the user's order (My profile → Contact services), each with its own key.
    if (owned) await runChain(search, userId, service, { domain, company, linkedin: first.linkedin ?? null });

    if (person) {
      search.contact.company = null;
      search.contact.website = null;
    } else {
      search.contact.company = company;
      // The website found before (an AI's) stays: only one asked here is written (2026-12-16: a search wiped it).
      if (domain && !siteFrom) search.contact.website = `https://${domain}`;
    }
    if (siteFrom && search.used) {
      search.note = [`The website ${siteFrom.domain} was taken from the email ${siteFrom.email} found before.`, search.note].filter(Boolean).join(' ');
    }
    if (person) {
      // A person's contact keeps only their own: the company's go from the lists too.
      search.contact.emails = (search.contact.emails ?? []).filter((email) => email.toLowerCase() !== search.contact.companyEmail?.toLowerCase());
      search.contact.phones = (search.contact.phones ?? []).filter((phone) => !samePhone(phone, search.contact.companyPhone));
      search.contact.companyEmail = null;
      search.contact.companyPhone = null;
      search.contact.companyLinkedin = null;
    }
    const found = reachable(search.contact);
    const problems = search.problems.join(' ') || null;
    // The clicked service's reason (no key, nothing to look with) with what the next ones found, if any.
    const said = message ? [message, search.note].filter(Boolean).join(' ') : [problems, search.note].filter(Boolean).join(' ') || null;
    status ??= found ? 'found' : problems ? 'failed' : 'not_found';
    if (status !== 'found' && found) status = 'found';
    if (status !== 'found' && reachable(before)) {
      await endContact(target, { status: 'found', message: ['Nothing new was found.', said].filter(Boolean).join(' '), by: service, services: search.asked });
      await searchEnded(userId, target.jobId, 'contact', 'found');
      return;
    }
    await endContact(target, {
      status,
      message: said,
      by: service,
      contact: keepManual(before, search.contact),
      services: search.asked,
    });
    if (!person && key) await prisma.upworkJob.update({ where: { id: target.jobId }, data: { clientKey: key } });
    await searchEnded(userId, target.jobId, 'contact', status);
  } catch (error) {
    logger.error({ err: error, jobId: target.jobId }, 'Find contact info failed');
    await endContact(target, { status: 'failed', message: 'The search failed. Try again.', by: service });
  }
}

// ------------------------------------------------------------------ a person card (Upwork → Person cards)

type CardRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkPersonCard.findUnique>>>;

/** A card as a person for the searches: its own name, title, company and LinkedIn. */
function cardPerson(card: CardRow): UpworkPerson {
  return {
    id: card.id,
    name: card.name.trim(),
    title: card.title,
    role: null,
    company: card.company,
    location: [card.city, card.country].filter(Boolean).join(', ') || null,
    linkedin: card.linkedin,
    match: 'strong',
    reason: '',
    weak: null,
    source: null,
    foundBy: 'By hand',
    right: false,
    addedAt: card.createdAt.toISOString(),
    contact: NO_CONTACT,
  };
}

/** Marks the card's search started, unless one runs already. */
async function claimCard(cardId: string, by: string): Promise<{ at: Date; card: CardRow } | null> {
  const card = await prisma.upworkPersonCard.findUnique({ where: { id: cardId } });
  if (!card) throw new NotFoundError('No such person card.');
  if (isRunning({ status: card.contactStatus, message: card.contactMessage, at: card.contactAt, by: card.contactBy })) return null;
  const at = new Date();
  const { count } = await prisma.upworkPersonCard.updateMany({
    where: { id: cardId, contactStatus: card.contactStatus, contactAt: card.contactAt },
    data: { contactStatus: 'finding', contactMessage: null, contactAt: at, contactBy: by },
  });
  return count === 1 ? { at, card } : null;
}

/**
 * Ends a card's search (only the one started at `at`: Stop, or a newer search, wins). What was found fills
 * the card's own empty name, title and LinkedIn (a card made with a LinkedIn alone gets the name).
 */
export async function endCard(
  cardId: string,
  at: Date | null,
  outcome: { status: SearchStatus; message: string | null; by: string; contact?: UpworkContact | null; services?: string[] },
): Promise<boolean> {
  const card = await prisma.upworkPersonCard.findUnique({ where: { id: cardId } });
  if (!card || card.contactStatus !== 'finding' || (at && card.contactAt?.getTime() !== at.getTime())) return false;
  const c = outcome.contact;
  const fill = c
    ? {
        ...(!card.name.trim() && c.name ? { name: c.name } : {}),
        ...(!card.title && c.title ? { title: c.title } : {}),
        ...(!card.linkedin && c.linkedin ? { linkedin: c.linkedin } : {}),
      }
    : {};
  const { count } = await prisma.upworkPersonCard.updateMany({
    where: { id: cardId, contactStatus: 'finding', contactAt: card.contactAt },
    data: {
      contactStatus: outcome.status,
      contactMessage: outcome.message,
      contactBy: outcome.by,
      contactAt: new Date(),
      ...(c ? { contact: asJson(c) } : {}),
      ...fill,
    },
  });
  if (count === 1) {
    const service = serviceOfBy(outcome.by);
    await recordSearch({
      userId: card.userId,
      kind: 'card',
      service,
      services: outcome.services?.length ? outcome.services : [service],
      cardId,
      status: outcome.status,
      values: newValues(c ?? null, savedContact(card.contact)),
      via: viaOfBy(outcome.by),
      message: outcome.message,
      startedAt: card.contactAt,
    });
  }
  return count === 1;
}

/**
 * Find contact info for one of the user's person cards: a contact service (the same steps as a job's
 * person: Prospeo, Icypeas and SignalHire read a LinkedIn alone), or an AI on an API key (a card has no
 * job for betaU's window). Returns at once; the card says where it stands.
 */
export async function startCardContact(
  userId: string,
  cardId: string,
  input: { service?: SearchService | null; keyId?: string | null },
): Promise<Started> {
  const choices = await upworkChoices(userId);
  const service = input.service ?? choices.defaultService;
  if (!service) throw new BadRequestError('Choose a service for Find contact info first.');

  if (isAiSite(service)) {
    const route = await routeFor(userId, 'contactAi', { site: service, via: 'api', keyId: input.keyId ?? null });
    if (!route?.key) {
      throw new BadRequestError(`No ${AI_NAMES[service]} API key on My profile. A person card asks an AI on a key only, or use a contact service.`);
    }
    const keyed = route as Route & { key: ResolvedKey };
    const claimed = await claimCard(cardId, byText(service, 'api'));
    if (!claimed) return NOTHING_RUNS;
    const { card, at } = claimed;
    const before = savedContact(card.contact);
    const facts: JobFacts = {
      title: '',
      description: '',
      name: card.name.trim() || null,
      city: card.city,
      country: card.country,
      company: card.company,
      website: card.website,
      industry: null,
      companySize: null,
      memberSince: null,
    };
    const question = contactQuestion(facts, { name: card.name.trim(), title: card.title, company: card.company, linkedin: card.linkedin });
    const done = (async () => {
      try {
        const api = keyed.api;
        const details = await onRouteKeys(keyed, userId, async (key) => {
          const answer = await askWithWebSearch(service, key.key, [{ role: 'user', text: question }], 'deep', api);
          const parsed = parseContactAnswer(answer);
          if (parsed) return parsed;
          const again = await askWithWebSearch(
            service,
            key.key,
            [
              { role: 'user', text: question },
              { role: 'assistant', text: answer },
              { role: 'user', text: FIX_QUESTION },
            ],
            'deep',
            api,
          );
          return parseContactAnswer(again);
        });
        afterUse(keyed.key, AI_KEY_SERVICE[service], userId);
        await reportWorks(userId, service);
        const by = byText(service, 'api');
        if (!details) {
          await endCard(cardId, at, { status: 'failed', message: `${AI_NAMES[service]}’s answer was not the JSON asked for. Try again.`, by });
          return;
        }
        const contact: UpworkContact = { ...EMPTY_CONTACT, ...(before ?? {}), sources: [...(before?.sources ?? [])], mode: before?.mode ?? 'easy' };
        contact.name ??= card.name.trim() || null;
        contact.linkedin ??= card.linkedin;
        const changed = takeDetails(contact, details, service, false, { companies: [card.company], domains: [card.website], name: card.name });
        await endCard(cardId, at, {
          status: reachable(contact) ? 'found' : 'not_found',
          message: changed ? null : reachable(before) ? `${AI_NAMES[service]} found nothing new.` : `${AI_NAMES[service]} found no contact details on a public page.`,
          by,
          contact,
        });
      } catch (error) {
        const keyFailed = error instanceof AiKeyError;
        const problem = problemOfAiError(error);
        if (problem) await reportProblem(userId, problem, service);
        const message = error instanceof AiKeyError || error instanceof AiError ? error.message : 'The search failed. Try again.';
        if (!keyFailed && !(error instanceof AiError)) logger.error({ err: error, cardId }, 'Person card: Find contact info with an AI failed');
        await endCard(cardId, at, { status: 'failed', message, by: byText(service, keyFailed ? 'key' : 'api') });
      }
    })().catch((error: unknown) => logger.error({ err: error, cardId }, 'Person card: the search could not be saved'));
    return { task: null, done };
  }

  const owned = await keysToTry(userId, 'upwork', service, input.keyId);
  const claimed = await claimCard(cardId, service);
  if (!claimed) return NOTHING_RUNS;
  const done = runCardService(userId, claimed, service, owned).catch((error: unknown) =>
    logger.error({ err: error, cardId }, 'Person card: the search could not be saved'),
  );
  return { task: null, done };
}

async function runCardService(userId: string, claimed: { at: Date; card: CardRow }, service: ContactService, keys: ResolvedKey[]) {
  const { card, at } = claimed;
  try {
    const before = savedContact(card.contact);
    const person = cardPerson(card);
    const lookup: Lookup = { name: person.name || null, company: card.company, website: card.website, city: card.city, country: card.country, description: '' };
    let { domain, company } = resolveLookup(lookup);
    const search: Search = {
      person,
      lookup,
      contact: { ...EMPTY_CONTACT, ...(before ?? {}), sources: [...(before?.sources ?? [])], mode: 'easy', sure: before?.sure ?? true },
      problems: [],
      used: false,
      key: keys[0] ?? null,
      backups: keys.slice(1),
      replaced: [],
      also: null,
      learned: [],
    };
    search.contact.name = person.name || before?.name || null;
    search.contact.title ??= card.title;
    // The card's own LinkedIn is the one looked with.
    search.contact.linkedin = card.linkedin ?? search.contact.linkedin;

    // 1. The company's website, when the card has one: free, once.
    if (domain && !search.contact.sources.includes('Website')) {
      const site = await websiteStep(search, userId, domain);
      company ??= site?.companyName ?? null;
    }

    // 2. The chosen service, when it has something to look with and to add.
    const why = missing(service, search, { domain, company });
    let message: string | null = null;
    let status: SearchStatus | null = null;
    if (!search.key) {
      message = `Add your ${SERVICE_NAMES[service]} key on My profile.`;
      status = 'need_info';
    } else if (why) {
      message = why.replace('the client’s company', 'the company').replace('Add it with the pencil.', 'Add it on the card.');
      status = 'need_info';
    } else if (!nothingToAdd(service, search.contact)) {
      await serviceStep(search, userId, service, { domain, company });
    } else {
      message = `${SERVICE_NAMES[service]} was not asked: this card already has all it finds. Nothing spent.`;
    }
    await settle(search, userId, service);
    // No email yet: the next services in the user's order (2026-12-16).
    if (search.key) await runChain(search, userId, service, { domain, company });
    search.contact.company ??= company;
    search.contact.website ??= domain ? `https://${domain}` : null;
    const found = reachable(search.contact);
    const problems = search.problems.join(' ') || null;
    const said = message ? [message, search.note].filter(Boolean).join(' ') : [problems, search.note].filter(Boolean).join(' ') || null;
    status ??= found ? 'found' : problems ? 'failed' : 'not_found';
    if (status !== 'found' && found) status = 'found';
    await endCard(card.id, at, { status, message: said, by: service, contact: keepManual(before, search.contact), services: search.asked });
  } catch (error) {
    logger.error({ err: error, cardId: card.id }, 'Person card: Find contact info failed');
    await endCard(card.id, at, { status: 'failed', message: 'The search failed. Try again.', by: service });
  }
}

/**
 * A card's email and phone typed in by hand: they become the main ones, kept (`mode: manual`), and a
 * search never writes over them. One cleared: it goes from the lists too. Unchanged: the contact as it was.
 */
export function typedCardContact(before: UpworkContact | null, input: { name: string | null; email: string | null; phone: string | null }): UpworkContact | null {
  const email = input.email ?? null;
  const phone = input.phone ?? null;
  if (email === (before?.email ?? null) && phone === (before?.phone ?? null)) return before;
  const c: UpworkContact = {
    ...EMPTY_CONTACT,
    ...(before ?? {}),
    emails: [...(before?.emails ?? [])],
    phones: [...(before?.phones ?? [])],
    sources: [...(before?.sources ?? [])],
  };
  if (before?.email && before.email !== email) c.emails = c.emails.filter((e) => e.toLowerCase() !== before.email!.toLowerCase());
  if (before?.phone && before.phone !== phone) c.phones = c.phones.filter((p) => !samePhone(p, before.phone!));
  c.email = email;
  c.phone = phone;
  c.name ??= input.name;
  if (email || phone) {
    c.mode = 'manual';
    if (!c.sources.includes('By hand')) c.sources.push('By hand');
  }
  withAll(c);
  return c;
}

// ------------------------------------------------------------------ typed in by hand

const typedContact = (before: UpworkContact | null, input: Partial<UpworkContact>): UpworkContact => ({
  ...EMPTY_CONTACT,
  ...input,
  sources: [...new Set([...(before?.sources ?? []), 'By hand'])],
  mode: 'manual',
});

/** The job's own contact, typed in by hand. All empty: the contact is removed. */
export async function saveContact(jobId: string, input: SaveContactInput, userId?: string): Promise<void> {
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId }, select: { contact: true } });
  const typed = typedContact(savedContact(job.contact), input);
  const empty = Object.values(input).every((value) => !value);
  const restricted = await isRestricted(userId);
  // A restricted user typed into what they see: added to the shared contact, which their empty form never empties.
  if (restricted && empty) return;
  const contact = restricted ? mergeContact(savedContact(job.contact), typed) : typed;
  if (userId && !empty) await recordSearch({ userId, kind: 'typed', service: 'manual', jobId, values: valuesOf(typed) });
  await prisma.upworkJob.update({
    where: { id: jobId },
    data: {
      contact: empty ? Prisma.DbNull : asJson(contact),
      contactStatus: empty ? null : reachable(contact) ? 'found' : 'not_found',
      contactMessage: null,
      contactBy: empty ? null : 'manual',
      contactAt: empty ? null : new Date(),
    },
  });
  await jobWritten(jobId);
}

/** One person's contact, typed in by hand (email, phone, LinkedIn, title). */
export async function savePersonContact(
  jobId: string,
  personId: string,
  input: Pick<SaveContactInput, 'title' | 'email' | 'phone' | 'linkedin'>,
  userId?: string,
): Promise<void> {
  const restricted = await isRestricted(userId);
  const empty = Object.values(input).every((value) => !value);
  if (restricted && empty) return;
  if (userId && !empty) await recordSearch({ userId, kind: 'typed', service: 'manual', jobId, personId, values: valuesOf({ ...EMPTY_CONTACT, ...input }) });
  await withJobLock(jobId, async (tx, job) => {
    const people = peopleOf(job.people);
    const person = people.find((p) => p.id === personId);
    if (!person) throw new NotFoundError('No such person on this job.');
    const typed = typedContact(person.contact.info, { name: person.name, ...input });
    // A restricted user's typing is added to what the others see, never over it.
    const contact = restricted ? mergeContact(person.contact.info, typed) : typed;
    person.contact = empty
      // Emptied by hand: not filled again from the client's other jobs (`client-share.ts`).
      ? { ...NO_CONTACT, at: new Date().toISOString(), by: 'manual' }
      : { status: reachable(contact) ? 'found' : 'not_found', message: null, at: new Date().toISOString(), by: 'manual', info: contact };
    if (input.title) person.title = input.title;
    // Typed in by hand: the user knows who it is.
    person.weak = null;
    await tx.upworkJob.update({ where: { id: jobId }, data: { people: peopleJson(people) } });
  });
}
