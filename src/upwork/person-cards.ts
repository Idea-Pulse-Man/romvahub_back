/**
 * Upwork → Person cards (2026-12-10, the user: "user can make own card … only linkedin and save and then
 * user can find another contact info"): each user's own cards, typed in by hand (a LinkedIn alone is
 * enough), and the contact info found for them (`contact.service.ts` startCardContact). The page also
 * lists the people of the user's own jobs that were found with a LinkedIn, an email or a phone, kept in
 * `upwork_saved_people` (`saved-people.ts`) also after the job is deleted (2026-12-12); a person with only
 * a name and a city is not listed. One can be copied to a card of its own.
 */
import { Prisma } from '../generated/prisma/client.js';
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { EMPTY_CONTACT, withAll, type UpworkContact } from './contact-text.js';
import { endCard, reachable, savedContact, startCardContact, typedCardContact } from './contact.service.js';
import { peopleOf, personView, searchView, shownTexts, type UpworkPerson } from './people.js';
import { emptyOwn, isRestricted, ownFinds, seenPeople } from './activity.js';
import { learnEnglish } from './translate.js';
import { savedPeopleOf, savedPerson, worthKeeping } from './saved-people.js';
import type { SearchService } from './upwork-settings.js';

export interface CardInput {
  name: string | null;
  title: string | null;
  company: string | null;
  website: string | null;
  city: string | null;
  country: string | null;
  linkedin: string | null;
  email: string | null;
  phone: string | null;
  notes: string | null;
}

/** Jobs read to bring the kept people up to date: the user's newest this many. */
const JOBS_READ = 1_000;

type CardRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkPersonCard.findUnique>>>;

const asJson = (contact: UpworkContact) => withAll(contact) as unknown as Prisma.InputJsonObject;

