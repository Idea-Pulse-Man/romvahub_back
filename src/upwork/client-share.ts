/**
 * What is found later goes to all the client's jobs (2026-12-29, the user's screenshot: three posts of Alper,
 * "Word Game Play Testing in Indonesian / Italian / Russian": the email was on the first only). `clients.ts`
 * gives a job the client's people once, when it has none; from then on each job had its own copy. Here a job's
 * people and contact go onto the same people of the client's other jobs:
 *
 * - only what they lack (email, phone, LinkedIn, title…); what a job has stays;
 * - what a user typed on one job goes to the others, over what a search found there; what was typed or emptied
 *   on the other job itself, later, stays;
 * - a person a newer Find people found comes too; one removed from a job stays removed there.
 */
import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../prisma.js';
import { squash, withAll, type UpworkContact } from './contact-text.js';
import { savedContact } from './contact.service.js';
import { fuller, linkedinSlug, NO_CONTACT, peopleJson, peopleOf, personRank, samePerson, sameProfile, type PersonContact, type UpworkPerson } from './people.js';

/** Said on a contact that came from another job of the client. */
export const FOUND_ELSEWHERE = 'Saved for this client: found for another job of theirs.';

const MAX_PEOPLE = 10;
const timeOf = (at: string | Date | null | undefined) => (at ? new Date(at).getTime() || 0 : 0);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The details `into` lacks, from `from`; null: nothing new. */
function filled(into: UpworkContact, from: UpworkContact): UpworkContact | null {
  const c: UpworkContact = { ...into, emails: [...into.emails], phones: [...into.phones], sources: [...into.sources] };
  for (const field of ['name', 'title', 'email', 'phone', 'linkedin', 'company', 'website', 'companyEmail', 'companyPhone', 'companyLinkedin'] as const) c[field] ??= from[field];
  if (!into.email && c.email) c.emailBy = from.emailBy ?? null;
  if (from.elsewhere?.length) c.elsewhere = [...new Set([...(into.elsewhere ?? []), ...from.elsewhere])].slice(-10);
  withAll(c, { emails: from.emails, phones: from.phones });
  const told = (x: UpworkContact) => [x.email, x.phone, x.linkedin, x.title, x.company, x.website, x.companyEmail, x.companyPhone, x.companyLinkedin, x.emails, x.phones];
  if (same(told(c), told(withAll({ ...into, emails: [...into.emails], phones: [...into.phones] })))) return null;
  c.sources = [...new Set([...into.sources, ...from.sources])];
  return c;
}

/** The contact of the same person on another job, after `from`'s; null: it stays as it is. */
function contactFrom(into: PersonContact, from: PersonContact): PersonContact | null {
  if (!from.info || from.status === 'finding' || into.status === 'finding') return null;
  const typed = (c: PersonContact) => c.by === 'manual';
  // Typed (or emptied) by hand: the last one typed is right on every job.
  if (typed(from) && (!typed(into) || timeOf(from.at) > timeOf(into.at))) return same(from.info, into.info) ? null : { ...from };
  if (typed(into)) return null;
  if (!into.info) return { ...from, message: FOUND_ELSEWHERE };
  const info = filled(into.info, from.info);
  if (!info) return null;
  const news = Boolean((info.email && !into.info.email) || (info.phone && !into.info.phone) || (info.linkedin && !into.info.linkedin));
  return news ? { status: 'found', message: FOUND_ELSEWHERE, at: from.at, by: from.by, info } : { ...into, info };
}

const slugOf = (person: UpworkPerson) => linkedinSlug(person.linkedin ?? person.contact.info?.linkedin ?? '');

/** The same person on two jobs of one client: never with two LinkedIns. */
const isSame = (a: UpworkPerson, b: UpworkPerson) => {
  const [x, y] = [slugOf(a), slugOf(b)];
  return !(x && y && x !== y) && sameProfile(a, b);
};

/**
 * `target`'s people with what `source`'s know; null: nothing new. `searchedAt`: the target's own last Find people:
 * a person found after it is added, one older was not kept there.
 */
export function peopleFrom(target: UpworkPerson[], source: UpworkPerson[], searchedAt: Date | null): { people: UpworkPerson[]; added: boolean } | null {
  let changed = false;
  let added = false;
  const people = target.map((person) => {
    const theirs = source.filter((one) => isSame(one, person));
    // "Anna" beside Anna Berg and Anna Holm: nobody knows whose.
    if (theirs.length !== 1 || target.filter((one) => isSame(one, theirs[0]!)).length !== 1) return person;
    const from = theirs[0]!;
    const next: UpworkPerson = { ...person };
    const contact = contactFrom(person.contact, from.contact);
    if (contact) next.contact = contact;
    next.name = samePerson(person.name, from.name) ? fuller(person.name, from.name) : person.name;
    if (from.aka?.length) next.aka = [...new Set([...(person.aka ?? []), ...from.aka])].filter((one) => squash(one) !== squash(next.name)).slice(0, 10);
    next.linkedin ??= from.linkedin;
    next.title ??= from.title;
    next.company ??= from.company;
    next.website ??= from.website ?? null;
    next.atClient ??= from.atClient ?? null;
    next.location ??= from.location;
    // The fuller name or the LinkedIn was only possible there: so it is here.
    if ((next.name !== person.name || next.linkedin !== person.linkedin) && from.match === 'possible') {
      next.match = 'possible';
      next.reason = from.reason;
    }
    if (contact && !person.weak) next.weak = from.weak;
    if (same(next, person)) return person;
    changed = true;
    return next;
  });
  for (const one of source) {
    if (people.length >= MAX_PEOPLE || !searchedAt || timeOf(one.addedAt) <= searchedAt.getTime() || people.some((person) => sameProfile(person, one))) continue;
    people.push({ ...one, right: false, contact: one.contact.status === 'finding' ? { ...NO_CONTACT, info: one.contact.info } : one.contact });
    changed = true;
    added = true;
  }
  return changed ? { people: added ? people.sort((a, b) => personRank(a) - personRank(b)) : people, added } : null;
}

