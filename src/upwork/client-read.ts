/**
 * romva's rules on a job betaU sent (PLAN.md §3 B, 2026-12-18): betaU 2.6.0+ sends only what the page shows
 * (Upwork's own data, the description, the client's box and history); who the client is (`client-rules.ts`)
 * and whether a watch's job is skipped are worked out here, never in betaU. An older betaU still sends its
 * own client name and company: they are read the same way, the rules filling what they lack.
 */
import { AI_NAMES } from '../ai/web-search/index.js';
import { clientNames, realCompany } from './contact-text.js';
import { readClient, RULES_VERSION, type ClientRead } from './client-rules.js';
import type { UpworkJobInput } from './upwork.schemas.js';

/** The client of a job betaU read: its people (newest first) and company. */
export function readInput(job: UpworkJobInput): ClientRead {
  // An older betaU's own: "Jorge and Carlos" (1.4.5) is two people.
  const names = clientNames({ clientName: job.clientName ?? null, clientNames: job.clientNames ?? null });
  return readClient({
    title: job.title,
    description: job.description ?? '',
    upworkCompany: job.clientCompany,
    history: job.context?.history,
    historyItems: job.context?.historyItems,
    reviewsText: job.context?.reviews,
    freelancerReviews: job.context?.freelancerReviews,
    names,
  });
}

const RULE_FIELDS = ['clientName', 'clientNames', 'clientCompany'] as const;
const isEmpty = (value: unknown) => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What the rules (`RULES_VERSION`) may write on a job that has the client's facts already: what is empty, and
 * what older rules wrote — a value still equal to their own last answer (`rulesFacts`), never one a user
 * picked or an AI found. A job read by betaU's own rules (`rulesVersion` null) only gets what it lacks.
 * `stamp`: the job is to be marked as read by these rules (with `read` as their answer).
 */
export function newerRules(
  had: { rulesVersion: number | null; rulesFacts: unknown } & Partial<Record<(typeof RULE_FIELDS)[number], unknown>>,
  read: ClientRead,
): { data: Partial<ClientRead>; stamp: boolean } {
  if (had.rulesVersion !== null && had.rulesVersion >= RULES_VERSION) return { data: {}, stamp: false };
  const before = (had.rulesFacts && typeof had.rulesFacts === 'object' ? had.rulesFacts : null) as Partial<ClientRead> | null;
  const data: Partial<ClientRead> = {};
  for (const key of RULE_FIELDS) {
    const next = read[key];
    if (isEmpty(next)) continue;
    const now = had[key];
    const byRules = had.rulesVersion !== null && before !== null && same(now, before[key]);
    if (isEmpty(now) || (byRules && !same(now, next))) (data as Record<string, unknown>)[key] = next;
  }
  return { data, stamp: true };
}

/** A history that starts as the page writes it, titles and all. */
const isTitledHistory = (text: string | null | undefined) => /^\s*client['’]s recent history/i.test(text ?? '');
/** The history of a job saved before 12-23 without its past jobs' titles ("A job"): the kept reviews have them. */
export function titledHistory(row: { clientHistory: string | null; clientReviewText: string | null }): string | null {
  const untitled = !row.clientHistory || /\nA job\nJan 2000 - Jan 2000\n/.test(row.clientHistory);
  return untitled && isTitledHistory(row.clientReviewText) ? row.clientReviewText : row.clientHistory;
}

/** The job with the client the rules read. */
export function withRules(job: UpworkJobInput): UpworkJobInput & ClientRead {
  return { ...job, ...readInput(job) };
}

/**
 * The client's history to keep on the job for the next rules: as the page showed it, or Upwork's own items as text.
 * 12-23: a watch's job sends its items without the past jobs' titles, but its `reviews` is the same history with them
 * ("Web content writing for www.izonemart.com"), so that one is kept.
 */
export function historyOf(job: UpworkJobInput): string | null {
  if (job.context?.history) return job.context.history;
  if (isTitledHistory(job.context?.reviews)) return job.context!.reviews!;
  const items = (job.context?.historyItems ?? []).filter((item) => item.review);
  if (!items.length) return null;
  return [
    "Client's recent history",
    ...items.flatMap((item) => ['A job', 'Jan 2000 - Jan 2000', item.review!, ...(item.freelancer ? [`To freelancer: ${item.freelancer}`] : []), 'Billed: -']),
  ]
    .join('\n')
    .slice(0, 15_000);
}

/** The job names nobody: no name, no company ("Individual" is none); a city or country at most. */
export function knowsNobody(job: { title: string; clientName?: string | null; clientNames?: string[] | null; clientCompany?: string | null }): boolean {
  return !job.clientName && !(job.clientNames ?? []).length && !realCompany(job.clientCompany, job.title);
}

const known = (value: unknown) => value !== null && value !== undefined && value !== '';

/** betaU 2.3.2's "Hide clients known only by their country": no reviews, and no city, company or name. */
export function knownOnlyByCountry(job: UpworkJobInput & ClientRead): boolean {
  return known(job.clientCountry) && !job.clientReviews && !known(job.clientCity) && knowsNobody(job);
}

/**
 * The quick find's answer found nothing about the client (betaU 1.6.6): no name, no company, no website, no
 * company LinkedIn/email/phone, nobody under "people"; a city or country at most, or no JSON at all.
 */
export function foundNothing(answer: string | null | undefined): boolean {
  const text = String(answer ?? '');
  let a: Record<string, unknown>;
  try {
    a = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>;
  } catch {
    return true;
  }
  if (!a || typeof a !== 'object') return true;
  const value = (v: unknown) => String((v && typeof v === 'object' ? (v as { value?: unknown }).value : v) ?? '').trim();
  const real = (v: unknown) => value(v) !== '' && !/^(unknown|not (known|found|available)|n\/?a|none|null|-+|\?)$/i.test(value(v));
  const company = (a.company && typeof a.company === 'object' ? a.company : {}) as Record<string, unknown>;
  const any =
    [a.client_name, a.poster_name, company.website, company.linkedin, company.email, company.phone].some(real) ||
    (real(company.name) && Boolean(realCompany(value(company.name))));
  const more = [company.more_emails, company.more_phones].some((list) => Array.isArray(list) && list.some(real));
  const people = Array.isArray(a.people) && a.people.some((p) => p && typeof p === 'object' && real((p as { name?: unknown }).name));
  return !any && !more && !people;
}

/**
 * Why a watch's job read by betaU 2.6.0+ is not kept, after its quick find (betaU 1.6.6 and 1.8.7 decided it
 * itself before): the AI found nothing, or did not answer, and the job names nobody. Null: kept. Hand saves
 * are always kept.
 */
export function skipAfterQuickFind(job: UpworkJobInput & ClientRead): { why: string; nobody: boolean } | null {
  const quick = job.quickFind;
  if (job.source !== 'watch' || !quick || !knowsNobody(job)) return null;
  const ai = AI_NAMES[quick.site] ?? quick.site;
  if (typeof quick.answer === 'string' && foundNothing(quick.answer)) return { why: `${ai} found nothing about the client`, nobody: true };
  if (quick.failed) return { why: `${ai} did not answer and the job names nobody`, nobody: false };
  return null;
}

/** "2.6.0" ≥ "2.5.9": betaU's version from its header. */
export function versionAtLeast(version: string | null, least: string): boolean {
  if (!version) return false;
  const a = version.split('.').map(Number);
  const b = least.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

/** The first betaU that leaves the client and the skips to romva. */
export const RULES_BETAU = '2.6.0';
