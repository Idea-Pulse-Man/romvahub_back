/**
 * Who a job's client is, as one short key, so a contact or people found for
 * one job of theirs are used again, for free, for their other jobs: their own
 * website when the job gives it, else their company and country, else their
 * first name with their city, country and join date. "" when the job tells too
 * little to know the client again.
 */
import { createHash } from 'node:crypto';
import { companyByDomain, domainOf, isSharedHost, ownWebsite, realCompany, squash, squashCompany } from './contact-text.js';

export interface ClientFacts {
  description: string;
  clientCompany: string | null;
  /** The job's title: a company that is only its title (or a task in it) is none. */
  title?: string | null;
  clientName: string | null;
  clientCity: string | null;
  clientCountry: string | null;
  clientMemberSince: string | null;
}

/** `found`: what a search found about the company (its website, its name), when it was sure. */
export function clientKey(job: ClientFacts, found?: { website?: string | null; company?: string | null } | null): string {
  const typed = domainOf(found?.website ?? null);
  const own = realCompany(job.clientCompany, job.title);
  const domain = typed && !isSharedHost(typed) ? typed : ownWebsite(job.description, own);
  if (domain) return `d:${domain}`;
  const company = own || realCompany(found?.company) || null;
  if (company && squashCompany(company).length >= 2) return `c:${squashCompany(company)}/${squash(job.clientCountry)}`;
  if (job.clientName && (job.clientCity || job.clientCountry) && job.clientMemberSince) {
    return `p:${squash(job.clientName)}/${squash(job.clientCity)}/${squash(job.clientCountry)}/${squash(job.clientMemberSince)}`;
  }
  return '';
}

/** "Belinda Bodmer": a first and a last name, each two letters or more (not Upwork's "Eyal S."). */
function fullName(name: string | null | undefined): string | null {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  if (words.some((word) => word.endsWith('.') || squash(word).length < 2)) return null;
  return squash(words.join(' '));
}

/**
 * 2026-12-15, the user: "still you don't know about same person, same client job post".
 * Keys for a job that tells too little for `clientKey` (no city, no join date, "Individual"):
 * - `n:` the client's full name with their country ("Belinda Bodmer", Switzerland);
 * - `t:` the same post (its title and description word for word) with the country: a client
 *   who posts one job again and again.
 * Weaker than `clientKey`: a client found by these must not differ in city, join date or
 * company (`clients.ts` `conflicts`).
 */
export function weakKeys(job: ClientFacts): string[] {
  const keys: string[] = [];
  const country = squash(job.clientCountry);
  const name = fullName(job.clientName);
  if (name && country) keys.push(`n:${name}/${country}`);
  const text = squash(job.description);
  const title = squash(job.title);
  if (title && text.length >= 80) keys.push(`t:${createHash('sha1').update(`${title}|${text}`).digest('hex').slice(0, 20)}/${country}`);
  return keys;
}

/** The company the description names for its website ("Acme (https://acme.com)"), when betaU found none. */
export function companyOf(job: Pick<ClientFacts, 'description' | 'clientCompany' | 'title'>): string | null {
  const own = realCompany(job.clientCompany, job.title);
  if (own) return own;
  const site = ownWebsite(job.description, null);
  return site ? companyByDomain(job.description, site) : null;
}