type ShareJob = { id: string; people: unknown; contact: unknown; contactStatus: string | null; contactBy: string | null; contactAt: Date | null; linkedinStatus: string | null; linkedinAt: Date | null };
const SHARED = { id: true, people: true, contact: true, contactStatus: true, contactBy: true, contactAt: true, linkedinStatus: true, linkedinAt: true } as const;

const ownContact = (job: ShareJob): PersonContact => ({
  status: (job.contactStatus ?? 'none') as PersonContact['status'],
  message: null,
  at: job.contactAt?.toISOString() ?? null,
  by: job.contactBy,
  info: savedContact(job.contact as Prisma.JsonValue),
});

/** The job's people, the one its own contact names with that contact's details too (the list shows them together: `reachOf`). */
function knownPeople(job: ShareJob): UpworkPerson[] {
  const people = peopleOf(job.people);
  const own = ownContact(job);
  const info = own.info;
  if (own.status !== 'found' || !info?.name) return people;
  const theirs = people.filter((person) => samePerson(person.name, info.name!));
  const person = theirs.length === 1 ? theirs[0]! : null;
  if (!person || person.contact.status === 'finding' || person.contact.by === 'manual') return people;
  const more = person.contact.info ? filled(person.contact.info, info) : info;
  if (more) person.contact = { status: 'found', message: null, at: own.at, by: own.by === 'manual' ? null : own.by, info: more };
  return people;
}

/** What `source` gives `target`, as the row's new values; null: nothing. */
function giving(target: ShareJob, source: ShareJob): Prisma.UpworkJobUpdateInput | null {
  const data: Prisma.UpworkJobUpdateInput = {};
  const people = peopleFrom(peopleOf(target.people), knownPeople(source), target.linkedinStatus === 'found' ? target.linkedinAt : null);
  if (people) {
    data.people = peopleJson(people.people);
    // As of now: a card removed here later is not added again.
    if (people.added) data.linkedinAt = new Date();
  }
  // The job's own contact, found on both. One with none takes the client's (`fillFromClient`); what a clicked search
  // that found nothing says stays on its job.
  const [mine, theirs] = [ownContact(target), ownContact(source)];
  if (mine.status === 'found' && mine.info && theirs.info && (!mine.info.name || !theirs.info.name || samePerson(mine.info.name, theirs.info.name))) {
    const contact = contactFrom(mine, theirs);
    if (contact) {
      data.contact = contact.info as unknown as Prisma.InputJsonObject;
      data.contactStatus = contact.status;
      if (contact.message) data.contactMessage = contact.message;
      data.contactBy = contact.by;
      if (contact.at) data.contactAt = new Date(contact.at);
    }
  }
  return Object.keys(data).length ? data : null;
}

/** What one job (`from`), or each of them (null), knows of the client's people, onto the client's other jobs. How many changed. */
export async function spreadFinds(clientId: string, from: string | null): Promise<number> {
  const jobs: ShareJob[] = await prisma.upworkJob.findMany({ where: { clientId }, select: SHARED, orderBy: { createdAt: 'desc' }, take: 100 });
  const sources = jobs.filter((job) => (!from || job.id === from) && (savedContact(job.contact as Prisma.JsonValue) || peopleOf(job.people).length > 0));
  let count = 0;
  for (const target of jobs) {
    const others = sources.filter((source) => source.id !== target.id);
    if (!others.some((source) => giving(target, source))) continue;
    // Worked out again on the locked row: a search may have ended meanwhile.
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM upwork_jobs WHERE id = ${target.id}::uuid FOR UPDATE`;
      for (const source of others) {
        const row: ShareJob = await tx.upworkJob.findUniqueOrThrow({ where: { id: target.id }, select: SHARED });
        const data = giving(row, source);
        if (data) await tx.upworkJob.update({ where: { id: target.id }, data });
      }
    });
    count += 1;
  }
  return count;
}

/** Once at each start: clients with several jobs whose finds were kept on one of them only. How many jobs got some. */
export async function spreadAll(): Promise<number> {
  const clients = await prisma.upworkJob.groupBy({ by: ['clientId'], where: { clientId: { not: null } }, _count: { _all: true }, having: { clientId: { _count: { gt: 1 } } } });
  let count = 0;
  for (const { clientId } of clients) if (clientId) count += await spreadFinds(clientId, null).catch(() => 0);
  return count;
}
