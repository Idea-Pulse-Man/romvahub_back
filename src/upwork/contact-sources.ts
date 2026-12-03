/**
 * Find contact, the part that asks others: the client's own website, and the
 * services whose key is set (Hunter, Tavily, Prospeo). Each call answers with
 * plain facts, or throws a SourceError worded for the person who pressed the
 * button. `contact.service.ts` decides what to ask and what to keep.
 */
import { env } from '../env.js';
import { fetchJobPage } from '../jobs/fetch-page.js';
import { readViaReader } from '../jobs/reader.js';
import { goodEmail, goodPhone, linkedinUrl, readPage, type PageFacts } from './contact-text.js';

const TIMEOUT_MS = 15_000;
/** Pages of the client's website read for one search, the first page included. */
const MAX_PAGES = 4;

export class SourceError extends Error {}

export const contactServices = () => ({
  website: true,
  hunter: Boolean(env.HUNTER_API_KEY),
  tavily: Boolean(env.TAVILY_API_KEY),
  prospeo: Boolean(env.PROSPEO_API_KEY),
});

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(obj) : []);
const str = (value: unknown, max = 200): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

/** The answer as JSON with its HTTP status. The request, which holds the key, is never in an error. */
async function call(service: string, url: string, init: RequestInit): Promise<{ status: number; body: Json }> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new SourceError(`${service} did not answer.`);
  }
  const body = obj(await response.json().catch(() => null));
  if (response.status === 401 || response.status === 403) throw new SourceError(`${service} refused the API key.`);
  if (response.status === 402) throw new SourceError(`${service} has no credits left.`);
  if (response.status === 429) throw new SourceError(`${service}: too many requests, or no credits left.`);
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

const hunterHeaders = () => ({ 'X-API-KEY': env.HUNTER_API_KEY ?? '' });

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
export async function hunterCompany(where: { domain: string | null; company: string | null }) {
  const params = new URLSearchParams({ limit: '5', type: 'personal', seniority: 'executive' });
  if (where.domain) params.set('domain', where.domain);
  else params.set('company', where.company ?? '');
  const { body } = await call('Hunter', `https://api.hunter.io/v2/domain-search?${params}`, { headers: hunterHeaders() });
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
export async function hunterEmail(name: string, where: { domain: string | null; company: string | null }) {
  const params = new URLSearchParams({ full_name: name });
  if (where.domain) params.set('domain', where.domain);
  else params.set('company', where.company ?? '');
  const { body } = await call('Hunter', `https://api.hunter.io/v2/email-finder?${params}`, { headers: hunterHeaders() });
  const data = obj(body['data']);
  return hunterPerson(data, data['email']);
}

// ------------------------------------------------------------------ Tavily (web search)

export interface SearchResult {
  title: string;
  url: string;
  text: string;
}

export async function webSearch(query: string, domains?: string[]): Promise<SearchResult[]> {
  const { status, body } = await call(
    'Tavily',
    'https://api.tavily.com/search',
    post(
      { authorization: `Bearer ${env.TAVILY_API_KEY ?? ''}` },
      { query: query.slice(0, 390), max_results: 10, search_depth: 'basic', ...(domains ? { include_domains: domains } : {}) },
    ),
  );
  // 432 / 433: the plan's credits are used up.
  if (status === 432 || status === 433) throw new SourceError('Tavily has no credits left.');
  return list(body['results'])
    .map((row) => ({ title: str(row['title'], 300) ?? '', url: str(row['url'], 1000) ?? '', text: str(row['content'], 3000) ?? '' }))
    .filter((row) => row.url);
}

// ------------------------------------------------------------------ Prospeo

/** One person's mobile number and email: 10 credits with a mobile, 1 with an email only, 0 when not found. */
export async function prospeoPerson(who: {
  name: string;
  domain: string | null;
  company: string | null;
  linkedin: string | null;
}): Promise<FoundPerson | null> {
  const { body } = await call(
    'Prospeo',
    'https://api.prospeo.io/enrich-person',
    post(
      { 'X-KEY': env.PROSPEO_API_KEY ?? '' },
      {
        enrich_mobile: true,
        data: {
          full_name: who.name,
          ...(who.domain ? { company_website: who.domain } : {}),
          ...(who.company ? { company_name: who.company } : {}),
          ...(who.linkedin ? { linkedin_url: who.linkedin } : {}),
        },
      },
    ),
  );
  if (body['error'] === true) {
    const code = str(body['error_code']);
    if (code === 'NO_MATCH') return null;
    if (code === 'INSUFFICIENT_CREDITS') throw new SourceError('Prospeo has no credits left.');
    if (code === 'INVALID_API_KEY') throw new SourceError('Prospeo refused the API key.');
    throw new SourceError('Prospeo could not look this person up.');
  }
  const person = obj(body['person']);
  const name = str(person['full_name']);
  if (!name) return null;
  const mobile = obj(person['mobile']);
  const email = obj(person['email']);
  const linkedin = str(person['linkedin_url']);
  // What is not revealed comes with stars in it ("+1 415-3**-****").
  const shown = (part: Json, key: string) => {
    const value = str(part[key]);
    return part['revealed'] === true && value && !value.includes('*') ? value : null;
  };
  const phone = shown(mobile, 'mobile_international') ?? shown(mobile, 'mobile');
  const address = shown(email, 'email');
  return {
    name,
    title: str(person['current_job_title'], 100),
    phone: phone ? goodPhone(phone) : null,
    email: address ? goodEmail(address) : null,
    linkedin: linkedin ? linkedinUrl(linkedin, 'in') : null,
  };
}
