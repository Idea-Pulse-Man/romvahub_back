/**
 * Who a job's client is, as one short key, so a contact or people found for
 * one job of theirs are used again, for free, for their other jobs: their own
 * website when the job gives it, else their company and country, else their
 * first name with their city, country and join date. "" when the job tells too
 * little to know the client again.
 */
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

/** The company the description names for its website ("Acme (https://acme.com)"), when betaU found none. */
export function companyOf(job: Pick<ClientFacts, 'description' | 'clientCompany' | 'title'>): string | null {
  const own = realCompany(job.clientCompany, job.title);
  if (own) return own;
  const site = ownWebsite(job.description, null);
  return site ? companyByDomain(job.description, site) : null;
}
