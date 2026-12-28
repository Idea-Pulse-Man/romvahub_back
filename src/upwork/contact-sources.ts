/**
 * Find contact, the part that asks others: the client's own website, and the
 * contact services with the user's own key (Hunter, Tavily, Prospeo, Icypeas, SignalHire, ContactOut;
 * `service-keys.ts`). Each call answers with plain facts, or throws a
 * SourceError worded for the person who pressed the button (`keyProblem`: the
 * key was refused or its credits are gone). `contact.service.ts` decides what
 * to ask and what to keep.
 */
import { env } from '../env.js';
import { fetchJobPage } from '../jobs/fetch-page.js';
import { readViaReader } from '../jobs/reader.js';
import { logger } from '../logger.js';
import { signalhireHook } from './signalhire-callback.js';
import { companyForms, domainOf, goodEmail, goodPhone, linkedinUrl, readPage, rootDomain, titleRank, type PageFacts } from './contact-text.js';
import { firstLast, nameParts } from './person-name.js';

const TIMEOUT_MS = 15_000;

/**
 * Answers kept (2026-12-16): the same question to Prospeo or Icypeas within 30 days (another card with the same
 * LinkedIn, a second click, the next service of the chain) is answered from here, so nothing is spent and no
 * request of the day's limit is used. Only answers are kept (found, or not found), never a failure. Kept
 * while the server runs. Off in tests unless a test turns it on: they answer one question differently in turn.
 */
export const keptAnswers = { on: env.NODE_ENV !== 'test', ms: 30 * 86_400_000, most: 5_000 };
const KEPT = new Map<string, { at: number; answer: unknown; fetch: typeof fetch }>();

async function kept<T>(kind: string, ask: unknown, work: () => Promise<T>): Promise<T> {
  if (!keptAnswers.on) return work();
  const id = `${kind} ${JSON.stringify(ask)}`;
  const known = KEPT.get(id);
  // An answer from another fetch is not used (a test's fake service answers differently).
  if (known && known.fetch === globalThis.fetch && Date.now() - known.at < keptAnswers.ms) return known.answer as T;
  const answer = await work();
  KEPT.delete(id);
  // The oldest go first (a Map keeps its order).
  for (const k of KEPT.keys()) {
    if (KEPT.size < keptAnswers.most) break;
    KEPT.delete(k);
  }
  KEPT.set(id, { at: Date.now(), answer, fetch: globalThis.fetch });
  return answer;
}

/** The company as a service is asked for it: its website, else its main name without "Inc." (`companyForms`). */
const companyAsked = (where: { domain: string | null; company: string | null }) =>
  where.domain ?? companyForms(where.company)[0] ?? where.company ?? '';
/** Pages of the client's website read for one search, the first page included. */
const MAX_PAGES = 4;

export class SourceError extends Error {
  /** The key was refused, or its credits are gone: noted on the key (My profile). */
  constructor(
    message: string,
    readonly keyProblem = false,
  ) {
    super(message);
  }
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(obj) : []);
const str = (value: unknown, max = 200): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

/** A name without the nickname in quotes or brackets: `Abby "Ab Traxx" Harris` → "Abby Harris" (real card, 2026-12-14). */
export function plainName(name: string): string {
  const plain = name.replace(/["“”«»][^"“”«»]*["“”«»]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  return plain || name.trim();
}

/** The key's credits are used up (another key of the owner takes over). */
export class NoCredits extends SourceError {
  constructor(service: string) {
    super(`${service} has no credits left.`, true);
  }
}

/** 429: the service's rate limit. Its headers say which limit (Prospeo: per minute or per day). */
export class RateLimited extends SourceError {
  constructor(
    service: string,
    readonly headers: Headers,
  ) {
    super(`${service}: too many requests, or no credits left.`, true);
  }
}

/** The answer as JSON with its HTTP status. The request, which holds the key, is never in an error. */
async function call(
  service: string,
  url: string,
  init: RequestInit,
  /** What a 402 means here, when not "no credits left" (SignalHire's people search: its daily limit). */
  paymentRequired?: string,
  timeoutMs = TIMEOUT_MS,
): Promise<{ status: number; body: Json; raw: unknown; headers: Headers }> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new SourceError(`${service} did not answer.`);
  }
  const raw: unknown = await response.json().catch(() => null);
  const body = obj(raw);
  if (response.status === 401 || response.status === 403) {
    // Some say more than "refused" with a 403: Hunter its limit a minute, ContactOut no credits or a part the key's plan lacks.
    const why = response.status === 403 ? JSON.stringify(body).slice(0, 1000) : '';
    if (/too_many_requests/i.test(why)) throw new RateLimited(service, response.headers);
    if (/out of credits|no credits|insufficient.credits/i.test(why)) throw new NoCredits(service);
    if (/no access/i.test(why)) throw new SourceError(`${service}: this API key has no access to this search.`, true);
    throw new SourceError(`${service} refused the API key.`, true);
  }
  if (response.status === 402) throw new SourceError(paymentRequired ?? `${service} has no credits left.`, true);
  if (response.status === 429) throw new RateLimited(service, response.headers);
  if (response.status >= 500) throw new SourceError(`${service} has a problem (${response.status}).`);
  return { status: response.status, body, raw, headers: response.headers };
}

