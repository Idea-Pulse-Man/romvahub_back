/**
 * Find contact, the part that asks others: the client's own website, and the
 * contact services with the user's own key (Hunter, Tavily, Prospeo, Icypeas;
 * `service-keys.ts`). Each call answers with plain facts, or throws a
 * SourceError worded for the person who pressed the button (`keyProblem`: the
 * key was refused or its credits are gone). `contact.service.ts` decides what
 * to ask and what to keep.
 */
import { fetchJobPage } from '../jobs/fetch-page.js';
import { readViaReader } from '../jobs/reader.js';
import { logger } from '../logger.js';
import { goodEmail, goodPhone, linkedinUrl, readPage, titleRank, type PageFacts } from './contact-text.js';

const TIMEOUT_MS = 15_000;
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
async function call(service: string, url: string, init: RequestInit): Promise<{ status: number; body: Json }> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new SourceError(`${service} did not answer.`);
  }
  const body = obj(await response.json().catch(() => null));
  if (response.status === 401 || response.status === 403) throw new SourceError(`${service} refused the API key.`, true);
  if (response.status === 402) throw new SourceError(`${service} has no credits left.`, true);
  if (response.status === 429) throw new RateLimited(service, response.headers);
  if (response.status >= 500) throw new SourceError(`${service} has a problem (${response.status}).`);
  return { status: response.status, body };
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
  else params.set('company', where.company ?? '');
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
  const params = new URLSearchParams({ full_name: name });
  if (where.domain) params.set('domain', where.domain);
  else params.set('company', where.company ?? '');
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
}

/**
 * One person, as the key is set: `email` — the email only, 1 credit; `phone` —
 * only a person with a mobile (Prospeo's only_verified_mobile), 10 credits, the
 * email free with it; no mobile: NO_MATCH, nothing spent. 0 when not found.
 *
 * Asked with the person's LinkedIn alone when it is known (Prospeo needs nothing
 * else, and a company name that is off would only spoil the match); otherwise the
 * full name with the website, or the company name when there is no website
 * (Prospeo: a company name alone matches poorly).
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
  },
  finds: 'email' | 'phone' = 'email',
): Promise<(FoundPerson & ProspeoExtra) | null> {
  const data = who.personId
    ? { person_id: who.personId }
    : who.linkedin
      ? { linkedin_url: who.linkedin }
      : { full_name: who.name, ...(who.domain ? { company_website: who.domain } : who.company ? { company_name: who.company } : {}) };
  const { body } = await prospeoCall(
    key,
    'https://api.prospeo.io/enrich-person',
    post({ 'X-KEY': key }, { ...(finds === 'phone' ? { enrich_mobile: true, only_verified_mobile: true } : {}), data }),
  );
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
    name,
    title: str(person['current_job_title'], 100),
    phone: phone ? goodPhone(phone) : null,
    email: address ? goodEmail(address) : null,
    linkedin: linkedin ? linkedinUrl(linkedin, 'in') : null,
  };
}

/** One person Prospeo's people search found: no email or phone yet (`prospeoPerson` with the id gives them). */
export interface ProspeoLead {
  id: string;
  name: string;
  title: string | null;
  linkedin: string | null;
  /** The current company's name and websites, to compare with the job's company. */
  employers: string[];
}

/**
 * Prospeo's people search at a company (its website, else its name), for a
 * person with no LinkedIn and no full name: "Founder, Kohabit". `role` asked
 * for: those whose job title has it ("Head of Product"); a founder's or a chief's
 * role, or none: Prospeo's founders, owners and chiefs. 1 credit for a page of up
 * to 25 found, nothing when nobody is; the same page again within 30 days is free.
 */
export async function prospeoSearch(key: string, where: { domain: string | null; company: string | null }, role: string | null): Promise<ProspeoLead[]> {
  const company = where.domain ? { websites: { include: [where.domain] } } : { names: { include: [where.company ?? ''] } };
  const people =
    role && titleRank(role) < 2
      ? { person_job_title: { include: [role.slice(0, 100)], match_mode: 'CONTAINS' } }
      : { person_seniority: { include: ['Founder/Owner', 'C-Suite'] } };
  const { body } = await prospeoCall(key, 'https://api.prospeo.io/search-person', post({ 'X-KEY': key }, { page: 1, filters: { company, ...people } }));
  if (body['error'] === true) {
    const code = str(body['error_code']);
    if (code === 'NO_RESULTS') return [];
    if (code === 'INSUFFICIENT_CREDITS') throw new SourceError('Prospeo has no credits left.', true);
    if (code === 'INVALID_API_KEY') throw new SourceError('Prospeo refused the API key.', true);
    if (code === 'PLAN_REQUIRED') throw new SourceError('Prospeo’s people search needs a higher Prospeo plan for this.');
    const why = str(body['filter_error'], 300);
    throw new SourceError(`Prospeo could not search the company’s people${code ? ` (${code}${why ? `: ${why}` : ''})` : ''}.`);
  }
  return list(body['results']).flatMap((row): ProspeoLead[] => {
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
      },
    ];
  });
}

// ------------------------------------------------------------------ Icypeas

/** The titles at the top of a company, for Icypeas' people search. */
const TOP_TITLES = ['CEO', 'Chief Executive Officer', 'Founder', 'Co-Founder', 'Cofounder', 'Owner', 'President', 'Managing Director'];

const icypeasHeaders = (key: string) => ({ authorization: key });

/** How often and how long an Icypeas email search is waited for. An object so the tests can shorten it. */
export const icypeasWait = { everyMs: 3_000, maxMs: 60_000 };

function icypeasFailure(body: Json, what: string): never {
  const errors = list(body['validationErrors']).map((row) => str(row['message'])).filter(Boolean);
  throw new SourceError(`Icypeas could not ${what}${errors.length ? `: ${errors.join('; ')}` : '.'}`);
}

/** The people at the top of a company, with their LinkedIn: 0.02 credit each, at most 5. */
export async function icypeasPeople(key: string, where: { domain: string | null; company: string | null }): Promise<FoundPerson[]> {
  const company = where.domain
    ? { currentCompanyWebsite: { include: [where.domain] } }
    : { currentCompanyName: { include: [where.company ?? ''] } };
  const { body } = await call(
    'Icypeas',
    'https://app.icypeas.com/api/find-people',
    post(icypeasHeaders(key), { query: { currentJobTitle: { include: TOP_TITLES }, ...company }, pagination: { size: 5 } }),
  );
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

/** One person's email: 1 credit when found. Icypeas answers later: its result is read every few seconds. */
export async function icypeasEmail(key: string, name: string, domainOrCompany: string): Promise<string | null> {
  const [first = '', ...rest] = name.trim().split(/\s+/);
  const { body } = await call(
    'Icypeas',
    'https://app.icypeas.com/api/email-search',
    post(icypeasHeaders(key), { firstname: first, lastname: rest.join(' '), domainOrCompany }),
  );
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
    const found = list(obj(item?.['results'])['emails']).find((row) => !['undeliverable', 'not_found'].includes(str(row['certainty']) ?? ''));
    const email = str(found?.['email']);
    return email ? goodEmail(email) : null;
  }
  throw new SourceError('Icypeas took too long. Try again in a minute.');
}