export function cardView(row: CardRow) {
  return {
    kind: 'card' as const,
    id: row.id,
    name: row.name,
    title: row.title,
    company: row.company,
    website: row.website,
    city: row.city,
    country: row.country,
    linkedin: row.linkedin,
    notes: row.notes,
    contact: {
      ...searchView({ status: row.contactStatus, message: row.contactMessage, at: row.contactAt, by: row.contactBy }),
      info: savedContact(row.contact),
    },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function ownCard(userId: string, id: string): Promise<CardRow> {
  const row = await prisma.upworkPersonCard.findUnique({ where: { id } });
  if (!row || row.userId !== userId) throw new NotFoundError('No such person card.');
  return row;
}

const something = (input: CardInput) => Boolean(input.name || input.linkedin || input.email || input.phone);

/**
 * The user's cards, newest first, and the people kept from their jobs (`saved-people.ts`): `jobId` is the
 * user's job while they still have it, `jobState` says whether it is in the Trash or deleted.
 */
export async function listCards(userId: string) {
  const [cards, links] = await Promise.all([
    prisma.upworkPersonCard.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.upworkJobUser.findMany({
      where: { userId, job: { people: { not: Prisma.DbNull } } },
      orderBy: { createdAt: 'desc' },
      take: JOBS_READ,
      select: { job: { select: { id: true, title: true, people: true, clientCompany: true, clientCity: true, clientCountry: true } } },
    }),
  ]);
  const saved = (await savedPeopleOf(userId, links.map((link) => link.job))).filter((row) => !row.hiddenAt);
  const jobs = await prisma.upworkJobUser.findMany({
    where: { userId, jobId: { in: [...new Set(saved.map((row) => row.jobId))] } },
    select: { id: true, jobId: true, deletedAt: true },
  });
  const jobOf = new Map(jobs.map((job) => [job.jobId, job]));
  const all = saved.flatMap((row) => {
    const person = savedPerson(row);
    return person ? [{ row, person }] : [];
  });
  const people = await seenByUser(userId, all);
  await learnEnglish(people.flatMap(({ person }) => shownTexts(person)));
  return {
    cards: cards.map(cardView),
    fromJobs: people.map(({ row, person }) => {
      const view = personView(person);
      const job = jobOf.get(row.jobId);
      return {
        kind: 'job' as const,
        id: row.id,
        jobId: job?.id ?? null,
        jobState: !job ? ('deleted' as const) : job.deletedAt ? ('trash' as const) : ('live' as const),
        personId: person.id,
        jobTitle: row.jobTitle,
        name: view.name,
        title: view.title,
        company: view.company ?? row.clientCompany,
        location: view.location ?? row.clientLocation,
        linkedin: view.linkedin,
        match: view.match,
        weak: view.weak,
        right: view.right,
        foundBy: view.foundBy,
        contact: view.contact,
        createdAt: view.addedAt,
      };
    }),
  };
}

/** People kept from the user's jobs taken off the page; kept hidden, so the job's next change does not bring them back. */
export async function hideSavedPeople(userId: string, ids: string[]) {
  const { count } = await prisma.upworkSavedPerson.updateMany({ where: { userId, id: { in: ids }, hiddenAt: null }, data: { hiddenAt: new Date() } });
  return { removed: count };
}

/**
 * A new card. `from`: a person of one of the user's jobs, copied with the contact info found for them
 * (what the form says comes first).
 */
export async function createCard(userId: string, input: CardInput, from?: { savedId?: string | null; jobId?: string | null; personId?: string | null } | null) {
  let contact: UpworkContact | null = null;
  if (from) {
    const person = from.savedId ? await keptPerson(userId, from.savedId) : await jobPerson(userId, from.jobId, from.personId);
    contact = person.contact.info ? { ...EMPTY_CONTACT, ...person.contact.info } : null;
  }
  if (!something(input) && !reachable(contact)) throw new BadRequestError('Give the card a name, a LinkedIn, an email or a phone.');
  contact = typedCardContact(contact, { name: input.name, email: input.email ?? contact?.email ?? null, phone: input.phone ?? contact?.phone ?? null });
  const row = await prisma.upworkPersonCard.create({
    data: {
      userId,
      name: input.name ?? contact?.name ?? '',
      title: input.title,
      company: input.company,
      website: input.website,
      city: input.city,
      country: input.country,
      linkedin: input.linkedin ?? contact?.linkedin ?? null,
      notes: input.notes,
      ...(contact ? { contact: asJson(contact), contactStatus: reachable(contact) ? 'found' : null, contactAt: new Date(), contactBy: from ? 'job' : 'manual' } : {}),
    },
  });
  return cardView(row);
}

/**
 * People of jobs as `userId` sees them: a restricted user (2026-12-21, `activity.ts`) only the people and contact
 * details their own searches found, and only those left with something to reach them by.
 */
export async function seenByUser<T extends { row: { jobId: string }; person: UpworkPerson }>(userId: string, list: T[]): Promise<T[]> {
  if (list.length === 0 || !(await isRestricted(userId))) return list;
  const own = await ownFinds(userId, list.map((one) => one.row.jobId));
  return list.flatMap((one) => {
    const [seen] = seenPeople([one.person], own.get(one.row.jobId) ?? emptyOwn());
    return seen && worthKeeping(seen) ? [{ ...one, person: seen }] : [];
  });
}

/** A person kept from one of the user's jobs (the job may be deleted). */
async function keptPerson(userId: string, id: string) {
  const row = await prisma.upworkSavedPerson.findUnique({ where: { id } });
  const person = row && row.userId === userId ? savedPerson(row) : null;
  const [seen] = person && row ? await seenByUser(userId, [{ row, person }]) : [];
  if (!seen) throw new NotFoundError('No such person.');
  return seen.person;
}

/** A person of one of the user's jobs. */
async function jobPerson(userId: string, jobId: string | null | undefined, personId: string | null | undefined) {
  const link = jobId ? await prisma.upworkJobUser.findUnique({ where: { id: jobId }, select: { userId: true, jobId: true, job: { select: { people: true } } } }) : null;
  if (!link || link.userId !== userId) throw new NotFoundError('No such Upwork job.');
  const person = peopleOf(link.job.people).find((p) => p.id === personId);
  const [seen] = person ? await seenByUser(userId, [{ row: { jobId: link.jobId }, person }]) : [];
  if (!seen) throw new NotFoundError('No such person on this job.');
  return seen.person;
}

/** The card as the form says: every field, empty ones cleared. Email and phone typed are kept by searches. */
export async function updateCard(userId: string, id: string, input: CardInput) {
  const row = await ownCard(userId, id);
  const before = savedContact(row.contact);
  if (!something(input) && !reachable(before)) throw new BadRequestError('Give the card a name, a LinkedIn, an email or a phone.');
  const contact = typedCardContact(before, { name: input.name, email: input.email, phone: input.phone });
  const finding = row.contactStatus === 'finding';
  const updated = await prisma.upworkPersonCard.update({
    where: { id },
    data: {
      name: input.name ?? '',
      title: input.title,
      company: input.company,
      website: input.website,
      city: input.city,
      country: input.country,
      linkedin: input.linkedin,
      notes: input.notes,
      ...(contact !== before
        ? {
            contact: contact ? asJson(contact) : Prisma.DbNull,
            ...(finding ? {} : { contactStatus: contact && reachable(contact) ? 'found' : row.contactStatus === 'found' ? null : row.contactStatus }),
          }
        : {}),
    },
  });
  return cardView(updated);
}

export async function deleteCards(userId: string, ids: string[]) {
  const { count } = await prisma.upworkPersonCard.deleteMany({ where: { userId, id: { in: ids } } });
  return { deleted: count };
}

/** Find contact info for the card; returns the card (finding). `done` settles when the search ends (tests). */
export async function findCardContact(userId: string, id: string, input: { service?: SearchService | null; keyId?: string | null }) {
  await ownCard(userId, id);
  const started = await startCardContact(userId, id, input);
  return { card: cardView(await ownCard(userId, id)), done: started.done };
}

/** Stops the card's running search: what was found before stays, a late answer is not taken. */
export async function stopCardSearch(userId: string, id: string) {
  const row = await ownCard(userId, id);
  if (row.contactStatus === 'finding') {
    const before = savedContact(row.contact);
    await endCard(id, row.contactAt, {
      status: reachable(before) ? 'found' : 'failed',
      message: 'Stopped. What was found before is kept.',
      by: row.contactBy ?? 'stopped',
    });
  }
  return cardView(await ownCard(userId, id));
}