const post = (headers: Record<string, string>, body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

// ------------------------------------------------------------------ the website

/** How a page is opened. An object so the tests can stand in for the network. */
export const web = {
  page: (url: string) => fetchJobPage(url),
  /** The page as a browser shows it, for a site that is empty until its JavaScript runs. Null: no reader. */
  rendered: async (url: string): Promise<string | null> => {
    const result = await readViaReader(new URL(url));
    return result ? markdownToHtml(result.content) : null;
  },
};

/** A reader answers in Markdown: its links are all `readPage` needs back as HTML. */
export const markdownToHtml = (markdown: string) =>
  markdown
    .replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\(([^)\s"]+)[^)]*\)/g, '<a href="$2">$1</a>')
    .split('\n')
    .map((line) => `<p>${line.replace(/^#+\s*/, '')}</p>`)
    .join('\n');

/** Where the contact details usually are, for a first page that links to no such page. */
const USUAL_PAGES = ['/contact', '/about', '/contact-us'];

/** The client's website: its first page, then its contact, about and team pages. */
export async function readWebsite(domain: string): Promise<PageFacts> {
  let home: string;
  let all: PageFacts;
  try {
    const page = await web.page(`https://${domain}/`);
    home = page.finalUrl;
    all = readPage(page.html, home);
  } catch {
    throw new SourceError(`The website ${domain} could not be read.`);
  }
  const addPage = (page: PageFacts) => {
    all.emails = [...new Set([...all.emails, ...page.emails])];
    all.phones = [...new Set([...all.phones, ...page.phones])];
    all.people = [...all.people, ...page.people];
    all.companyLinkedin ??= page.companyLinkedin;
    all.companyName ??= page.companyName;
  };
  const urls = all.next.length > 0 ? all.next : USUAL_PAGES.map((path) => new URL(path, home).href);
  const more = await Promise.allSettled(urls.slice(0, MAX_PAGES - 1).map((url) => web.page(url)));
  for (const result of more) {
    if (result.status === 'fulfilled') addPage(readPage(result.value.html, result.value.finalUrl));
  }
  if (all.emails.length + all.phones.length + all.people.length === 0) {
    const html = await web.rendered(all.next[0] ?? home).catch(() => null);
    if (html) addPage(readPage(html, home));
  }
  return all;
}

// ------------------------------------------------------------------ Hunter

export interface FoundPerson {
  name: string;
  title: string | null;
  email: string | null;
  phone: string | null;
  linkedin: string | null;
}

const hunterHeaders = (key: string) => ({ 'X-API-KEY': key });

function hunterPerson(row: Json, email: unknown): FoundPerson | null {
  const name = [str(row['first_name']), str(row['last_name'])].filter(Boolean).join(' ');
  if (!name) return null;
  const linkedin = str(row['linkedin']) ?? str(row['linkedin_url']);
  return {
    name,
    title: str(row['position'], 100),
    email: typeof email === 'string' ? goodEmail(email) : null,
    phone: typeof row['phone_number'] === 'string' ? goodPhone(row['phone_number']) : null,
    linkedin: linkedin ? linkedinUrl(linkedin, 'in') : null,
  };
}

/** The people at the top of a company. At most 5, as each email found costs a credit. */
export async function hunterCompany(key: string, where: { domain: string | null; company: string | null }) {
  const params = new URLSearchParams({ limit: '5', type: 'personal', seniority: 'executive' });
  if (where.domain) params.set('domain', where.domain);
  else params.set('company', companyAsked(where));
  const { body } = await call('Hunter', `https://api.hunter.io/v2/domain-search?${params}`, { headers: hunterHeaders(key) });
  const data = obj(body['data']);
  return {
    domain: str(data['domain']),
    company: str(data['organization'], 100),
    people: list(data['emails'])
      .map((row) => hunterPerson(row, row['value']))
      .filter((p): p is FoundPerson => p !== null),
  };
}

/** One person's email at a company. */
export async function hunterEmail(key: string, name: string, where: { domain: string | null; company: string | null }) {
  // The first and last name only: a title, a middle name or a nickname would spoil the email's pattern.
  const params = new URLSearchParams({ full_name: firstLast(name) });
  if (where.domain) params.set('domain', where.domain);
  else params.set('company', companyAsked(where));
  const { body } = await call('Hunter', `https://api.hunter.io/v2/email-finder?${params}`, { headers: hunterHeaders(key) });
  const data = obj(body['data']);
  return hunterPerson(data, data['email']);
}

// ------------------------------------------------------------------ Tavily (web search)

export interface SearchResult {
  title: string;
  url: string;
  text: string;
}

export async function webSearch(key: string, query: string, domains?: string[]): Promise<SearchResult[]> {
  const { status, body } = await call(
    'Tavily',
    'https://api.tavily.com/search',
    post(
      { authorization: `Bearer ${key}` },
      { query: query.slice(0, 390), max_results: 10, search_depth: 'basic', ...(domains ? { include_domains: domains } : {}) },
    ),
  );
  // 432 / 433: the plan's credits are used up.
  if (status === 432 || status === 433) throw new SourceError('Tavily has no credits left.', true);
  return list(body['results'])
    .map((row) => ({ title: str(row['title'], 300) ?? '', url: str(row['url'], 1000) ?? '', text: str(row['content'], 3000) ?? '' }))
    .filter((row) => row.url);
}

// ------------------------------------------------------------------ Prospeo

/**
 * Prospeo's rate limit is per second (5 on paid plans, unknown on Free) and per
 * minute and day. "Contact info" for all people starts every person's search at
 * once, so one key's calls go one at a time, `gapMs` apart; a 429 is waited out
 * (`retryMs`, or the minute's reset when Prospeo gives it) before the key counts
 * as failed. An object so the tests can shorten it.
 */
export const prospeoPace = { gapMs: 1_100, retryMs: [3_000, 10_000, 30_000] };
const prospeoTurns = new Map<string, Promise<void>>();

/** `work` after the key's calls before it, and `gapMs` before the next one. */
function prospeoInTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (prospeoTurns.get(key) ?? Promise.resolve()).then(work);
  const next = run.then(
    () => undefined,
    () => undefined,
  ).then(() => new Promise<void>((resolve) => setTimeout(resolve, prospeoPace.gapMs)));
  prospeoTurns.set(key, next);
  void next.then(() => {
    if (prospeoTurns.get(key) === next) prospeoTurns.delete(key);
  });
  return run;
}

const headerNumber = (headers: Headers, name: string): number | null => {
  const value = Number(headers.get(name));
  return headers.get(name) !== null && Number.isFinite(value) ? value : null;
};

/** One Prospeo call in the key's turn; a 429 is asked again after a wait, and worded by the limit hit. */
async function prospeoCall(key: string, url: string, init: RequestInit) {
  for (let retry = 0; ; retry++) {
    try {
      return await prospeoInTurn(key, () => call('Prospeo', url, init));
    } catch (error) {
      if (!(error instanceof RateLimited)) throw error;
      const dayLeft = headerNumber(error.headers, 'x-daily-request-left');
      if (dayLeft === 0) {
        const perDay = headerNumber(error.headers, 'x-daily-rate-limit');
        const hours = headerNumber(error.headers, 'x-daily-reset-seconds');
        throw new SourceError(
          `Prospeo: today's limit${perDay ? ` of ${perDay} requests` : ''} is used up${hours !== null ? ` (again in ${Math.max(1, Math.ceil(hours / 3600))} h)` : ''}.`,
          true,
        );
      }
      if (retry >= prospeoPace.retryMs.length) {
        throw new SourceError('Prospeo: too many requests (its rate limit), even after waiting. Try again in a minute.', true);
      }
      // The minute's requests used up: wait for the minute's reset; else (the per-second limit) a few seconds.
      const planned = prospeoPace.retryMs[retry]!;
      const minuteReset = headerNumber(error.headers, 'x-minute-reset-seconds');
      const minuteUsedUp = headerNumber(error.headers, 'x-minute-request-left') === 0 && minuteReset !== null && minuteReset <= 65;
      const waitMs = planned > 0 && minuteUsedUp ? Math.max(1_000, minuteReset * 1_000) : planned;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

/** What Prospeo says besides the contact details. */
export interface ProspeoExtra {
  /** No email: Prospeo has none, or has one it did not reveal. */
  noEmail?: 'none' | 'hidden';
  /** No email: what Prospeo said of it ("UNAVAILABLE", "VERIFIED, not revealed", "no email in its answer"), shown with "no email". */
  emailSaid?: string;
  /** Where the person works now, as Prospeo says (the first is shown). */
  employer: string | null;
  /** Every current company name and website Prospeo gives, to compare with the job's company. */
  employers: string[];
  /** Prospeo's id of this record, and where it says the person and their company are (to look for them on another of its records). */
  prospeoId?: string | null;
  place?: ProspeoPlace;
  companyPlace?: ProspeoPlace;
}

/**
 * One person, as the key is set: `email` — the email only, 1 credit; `phone` —
 * only a person with a mobile (Prospeo's only_verified_mobile), 10 credits, the
 * email free with it; no mobile: NO_MATCH, nothing spent. 0 when not found.
 *
 * Asked with the person's LinkedIn when it is known: with the full name and the
 * website too when both are known (Prospeo's best match), else alone (a company
 * name that is off would only spoil it); otherwise the
 * full name with the website, or the company name when there is no website (real
 * answers, 2026-12-08: a name with the company matches when Prospeo has the person
 * there; its people search, by name, then looks at the company by its name too).
 */
export async function prospeoPerson(
  key: string,
  who: {
    name: string;
    domain: string | null;
    company: string | null;
    linkedin: string | null;
    /** One Prospeo's people search found (`prospeoSearch`): all it needs. */
    personId?: string | null;
    /** The LinkedIn alone, even with a full name and a website known (the ask after a miss with all three). */
    linkedinOnly?: boolean;
    /** The company's LinkedIn page, asked with its name when there is no website (Prospeo takes it, 2026-12-16 docs). */
    companyLinkedin?: string | null;
  },
  finds: 'email' | 'phone' = 'email',
): Promise<(FoundPerson & ProspeoExtra) | null> {
  // One request each time: Prospeo's Free plan allows 50 a day, a miss included (real answer, 2026-12-08).
  // Prospeo's best inputs (user's table, 2026-12-09): 1. LinkedIn + full name + website (very high), 2. LinkedIn only
  // (high), 3. full name + website (high), 4. full name + company name (moderate to high).
  // The first and last name only (2026-12-16): "Andrew Moncure" for "Andrew Houston Moncure", no "Dr.", no nickname.
  const name = firstLast(who.name);
  const fullName = Boolean(nameParts(name).last);
  const companyName = companyForms(who.company)[0] ?? null;
  const companyPage = who.companyLinkedin ? linkedinUrl(who.companyLinkedin, 'company') : null;
  const atCompany = who.domain
    ? { company_website: rootDomain(who.domain) }
    : { ...(companyName ? { company_name: companyName } : {}), ...(companyPage ? { company_linkedin_url: companyPage } : {}) };
  const data = who.personId
    ? { person_id: who.personId }
    : who.linkedin
      ? fullName && who.domain && !who.linkedinOnly
        ? { linkedin_url: who.linkedin, full_name: name, company_website: rootDomain(who.domain) }
        : { linkedin_url: who.linkedin }
      : { full_name: name, ...atCompany };
  const ask = { ...(finds === 'phone' ? { enrich_mobile: true, only_verified_mobile: true } : {}), data };
  return kept('prospeo-person', ask, async () => readProspeoPerson((await prospeoCall(key, 'https://api.prospeo.io/enrich-person', post({ 'X-KEY': key }, ask))).body, who));
}

/** Prospeo's answer about one person: null when it has no match. */
function readProspeoPerson(body: Json, who: { personId?: string | null; linkedin: string | null }): (FoundPerson & ProspeoExtra) | null {
  if (body['error'] === true) {
    const code = str(body['error_code']);
    if (code === 'NO_MATCH') return null;
    if (code === 'INSUFFICIENT_CREDITS') throw new SourceError('Prospeo has no credits left.', true);
    if (code === 'INVALID_API_KEY') throw new SourceError('Prospeo refused the API key.', true);
    if (code === 'INVALID_DATAPOINTS') throw new SourceError('Prospeo needs a LinkedIn, or a full name with the company or website.');
    throw new SourceError(`Prospeo could not look this person up${code ? ` (${code})` : ''}.`);
  }
  const person = obj(body['person']);
  const name = str(person['full_name']) ?? ([str(person['first_name']), str(person['last_name'])].filter(Boolean).join(' ') || null);
  if (!name) return null;
  const mobile = obj(person['mobile']);
  // The email is an object ({status, revealed, email}); a plain address is taken too.
  const rawEmail = person['email'];
  const email = typeof rawEmail === 'string' ? { email: rawEmail, revealed: true } : obj(rawEmail);
  const linkedin = str(person['linkedin_url']);
  // What is not revealed comes with stars in it ("+1 415-3**-****"). Only `revealed: false` hides one that has none.
  const shown = (part: Json, key: string) => {
    const value = str(part[key]);
    return part['revealed'] !== false && value && value.includes('@') === (key === 'email') && !value.includes('*') ? value : null;
  };
  const phone = shown(mobile, 'mobile_international') ?? shown(mobile, 'mobile');
  const address = shown(email, 'email');
  // No email: Prospeo has none (UNAVAILABLE), or has one it did not reveal (VERIFIED, hidden or with stars).
  const status = str(email['status'])?.toUpperCase() ?? null;
  const noEmail = address ? undefined : status === 'VERIFIED' ? ('hidden' as const) : ('none' as const);
  const emailSaid = address
    ? undefined
    : rawEmail === undefined || rawEmail === null
      ? 'no email in its answer'
      : `email status ${status ?? 'not given'}${email['revealed'] === false ? ', not revealed' : ''}`;
  // What Prospeo's answer held (never the address): to tell its data gap from a misread answer.
  logger.info(
    {
      by: who.personId ? 'person_id' : who.linkedin ? 'linkedin' : 'name',
      personKeys: Object.keys(person),
      emailType: rawEmail === null ? 'null' : typeof rawEmail,
      emailKeys: Object.keys(email),
      status,
      revealed: email['revealed'] ?? null,
      hasAddress: Boolean(str(email['email'])),
      found: Boolean(address),
      free: body['free_enrichment'] ?? null,
    },
    'Prospeo: the email in its answer',
  );
  // The current company (null: no current job), and every current job's company.
  const company = obj(body['company']);
  const current = list(person['job_history'])
    .filter((job) => job['current'] === true)
    .map((job) => str(job['company_name']));
  const employers = [...new Set([str(company['name']), ...current, str(company['domain']), str(company['website'])].filter((v): v is string => Boolean(v)))];
  return {
    ...(noEmail ? { noEmail, emailSaid } : {}),
    employer: str(company['name']) ?? current.find(Boolean) ?? null,
    employers,
    prospeoId: str(person['person_id']),
    place: placeOf(person['location']),
    companyPlace: placeOf(company['location']),
    name,
    title: str(person['current_job_title'], 100),
    phone: phone ? goodPhone(phone) : null,
    email: address ? goodEmail(address) : null,
    linkedin: linkedin ? linkedinUrl(linkedin, 'in') : null,
  };
}

/** Where a person or a company is, as Prospeo says. */
export interface ProspeoPlace {
  city: string | null;
  state: string | null;
  country: string | null;
}

const placeOf = (value: unknown): ProspeoPlace => {
  const place = obj(value);
  return { city: str(place['city']), state: str(place['state']), country: str(place['country']) };
};

/** One person Prospeo's people search found: no email or phone yet (`prospeoPerson` with the id gives them). */
export interface ProspeoLead {
  id: string;
  name: string;
  title: string | null;
  linkedin: string | null;
  /** The current company's name and websites, to compare with the job's company. */
  employers: string[];
  /**
   * What the search says of their email and mobile before any credit is spent:
   * "VERIFIED", "UNAVAILABLE", or null. A wrong person listed at a company (a
   * "CEO" at Intercom who is not) has none; its real people have a verified one
   * (real answers, 2026-12-08).
   */
  emailStatus: string | null;
  mobileStatus: string | null;
  /** How many people the company has, as Prospeo says (null: not said). */
  companySize: number | null;
  /** Where they are, and where their company is. */
  place: ProspeoPlace;
  companyPlace: ProspeoPlace;
}

/** What Prospeo's people search is asked for. */
export interface ProspeoAsk {
  /** At this company (its website, else its name); null: anywhere, by the name alone. */
  at: { domain: string | null; company: string | null } | null;
  /** Full names, in their forms ("Mike Lancia", "Michael Lancia"): only those people. */
  names?: string[] | null;
  /** 'top': its founders, owners and chiefs; a role ("Head of Product"): those whose title has it; none: everyone there. */
  role?: string | null;
  /** Only people living in these places, as Prospeo's place list names them (`prospeoPlaces`): "Sykesville, Maryland". */
  places?: string[] | null;
}

/** A place in Prospeo's own list ("Sykesville, Maryland", type CITY), the only kind its people search takes. */
export interface ProspeoPlaceName {
  name: string;
  type: string;
}

/** A company Prospeo knows: where it is, and how many people it has. */
export interface ProspeoCompany {
  name: string;
  domain: string | null;
  place: ProspeoPlace;
  size: number | null;
}

/**
 * Prospeo's company search, by the website, else the name: where the company is, even when Prospeo
 * lists none of its people (Factual Minds: Sandy Springs; MVP Home Inspections: Oak Lawn, real answers
 * 2026-12-08). 1 credit when it finds any.
 */
export async function prospeoCompanies(key: string, at: { domain: string | null; company: string | null }): Promise<ProspeoCompany[]> {
  const company = at.domain ? { websites: { include: [rootDomain(at.domain)] } } : { names: { include: companyNames(at.company) } };
  const { body } = await prospeoCall(key, 'https://api.prospeo.io/search-company', post({ 'X-KEY': key }, { page: 1, filters: { company } }));
  if (body['error'] === true) {
    const code = str(body['error_code']);
    if (code === 'INSUFFICIENT_CREDITS') throw new SourceError('Prospeo has no credits left.', true);
    if (code === 'INVALID_API_KEY') throw new SourceError('Prospeo refused the API key.', true);
    // Nobody (NO_RESULTS), or a plan without it: only a help, nothing to say.
    return [];
  }
  const host = (url: string | null) => {
    try {
      return url ? new URL(url).hostname.replace(/^www\./, '').toLowerCase() : null;
    } catch {
      return null;
    }
  };
  return list(body['results']).flatMap((row) => {
    const found = obj(row['company']);
    const name = str(found['name']);
    if (!name) return [];
    return [
      {
        name,
        domain: str(found['domain'])?.toLowerCase() ?? host(str(found['website'])),
        place: placeOf(found['location']),
        size: typeof found['employee_count'] === 'number' ? found['employee_count'] : null,
      },
    ];
  });
}

/**
 * Every name a company goes by, for Prospeo's company filter (any of them): as written, when that is one name
 * ("ZENTIQ Group Limited": Prospeo may list a UK company with its "Limited"), and each cleaned one ("ZENTIQ Group";
 * "Miestro, Inc. / Apps Built With AI": Miestro, and Apps Built With AI).
 */
const companyNames = (company: string | null) => {
  const forms = companyForms(company);
  const raw = (company ?? '').trim();
  const asWritten = raw && !/[/()[\];|]|\s[-–—]\s/.test(raw) && !forms.includes(raw) ? [raw] : [];
  const all = [...asWritten, ...forms];
  return all.length ? all.slice(0, 5) : [raw];
};

/** Places asked lately, by their words: the same city again (another card, the next search) is not asked again. */
const PLACES = new Map<string, { answer: ProspeoPlaceName[]; fetch: typeof fetch }>();

/** Prospeo's places named like this ("Sykesville"): free, no credit. */
export async function prospeoPlaces(key: string, text: string): Promise<ProspeoPlaceName[]> {
  const words = text.slice(0, 100);
  const known = PLACES.get(words.toLowerCase());
  if (known && known.fetch === globalThis.fetch) return known.answer;
  const { body } = await prospeoCall(key, 'https://api.prospeo.io/search-suggestions', post({ 'X-KEY': key }, { location_search: words }));
  if (body['error'] === true) {
    const code = str(body['error_code']);
    if (code === 'INVALID_API_KEY') throw new SourceError('Prospeo refused the API key.', true);
    return [];
  }
  const answer = list(body['location_suggestions']).flatMap((row) => {
    const name = str(row['name'], 200);
    return name ? [{ name, type: str(row['type'])?.toUpperCase() ?? '' }] : [];
  });
  if (PLACES.size >= 2_000) PLACES.clear();
  PLACES.set(words.toLowerCase(), { answer, fetch: globalThis.fetch });
  return answer;
}

/**
 * Prospeo's people search: everyone at a company (a small company's whole staff
 * in one page of 25), or those of a name or a role there, or a name anywhere.
 * 1 credit for a page when it finds anyone, nothing when nobody; the same page
 * again within 30 days is free. `total`: how many it has in all.
 */
export async function prospeoSearch(key: string, ask: ProspeoAsk): Promise<{ leads: ProspeoLead[]; total: number }> {
  const filters: Json = {};
  if (ask.at) filters['company'] = ask.at.domain ? { websites: { include: [rootDomain(ask.at.domain)] } } : { names: { include: companyNames(ask.at.company) } };
  if (ask.names?.length) filters['person_name'] = { include: ask.names.map((name) => name.slice(0, 100)) };
  else if (ask.role === 'top' || (ask.role && titleRank(ask.role) >= 2)) filters['person_seniority'] = { include: ['Founder/Owner', 'C-Suite'] };
  else if (ask.role) filters['person_job_title'] = { include: [ask.role.slice(0, 100)], match_mode: 'CONTAINS' };
  if (ask.places?.length) filters['person_location_search'] = { include: ask.places.slice(0, 20) };
  // The same question again soon (another card of the same company, the same card again): the answer it gave.
  const asked = JSON.stringify(filters);
  const kept = SEARCHED.get(asked);
  if (kept && kept.fetch === globalThis.fetch && Date.now() - kept.at < SEARCH_KEPT_MS) return kept.answer;
  const answer = await prospeoSearchOnce(key, filters);
  // The oldest go first (a Map keeps its order), and any older than 30 days.
  for (const [k, v] of SEARCHED) if (Date.now() - v.at >= SEARCH_KEPT_MS || SEARCHED.size >= 2_000) SEARCHED.delete(k);
  SEARCHED.set(asked, { at: Date.now(), answer, fetch: globalThis.fetch });
  return answer;
}

/**
 * Prospeo's people searches lately, by their filters. Every search counts in the free plan's 50 a day, one that
 * finds nobody too, and a job's cards ask the same of their company: three cards at Qualitas Software asked
 * its website and its name three times each (real run, 2026-12-09). Kept 30 days (2026-12-16, as the lookups).
 */
// `fetch`: an answer from another fetch is not used (a test's fake Prospeo answers differently).
const SEARCHED = new Map<string, { at: number; answer: { leads: ProspeoLead[]; total: number }; fetch: typeof fetch }>();
const SEARCH_KEPT_MS = 30 * 86_400_000;
/** Tests: each starts with none kept (searches, lookups, places). */
export function forgetProspeoSearches() {
  SEARCHED.clear();
  KEPT.clear();
  PLACES.clear();
}

async function prospeoSearchOnce(key: string, filters: Json): Promise<{ leads: ProspeoLead[]; total: number }> {
  const { body } = await prospeoCall(key, 'https://api.prospeo.io/search-person', post({ 'X-KEY': key }, { page: 1, filters }));
  if (body['error'] === true) {
    const code = str(body['error_code']);
    if (code === 'NO_RESULTS') return { leads: [], total: 0 };
    if (code === 'INSUFFICIENT_CREDITS') throw new SourceError('Prospeo has no credits left.', true);
    if (code === 'INVALID_API_KEY') throw new SourceError('Prospeo refused the API key.', true);
    if (code === 'PLAN_REQUIRED') throw new SourceError('Prospeo’s people search needs a higher Prospeo plan for this.');
    const why = str(body['filter_error'], 300);
    throw new SourceError(`Prospeo could not search the company’s people${code ? ` (${code}${why ? `: ${why}` : ''})` : ''}.`);
  }
  const leads = list(body['results']).flatMap((row): ProspeoLead[] => {
    const person = obj(row['person']);
    const company = obj(row['company']);
    const id = str(person['person_id']);
    const name = str(person['full_name']) ?? [str(person['first_name']), str(person['last_name'])].filter(Boolean).join(' ');
    if (!id || !name) return [];
    const current = list(person['job_history'])
      .filter((job) => job['current'] === true)
      .map((job) => str(job['company_name']));
    const linkedin = str(person['linkedin_url']);
    return [
      {
        id,
        name,
        title: str(person['current_job_title'], 100),
        linkedin: linkedin ? linkedinUrl(linkedin, 'in') : null,
        employers: [...new Set([str(company['name']), ...current, str(company['domain']), str(company['website'])].filter((v): v is string => Boolean(v)))],
        emailStatus: str(obj(person['email'])['status'])?.toUpperCase() ?? null,
        mobileStatus: str(obj(person['mobile'])['status'])?.toUpperCase() ?? null,
        companySize: typeof company['employee_count'] === 'number' ? company['employee_count'] : null,
        place: placeOf(person['location']),
        companyPlace: placeOf(company['location']),
      },
    ];
  });
  const total = Number(obj(body['pagination'])['total_count']);
  return { leads, total: Number.isFinite(total) && total > leads.length ? total : leads.length };
}

// ------------------------------------------------------------------ Icypeas

/** The titles at the top of a company, for Icypeas' people search. */
const TOP_TITLES = ['CEO', 'Chief Executive Officer', 'Founder', 'Co-Founder', 'Cofounder', 'Owner', 'President', 'Managing Director'];

const icypeasHeaders = (key: string) => ({ authorization: key });

/** How often and how long an Icypeas email search is waited for. An object so the tests can shorten it. */
export const icypeasWait = { everyMs: 3_000, maxMs: 60_000 };

function icypeasFailure(body: Json, what: string): never {
  // No credits comes as a 200 with `success: false` (docs: InsufficientCredits, "insufficient_credits"): the key's problem,
  // so the owner's next key takes over (2026-12-23).
  const said = JSON.stringify(body).slice(0, 2000);
  if (/insufficient.?(?:credits|funds)/i.test(said)) throw new NoCredits('Icypeas');
  const errors = list(body['validationErrors']).map((row) => str(row['message'])).filter(Boolean);
  throw new SourceError(`Icypeas could not ${what}${errors.length ? `: ${errors.join('; ')}` : '.'}`);
}

/**
 * The people at the top of a company, with their LinkedIn: 0.02 credit each, at most 5. `firstname`: those of
 * that first name there instead, whatever their title (a card with only "Markos": his full name, 2026-12-16).
 */
export async function icypeasPeople(
  key: string,
  where: { domain: string | null; company: string | null },
  who: { firstname?: string | null } = {},
): Promise<FoundPerson[]> {
  const company = where.domain
    ? { currentCompanyWebsite: { include: [where.domain] } }
    : { currentCompanyName: { include: companyNames(where.company) } };
  const query = who.firstname ? { firstname: { include: [who.firstname] }, ...company } : { currentJobTitle: { include: TOP_TITLES }, ...company };
  const { body } = await call('Icypeas', 'https://app.icypeas.com/api/find-people', post(icypeasHeaders(key), { query, pagination: { size: 5 } }));
  if (body['success'] === false) icypeasFailure(body, 'look for the company’s people');
  return list(body['leads'])
    .map((lead): FoundPerson | null => {
      const name = [str(lead['firstname']), str(lead['lastname'])].filter(Boolean).join(' ');
      const profile = str(lead['profileUrl'], 300);
      return name
        ? {
            name,
            title: str(lead['lastJobTitle'], 100) ?? str(lead['headline'], 100),
            email: null,
            phone: null,
            linkedin: profile ? linkedinUrl(profile, 'in') : null,
          }
        : null;
    })
    .filter((person): person is FoundPerson => person !== null);
}

/**
 * One person's email: 1 credit when found. Icypeas answers later: its result is read every few seconds.
 * `said`: Icypeas' own answer in words when there is no email ("NOT_FOUND"), for the card.
 */
export async function icypeasEmail(key: string, name: string, domainOrCompany: string): Promise<{ email: string | null; said: string }> {
  // The first and the last name (2026-12-16): no title ("Dr."), no middle name ("Houston"), no nickname in quotes.
  // A first name alone is allowed (Icypeas' docs): a last name is left empty then.
  const parts = nameParts(name);
  const site = domainOf(domainOrCompany);
  const ask = { firstname: parts.first ?? '', lastname: parts.last ?? '', domainOrCompany: site ?? (companyForms(domainOrCompany)[0] ?? domainOrCompany) };
  return kept('icypeas-email', ask, () => icypeasEmailOnce(key, ask));
}

async function icypeasEmailOnce(key: string, ask: { firstname: string; lastname: string; domainOrCompany: string }): Promise<{ email: string | null; said: string }> {
  const { body } = await call('Icypeas', 'https://app.icypeas.com/api/email-search', post(icypeasHeaders(key), ask));
  if (body['success'] === false) icypeasFailure(body, 'look for the email');
  const id = str(obj(body['item'])['_id']);
  if (!id) throw new SourceError('Icypeas did not start the search.');
  const end = Date.now() + icypeasWait.maxMs;
  while (Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, icypeasWait.everyMs));
    const read = await call('Icypeas', 'https://app.icypeas.com/api/bulk-single-searchs/read', post(icypeasHeaders(key), { id }));
    const item = list(read.body['items'])[0];
    const status = str(item?.['status']);
    if (!status || ['NONE', 'SCHEDULED', 'IN_PROGRESS'].includes(status)) continue;
    if (status === 'INSUFFICIENT_FUNDS') throw new NoCredits('Icypeas');
    const rows = list(obj(item?.['results'])['emails']);
    const found = rows.find((row) => !['undeliverable', 'not_found'].includes(str(row['certainty']) ?? ''));
    const email = str(found?.['email']);
    const good = email ? goodEmail(email) : null;
    // Only undeliverable ones: said, never given as the email.
    const bad = rows.map((row) => str(row['certainty'])).filter(Boolean);
    return { email: good, said: good ? '' : `status ${status}${bad.length ? `, emails ${[...new Set(bad)].join('/')}` : ''}` };
  }
  throw new SourceError('Icypeas took too long. Try again in a minute.');
}

/** A LinkedIn read by Icypeas: who it is, where they work now, and the email or phone on it, if any. */
export interface IcypeasProfile extends FoundPerson {
  /** Their current employers: names and websites (for `worksAt`). */
  employers: string[];
  /** The current employer's name and website ("icypace.com"). */
  company: string | null;
  domain: string | null;
}

/**
 * One LinkedIn profile by its address (user, 2026-12-09: "can search with only LinkedIn?"):
 * GET /api/scrape/profile, answered at once, 1.5 credits when found. Null: Icypeas does not know it.
 */
export async function icypeasProfile(key: string, linkedin: string): Promise<IcypeasProfile | null> {
  return kept('icypeas-profile', linkedin.toLowerCase().replace(/\/+$/, ''), () => icypeasProfileOnce(key, linkedin));
}

async function icypeasProfileOnce(key: string, linkedin: string): Promise<IcypeasProfile | null> {
  const { body } = await call('Icypeas', `https://app.icypeas.com/api/scrape/profile?url=${encodeURIComponent(linkedin)}`, {
    method: 'GET',
    headers: { 'content-type': 'application/json', ...icypeasHeaders(key) },
  });
  if (body['success'] === false) icypeasFailure(body, 'read this LinkedIn');
  const result = obj(body['result']);
  const name = plainName([str(result['firstname']), str(result['lastname'])].filter(Boolean).join(' '));
  if (str(body['status']) !== 'FOUND' || !name) return null;
  const jobs = list(result['worksFor']);
  // Now: no end, or Icypeas' "0000-01-01" for none; else the first one listed.
  const now = jobs.filter((job) => !str(job['endDate']) || str(job['endDate'])!.startsWith('0000'));
  const current = now.length ? now : jobs.slice(0, 1);
  const first = current[0];
  const firm = obj(first?.['company']);
  const site = (job: Json) => str(obj(job['company'])['website']);
  const host = first ? domainOf(site(first)) : null;
  const domain = host ? rootDomain(host) : null;
  const contact = obj(result['ContactInfo']);
  const email = str(result['linkedinEmail']) ?? str(contact['linkedinEmail']);
  const phone = str(contact['phoneNumber']);
  return {
    name,
    title: str(first?.['jobTitle'], 100) ?? str(result['headline'], 100),
    email: email ? goodEmail(email) : null,
    phone: phone ? goodPhone(phone) : null,
    linkedin: linkedinUrl(str(result['url'], 300) ?? linkedin, 'in') ?? linkedin,
    employers: [...new Set(current.flatMap((job) => [str(job['name']), str(obj(job['company'])['name']), site(job)]).filter((v): v is string => Boolean(v)))],
    company: str(firm['name']) ?? str(first?.['name']),
    domain,
  };
}

// ------------------------------------------------------------------ SignalHire

const SIGNALHIRE = 'https://www.signalhire.com/api/v1/candidate';

/** One person SignalHire's people search found: no contacts yet (`signalhirePerson` with the uid gives them). */
export interface SignalhireLead {
  uid: string;
  name: string;
  title: string | null;
  /** The companies of the first (latest) jobs, to compare with the job's company. */
  employers: string[];
}

/** What SignalHire says besides the contact details. */
export interface SignalhireExtra {
  /** Every email and phone it gave, the best first (all are kept). */
  emails: string[];
  phones: string[];
  /** Where the person works now, as SignalHire says (the first is shown). */
  employer: string | null;
  employers: string[];
  /** It answered from its own records only (no public address to send fresh ones to). */
  quick: boolean;
}

/** A boolean-query phrase: "Wow House Studio" as one, its quotes dropped. */
const phrase = (text: string) => `"${text.replace(/["()]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100)}"`;

/** The top of a company, for SignalHire's people search with no role asked. */
const TOP_QUERY = '(Founder OR "Co-Founder" OR Owner OR CEO OR "Chief Executive Officer" OR President OR "Managing Director")';

/**
 * SignalHire's people search at a company (its name, else its website's name):
 * by the full name when known, else by the role ("Head of Product"), else the
 * top (founders, owners, chiefs). No credit: it counts against the account's
 * daily search limit. Its profiles have no contacts and no LinkedIn.
 */
export async function signalhireSearch(key: string, query: { name: string | null; company: string; role: string | null }): Promise<SignalhireLead[]> {
  const body: Json = { currentCompany: phrase(companyForms(query.company)[0] ?? query.company), size: 10 };
  if (query.name) body['fullName'] = firstLast(query.name).slice(0, 100);
  else body['currentTitle'] = query.role && titleRank(query.role) < 2 ? phrase(query.role) : TOP_QUERY;
  const answer = await call('SignalHire', `${SIGNALHIRE}/searchByQuery`, post({ apikey: key }, body), 'SignalHire: today’s people searches are used up (its daily search limit).');
  if (answer.status === 422 || answer.status === 406 || answer.status === 404) {
    const why = str(answer.body['error'], 200) ?? str(answer.body['message'], 200);
    throw new SourceError(`SignalHire could not search the company’s people${why ? `: ${why}` : ` (${answer.status})`}.`);
  }
  return list(answer.body['profiles']).flatMap((row): SignalhireLead[] => {
    const uid = str(row['uid'], 64);
    const name = str(row['fullName']);
    if (!uid || !name) return [];
    const jobs = list(row['experience']);
    return [
      {
        uid,
        name,
        title: str(jobs[0]?.['title'], 100),
        employers: [...new Set(jobs.slice(0, 2).map((job) => str(job['company'])).filter((v): v is string => Boolean(v)))],
      },
    ];
  });
}

/** Best first: a work email before a personal one, a sure one (100) before a likely one (70). */
const rank = (row: Json, best: string) => (str(row['subType']) === best ? 2 : 0) + (Number(row['rating']) >= 100 ? 1 : 0);

/** One candidate SignalHire gave: its name, current job, emails, phones and LinkedIn. */
export function signalhireCandidate(candidate: Json, quick: boolean): FoundPerson & SignalhireExtra {
  const contacts = list(candidate['contacts']);
  const of = (type: string, best: string) =>
    contacts
      .filter((row) => str(row['type']) === type)
      .sort((a, b) => rank(b, best) - rank(a, best));
  const emails = [...new Set(of('email', 'work').map((row) => (typeof row['value'] === 'string' ? goodEmail(row['value']) : null)).filter((v): v is string => Boolean(v)))];
  const phones = [...new Set(of('phone', 'mobile').map((row) => (typeof row['value'] === 'string' ? goodPhone(row['value']) : null)).filter((v): v is string => Boolean(v)))];
  const li = list(candidate['social']).find((row) => str(row['type']) === 'li');
  const linkedin = str(li?.['link'], 300);
  const jobs = list(candidate['experience']);
  const now = jobs.filter((job) => job['current'] === true);
  const site = (job: Json) => {
    const value = str(job['website']);
    return value && value !== 'n/a' ? value : null;
  };
  const employers = [...new Set((now.length ? now : jobs.slice(0, 1)).flatMap((job) => [str(job['company']), site(job)]).filter((v): v is string => Boolean(v)))];
  return {
    name: str(candidate['fullName']) ?? '',
    title: str(now[0]?.['position'], 100) ?? str(candidate['headLine'], 100),
    email: emails[0] ?? null,
    phone: phones[0] ?? null,
    linkedin: linkedin ? linkedinUrl(linkedin, 'in') : null,
    emails: emails.slice(0, 5),
    phones: phones.slice(0, 5),
    employer: str(now[0]?.['company']) ?? null,
    employers,
    quick,
  };
}

/** How long SignalHire's answer is waited for at the callback. An object so the tests can shorten it. */
export const signalhireWait = { maxMs: 90_000 };

/**
 * One person by their LinkedIn or SignalHire's uid: 1 credit when found (none
 * when not). SignalHire collects fresh contacts and sends them to romva's public
 * address (`signalhire-callback.ts`); with none (a local server) it answers at
 * once from its own records only. Null: not found.
 */
export async function signalhirePerson(key: string, item: string): Promise<(FoundPerson & SignalhireExtra) | null> {
  const hook = signalhireHook(signalhireWait.maxMs);
  try {
    const answer = await call(
      'SignalHire',
      `${SIGNALHIRE}/search`,
      post({ apikey: key }, hook ? { items: [item], callbackUrl: hook.url } : { items: [item], withoutWaterfall: true }),
    );
    if (answer.status >= 400) {
      const why = str(answer.body['error'], 200) ?? str(answer.body['message'], 200);
      throw new SourceError(`SignalHire could not look this person up${why ? `: ${why}` : ` (${answer.status})`}.`);
    }
    const rows = hook ? await hook.answer : answer.raw;
    // Its answer never came: a credit may be spent all the same (SignalHire counts a match, sent or not).
    if (rows === undefined) throw new SourceError(`SignalHire did not send its answer within ${Math.round(signalhireWait.maxMs / 1000)} s. Try again later.`);
    const row = list(rows)[0];
    if (!row) throw new SourceError('SignalHire sent an empty answer.');
    const status = str(row['status']);
    if (status === 'credits_are_over') throw new SourceError('SignalHire has no credits left.', true);
    if (status === 'timeout_exceeded') throw new SourceError('SignalHire ran out of time on its side. Try again in a minute.');
    if (status === 'duplicate_query') throw new SourceError('SignalHire is still on the same search from a moment ago. Try again in a few minutes.');
    if (status !== 'success') return null;
    const person = signalhireCandidate(obj(row['candidate']), !hook);
    return person.name ? person : null;
  } finally {
    hook?.done();
  }
}

// ------------------------------------------------------------------ ContactOut

/**
 * ContactOut (api.contactout.com, docs read 2026-12-23): emails, work and personal, and phones. Three kinds of
 * credit: email and phone (1 each, only when found) and search (1 per profile its enrich or people search returns).
 */
const CONTACTOUT = 'https://api.contactout.com/v1';
/** It checks work emails while it answers: longer than the others. */
const CONTACTOUT_MS = 45_000;

const contactoutHeaders = (key: string) => ({ authorization: 'basic', token: key, accept: 'application/json' });

/** One ContactOut call. Null: it has no such person (404, by the status or in the body). */
async function contactoutCall(key: string, path: string, body?: Json): Promise<Json | null> {
  const init: RequestInit = body ? post(contactoutHeaders(key), body) : { headers: contactoutHeaders(key) };
  const answer = await call('ContactOut', `${CONTACTOUT}${path}`, init, undefined, CONTACTOUT_MS);
  const status = Number(answer.body['status_code'] ?? answer.status);
  if (answer.status === 404 || status === 404) return null;
  if (answer.status >= 400 || status >= 400) {
    const why = str(answer.body['message'], 200);
    throw new SourceError(`ContactOut could not look this person up${why ? `: ${why}` : ` (${status})`}.`);
  }
  return answer.body;
}

/** What ContactOut says of a person besides the contact shown. */
export interface ContactoutExtra {
  /** Every email and phone it gave, the best first (all are kept). */
  emails: string[];
  phones: string[];
  /** Their current company: name, domain and website (empty: not said). */
  employers: string[];
  /** The key had no phone credits, so only the email was asked. */
  noPhoneCredits: boolean;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string');

function contactoutProfile(profile: Json, noPhoneCredits: boolean): FoundPerson & ContactoutExtra {
  const checked = obj(profile['work_email_status']);
  const sure = (email: string) => (/^verified$/i.test(str(checked[email]) ?? '') ? 1 : 0);
  // A checked work email first, then the other work ones, the personal ones, and any other.
  const work = strings(profile['work_email']).sort((a, b) => sure(b) - sure(a));
  const emails = [...work, ...strings(profile['personal_email']), ...strings(profile['email'])].map((v) => goodEmail(v)).filter((v): v is string => Boolean(v));
  const phones = strings(profile['phone']).map((v) => goodPhone(v)).filter((v): v is string => Boolean(v));
  const company = obj(profile['company']);
  const url = str(profile['url'], 300) ?? str(profile['linkedin_url'], 300);
  const all = [...new Set(emails)];
  return {
    name: plainName(str(profile['full_name']) ?? ''),
    title: currentTitle(profile),
    email: all[0] ?? null,
    phone: phones[0] ?? null,
    linkedin: url ? linkedinUrl(url, 'in') : null,
    emails: all.slice(0, 5),
    phones: [...new Set(phones)].slice(0, 5),
    employers: [...new Set([str(company['name']), str(company['domain']), str(company['website'])].filter((v): v is string => Boolean(v)))],
    noPhoneCredits,
  };
}

/** The title of the current job, else the headline. */
function currentTitle(profile: Json): string | null {
  const now = list(profile['experience']).find((job) => job['is_current'] === true);
  return str(now?.['title'], 100) ?? str(profile['title'], 100) ?? str(profile['headline'], 100);
}

/**
 * One person. A LinkedIn with the name known: the contact details alone (email and phone credits). A LinkedIn alone
 * (`named` false), or a full name at a company: its enrich, which also says who they are (1 search credit more).
 * A key with no phone credits left is asked again for the email only. Null: not known; nothing is spent.
 */
export async function contactoutPerson(
  key: string,
  who: { linkedin: string; named: boolean } | { name: string; domain: string | null; company: string | null },
): Promise<(FoundPerson & ContactoutExtra) | null> {
  const ask = (phone: boolean) =>
    kept('contactout-person', { who, phone }, async () => {
      let body: Json | null;
      if ('linkedin' in who && who.named) {
        const query = new URLSearchParams({ profile: who.linkedin, include_phone: String(phone), email_type: 'personal,work' });
        body = await contactoutCall(key, `/people/linkedin?${query}`);
      } else {
        const at =
          'linkedin' in who
            ? { linkedin_url: who.linkedin }
            : { full_name: firstLast(who.name), ...(who.domain ? { company_domain: [rootDomain(who.domain)] } : { company: companyNames(who.company) }) };
        body = await contactoutCall(key, '/people/enrich', { ...at, include: ['work_email', 'personal_email', ...(phone ? ['phone'] : [])] });
      }
      const profile = obj(body?.['profile']);
      return Object.keys(profile).length ? contactoutProfile(profile, !phone) : null;
    });
  try {
    return await ask(true);
  } catch (error) {
    // Out of phone credits only? The email may still be paid for; when not, this fails the same way.
    if (!(error instanceof NoCredits)) throw error;
    return ask(false);
  }
}

/** One person ContactOut's people search found: no contacts yet. */
export interface ContactoutLead {
  name: string;
  title: string | null;
  linkedin: string;
  employers: string[];
}

/** Those of a name now at a company, else its top (founders, owners, chiefs): 1 search credit each, at most 5. */
export async function contactoutPeople(key: string, where: { domain: string | null; company: string | null }, name: string | null): Promise<ContactoutLead[]> {
  const ask: Json = {
    page: 1,
    page_size: 5,
    ...(name ? { name } : { job_title: TOP_TITLES }),
    ...(where.domain ? { domain: [`https://${rootDomain(where.domain)}`] } : { company: companyNames(where.company) }),
    match_experience: 'current',
    reveal_info: false,
  };
  return kept('contactout-people', ask, async () => {
    const body = await contactoutCall(key, '/people/search', ask);
    // An object by the LinkedIn address; an empty list when nobody.
    return Object.entries(obj(body?.['profiles'])).flatMap(([url, value]): ContactoutLead[] => {
      const row = obj(value);
      const person = str(row['full_name']);
      const linkedin = linkedinUrl(url, 'in');
      const company = obj(row['company']);
      if (!person || !linkedin) return [];
      return [{ name: plainName(person), title: currentTitle(row), linkedin, employers: [str(company['name']), str(company['domain'])].filter((v): v is string => Boolean(v)) }];
    });
  });
}
