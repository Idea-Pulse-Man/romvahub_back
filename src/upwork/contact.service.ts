/**
 * Find contact: the job poster's phone, email and LinkedIn, or the CEO's,
 * founder's or owner's of their company.
 *
 * - Easy find (`startFind` with nothing filled in) uses what the job says: the
 *   client's website, company, name and place.
 * - Manual find: the same search with the person's own details (`startFind`
 *   with input), or the contact typed in by hand (`saveContact`).
 *
 * A search runs in the background; the job's `contactStatus` says where it is.
 * Free sources come first: the client's website, then web search, then the
 * services with few credits. Nothing is guessed from a first name and a city:
 * without a company, a website or a full name there is nothing to look for.
 */
import { Prisma } from '../generated/prisma/client.js';
import { ConflictError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import {
  EMPTY_CONTACT,
  companyByDomain,
  domainName,
  domainOf,
  emailsIn,
  isGenericEmail,
  isSharedHost,
  linkedinUrl,
  ownWebsite,
  squash,
  squashCompany,
  titleRank,
  type UpworkContact,
} from './contact-text.js';
import {
  SourceError,
  contactServices,
  hunterCompany,
  hunterEmail,
  prospeoPerson,
  readWebsite,
  webSearch,
  type FoundPerson,
} from './contact-sources.js';
import type { FindContactInput, SaveContactInput } from './upwork.schemas.js';

export type ContactStatus = 'finding' | 'found' | 'not_found' | 'need_info' | 'failed';

/** A search still "finding" after this was cut off (the server restarted). */
const STALE_MS = 5 * 60_000;
/** The same client's contact, found for another job, is used again for this long. */
const REUSE_MS = 90 * 86_400_000;

interface ContactRow {
  contactStatus: string | null;
  contact: Prisma.JsonValue;
  contactMessage: string | null;
  contactAt: Date | null;
}

const isStale = (at: Date | null) => !at || at.getTime() < Date.now() - STALE_MS;

const savedContact = (value: Prisma.JsonValue): UpworkContact | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? { ...EMPTY_CONTACT, ...(value as unknown as Partial<UpworkContact>) }
    : null;

/** The job's contact as the API sends it. `none`: never looked for. */
export function contactView(row: ContactRow) {
  const cutOff = row.contactStatus === 'finding' && isStale(row.contactAt);
  return {
    status: (cutOff ? 'failed' : (row.contactStatus ?? 'none')) as ContactStatus | 'none',
    message: cutOff ? 'The search was cut off. Try again.' : row.contactMessage,
    at: row.contactAt?.toISOString() ?? null,
    info: savedContact(row.contact),
  };
}

const reachable = (c: UpworkContact) =>
  Boolean(c.email || c.phone || c.linkedin || c.companyEmail || c.companyPhone || c.companyLinkedin);

// ------------------------------------------------------------------ the search

export interface Lookup {
  name: string | null;
  company: string | null;
  website: string | null;
  city: string | null;
  country: string | null;
  description: string;
}

const words = (name: string | null) => (name ?? '').trim().split(/\s+/).map(squash).filter(Boolean);
const isFullName = (name: string | null): name is string => words(name).length >= 2;
/** The same first and last name; a middle name or initial does not matter. */
const sameName = (a: string, b: string) => {
  const [x, y] = [words(a), words(b)];
  return x.length > 0 && y.length > 0 && x[0] === y[0] && x.at(-1) === y.at(-1);
};

/** What is looked for: the website and company, typed in or read from the description. */
export function resolveLookup(input: Lookup) {
  const typed = domainOf(input.website);
  const domain = typed && !isSharedHost(typed) ? typed : ownWebsite(input.description, input.company);
  const company = input.company || (domain ? companyByDomain(input.description, domain) : null);
  return { domain, company };
}

function lookupKey(input: Lookup): string | null {
  const { domain, company } = resolveLookup(input);
  const where = domain ?? (company ? `${squashCompany(company)}/${squash(input.country)}` : null);
  return where ? `${where}|${squash(input.name)}` : null;
}

/** "Jane Doe - Founder & CEO - Acme | LinkedIn" → the name, and the rest. */
function linkedinTitle(title: string) {
  const [name = '', ...rest] = title.replace(/\s*[|–-]\s*LinkedIn.*$/i, '').split(/\s+[-–—|]\s+/);
  return { name: name.replace(/,.*$/, '').trim(), rest: rest.join(' - ').trim() };
}

export async function findContact(
  input: Lookup,
): Promise<{ status: ContactStatus; contact: UpworkContact; message: string | null }> {
  const on = contactServices();
  const contact: UpworkContact = { ...EMPTY_CONTACT, sources: [] };
  const problems: string[] = [];
  const add = (source: string) => {
    if (!contact.sources.includes(source)) contact.sources.push(source);
  };
  /** A source that fails is noted, and the others still run. */
  const attempt = async <T>(work: () => Promise<T>): Promise<T | null> => {
    try {
      return await work();
    } catch (err) {
      if (!(err instanceof SourceError)) throw err;
      if (!problems.includes(err.message)) problems.push(err.message);
      return null;
    }
  };

  let { domain, company } = resolveLookup(input);
  const wanted = input.name;
  if (!domain && !company && !isFullName(wanted)) {
    return {
      status: 'need_info',
      contact,
      message: 'The job does not say the client’s company or website. Add one with Manual find.',
    };
  }
  const place = [input.city, input.country].filter(Boolean).join(' ');

  // The company's website, when only its name is known. Another company may have that name.
  if (!domain && company && on.tavily) {
    const results = await attempt(() => webSearch(`${company} ${place} official website`));
    const match = results
      ?.map((r) => domainOf(r.url))
      .find((d) => d && !isSharedHost(d) && domainName(d) === squashCompany(company));
    if (match) {
      domain = match;
      contact.sure = false;
    }
  }

  /** Takes a person found, or (the same person) what is still missing. */
  const take = (person: Partial<FoundPerson> & { name: string }, source: string) => {
    if (contact.name && !sameName(contact.name, person.name)) return;
    contact.name ??= person.name;
    contact.title ??= person.title ?? null;
    contact.email ??= person.email ?? null;
    contact.phone ??= person.phone ?? null;
    contact.linkedin ??= person.linkedin ?? null;
    add(source);
  };
  /** The job poster (by their name), else whoever is nearest the top. With a full name, only that person will do. */
  const best = <T extends { name: string; title: string | null }>(people: T[]): T | undefined => {
    const isWanted = (p: T) =>
      isFullName(wanted) ? sameName(p.name, wanted) : Boolean(wanted) && words(p.name)[0] === words(wanted)[0];
    return people
      .map((p) => ({ p, score: (isWanted(p) ? 10 : 0) + titleRank(p.title) }))
      .filter((r) => r.score >= (isFullName(wanted) ? 10 : 1))
      .sort((a, b) => b.score - a.score)[0]?.p;
  };

  // 1. The client's own website: free.
  const site = domain ? await attempt(() => readWebsite(domain!)) : null;
  if (site && domain) {
    company ??= site.companyName;
    const person = best(site.people);
    if (person) take(person, 'Website');
    const own = [...new Set([...emailsIn(input.description), ...site.emails])].filter((address) => {
      const at = address.split('@')[1]!;
      return at === domain || at.endsWith(`.${domain}`) || isSharedHost(at);
    });
    contact.companyEmail = own.find(isGenericEmail) ?? own.find((address) => address !== contact.email) ?? null;
    contact.companyPhone = site.phones[0] ?? null;
    contact.companyLinkedin = site.companyLinkedin;
    if (reachable(contact)) add('Website');
  }
  if (isFullName(wanted)) contact.name ??= wanted;

  // 2. LinkedIn, by web search: only what the search results say.
  const searchLinkedin = async () => {
    if (!on.tavily || contact.linkedin || (!company && !contact.name)) return;
    const query = contact.name
      ? `${contact.name} ${company ?? place}`
      : `${company} ${wanted ?? ''} founder CEO owner ${place}`;
    const results = (await attempt(() => webSearch(query, ['linkedin.com']))) ?? [];
    const at = squashCompany(company);
    const near = squash(input.city || input.country);
    const people = results.flatMap((r) => {
      const linkedin = linkedinUrl(r.url, 'in');
      const { name, rest } = linkedinTitle(r.title);
      if (!linkedin || !isFullName(name)) return [];
      // The profile has to name the company; without one, the place.
      const needed = at.length >= 3 ? at : near;
      if (!needed || !squash(`${r.title} ${r.text}`).includes(needed)) return [];
      return [{ name, title: titleRank(rest) > 0 ? rest.slice(0, 100) : null, linkedin }];
    });
    const person = contact.name ? people.find((p) => sameName(p.name, contact.name!)) : best(people);
    if (person) {
      take(person, 'Web search');
      if (!domain) contact.sure = false;
    }
    if (!contact.companyLinkedin && at.length >= 3) {
      const page = results.find((r) => linkedinUrl(r.url, 'company') && squashCompany(linkedinTitle(r.title).name) === at);
      if (page) {
        contact.companyLinkedin = linkedinUrl(page.url, 'company');
        add('Web search');
      }
    }
  };
  await searchLinkedin();

  // 3. The email, from Hunter.
  if (on.hunter && !contact.email && (domain || company)) {
    if (contact.name) {
      const name = contact.name;
      const person = await attempt(() => hunterEmail(name, { domain, company }));
      if (person?.email) take({ ...person, name }, 'Hunter');
    } else {
      const found = await attempt(() => hunterCompany({ domain, company }));
      const person = found ? best(found.people) : undefined;
      if (found && person) {
        if (!domain) contact.sure = false;
        domain ??= found.domain;
        company ??= found.company;
        take(person, 'Hunter');
        await searchLinkedin();
      }
    }
  }

  // 4. The mobile number, from Prospeo: its credits are the scarcest, so last.
  if (on.prospeo && !contact.phone && isFullName(contact.name) && (domain || company || contact.linkedin)) {
    const name = contact.name;
    const person = await attempt(() => prospeoPerson({ name, domain, company, linkedin: contact.linkedin }));
    if (person && (person.phone || person.email || person.linkedin)) take(person, 'Prospeo');
  }

  contact.company = company;
  contact.website = domain ? `https://${domain}` : null;
  const status: ContactStatus = reachable(contact) ? 'found' : problems.length > 0 ? 'failed' : 'not_found';
  return { status, contact, message: problems.join(' ') || null };
}

// ------------------------------------------------------------------ the job

/** What was typed in by hand stays; the search fills in the rest, for the same person only. */
export function keepManual(before: UpworkContact | null, found: UpworkContact): UpworkContact {
  if (!before || before.mode !== 'manual') return found;
  const same = !before.name || !found.name || sameName(before.name, found.name);
  const base: UpworkContact = same
    ? found
    : { ...found, name: null, title: null, email: null, phone: null, linkedin: null };
  const kept = Object.fromEntries(Object.entries(before).filter(([, value]) => value !== null)) as Partial<UpworkContact>;
  return {
    ...base,
    ...kept,
    sure: before.sure && found.sure,
    sources: [...new Set([...before.sources, ...base.sources])],
  };
}

const asJson = (contact: UpworkContact) => contact as unknown as Prisma.InputJsonObject;

/** Marks the job as being searched and returns at once; `done` settles when the search has ended. */
export async function startFind(id: string, input: FindContactInput): Promise<{ done: Promise<void> }> {
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id } });
  const before = savedContact(job.contact);
  const typed = before?.mode === 'manual' ? before : null;
  const lookup: Lookup = {
    name: input.name ?? typed?.name ?? job.clientName,
    company: input.company ?? typed?.company ?? job.clientCompany,
    website: input.website ?? typed?.website ?? null,
    city: input.city ?? job.clientCity,
    country: input.country ?? job.clientCountry,
    description: job.description,
  };
  const startedAt = new Date();
  const { count } = await prisma.upworkJob.updateMany({
    where: {
      id,
      OR: [
        { contactStatus: null },
        { contactStatus: { not: 'finding' } },
        { contactAt: null },
        { contactAt: { lt: new Date(startedAt.getTime() - STALE_MS) } },
      ],
    },
    data: { contactStatus: 'finding', contactMessage: null, contactAt: startedAt },
  });
  if (count === 0) throw new ConflictError('This job’s contact is being looked for already.');

  // Only while it is still this search's turn: a contact saved by hand meanwhile wins.
  const finish = (data: Prisma.UpworkJobUpdateManyMutationInput) =>
    prisma.upworkJob.updateMany({
      where: { id, contactStatus: 'finding', contactAt: startedAt },
      data: { ...data, contactAt: new Date() },
    });

  const run = async () => {
    try {
      const key = lookupKey(lookup);
      // Found for another job of this client: used again, at no cost. Asking again for the same job searches anew.
      if (key && !job.contactStatus) {
        const other = await prisma.upworkJob.findFirst({
          where: { contactKey: key, contactStatus: 'found', contactAt: { gt: new Date(Date.now() - REUSE_MS) }, id: { not: id } },
          orderBy: { contactAt: 'desc' },
          select: { contact: true },
        });
        const known = other ? savedContact(other.contact) : null;
        if (known?.mode === 'easy') {
          await finish({
            contactStatus: 'found',
            contact: asJson(known),
            contactMessage: 'Already found for another job of this client.',
          });
          return;
        }
      }
      const result = await findContact(lookup);
      if (result.status !== 'found' && before && reachable(before)) {
        await finish({
          contactStatus: 'found',
          contactMessage: ['Nothing new was found.', result.message].filter(Boolean).join(' '),
        });
        return;
      }
      const contact = keepManual(before, result.contact);
      await finish({
        contactStatus: result.status,
        contact: asJson(contact),
        contactMessage: result.message,
        // A contact kept by hand is this job's own: never used for another.
        contactKey: contact.mode === 'easy' ? key : null,
      });
    } catch (err) {
      logger.error({ err, jobId: id }, 'Find contact failed');
      await finish({ contactStatus: 'failed', contactMessage: 'The search failed. Try again.' });
    }
  };
  return { done: run().catch((err: unknown) => logger.error({ err, jobId: id }, 'Find contact could not be saved')) };
}

/** The contact typed in by hand. All empty: the contact is removed. */
export async function saveContact(id: string, input: SaveContactInput): Promise<void> {
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id }, select: { contact: true } });
  const contact: UpworkContact = {
    ...EMPTY_CONTACT,
    ...input,
    sources: [...new Set([...(savedContact(job.contact)?.sources ?? []), 'By hand'])],
    mode: 'manual',
  };
  const empty = Object.values(input).every((value) => !value);
  await prisma.upworkJob.update({
    where: { id },
    data: {
      contact: empty ? Prisma.DbNull : asJson(contact),
      contactStatus: empty ? null : reachable(contact) ? 'found' : 'not_found',
      contactMessage: null,
      contactKey: null,
      contactAt: empty ? null : new Date(),
    },
  });
}
