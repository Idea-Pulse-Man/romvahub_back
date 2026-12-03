/**
 * Where a search stands (Find LinkedIn, Find contact info), and the people Find
 * LinkedIn suggested for a job (`upwork_jobs.people`), each with its own
 * contact. A job is shared by its users, so two searches for two people of one
 * job can end at the same moment: people are changed under a row lock
 * (`withJobLock`), never by writing back a copy read earlier.
 */
import { randomBytes } from 'node:crypto';
import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../prisma.js';
import { EMPTY_CONTACT, type UpworkContact } from './contact-text.js';
import type { FoundProfile } from './questions.js';

export type SearchStatus = 'none' | 'finding' | 'found' | 'not_found' | 'need_info' | 'failed';

/**
 * What ran a search, and how: "hunter" (a contact service), "chatgpt:api" (the
 * user's key), "gemini:tab-wait:<task>" (waiting for betaU), "gemini:tab:<task>"
 * (betaU is asking), "chatgpt:key" (it failed for the key: a tab can be used).
 */
export interface By {
  service: string;
  via: 'api' | 'tab-wait' | 'tab' | 'key' | null;
  taskId: string | null;
}

export function parseBy(by: string | null | undefined): By | null {
  if (!by) return null;
  const [service = '', via = '', taskId = ''] = by.split(':');
  return {
    service,
    via: via === 'api' || via === 'tab-wait' || via === 'tab' || via === 'key' ? via : null,
    taskId: taskId || null,
  };
}

export const byText = (service: string, via?: By['via'], taskId?: string | null) =>
  [service, via, via && taskId ? taskId : null].filter(Boolean).join(':');

/** How long a search may say "finding" before it counts as cut off. */
const STALE_MS = { 'tab-wait': 2 * 60_000, tab: 12 * 60_000, other: 5 * 60_000 };

export interface SearchView {
  status: SearchStatus;
  message: string | null;
  at: string | null;
  /** The service or AI ("hunter", "chatgpt"), and how ("api", "tab"). */
  service: string | null;
  via: 'api' | 'tab' | null;
  /** It failed for the AI's key: offer a new tab with that AI instead. */
  retryInTab: boolean;
}

const time = (at: Date | string | null | undefined) => (at ? new Date(at) : null);

export function searchView(raw: {
  status: string | null | undefined;
  message: string | null | undefined;
  at: Date | string | null | undefined;
  by: string | null | undefined;
}): SearchView {
  const by = parseBy(raw.by);
  const at = time(raw.at);
  let status = (raw.status ?? 'none') as SearchStatus;
  let message = raw.message ?? null;
  if (status === 'finding') {
    const limit = by?.via === 'tab-wait' ? STALE_MS['tab-wait'] : by?.via === 'tab' ? STALE_MS.tab : STALE_MS.other;
    if (!at || at.getTime() < Date.now() - limit) {
      status = 'failed';
      message =
        by?.via === 'tab-wait'
          ? 'betaU did not take the search. Is betaU signed in, with its Chrome open?'
          : by?.via === 'tab'
            ? 'The AI’s window did not answer in time. Try again.'
            : 'The search was cut off. Try again.';
    }
  }
  return {
    status,
    message,
    at: at?.toISOString() ?? null,
    service: by?.service || null,
    via: by?.via === 'api' || by?.via === 'key' ? 'api' : by?.via ? 'tab' : null,
    retryInTab: status === 'failed' && by?.via === 'key',
  };
}

/** Still finding (not cut off): a second click waits for it instead of starting another. */
export const isRunning = (raw: Parameters<typeof searchView>[0]) => searchView(raw).status === 'finding';

// ------------------------------------------------------------------ people

export interface PersonContact {
  status: SearchStatus;
  message: string | null;
  at: string | null;
  by: string | null;
  info: UpworkContact | null;
}

export interface UpworkPerson {
  id: string;
  name: string;
  title: string | null;
  company: string | null;
  location: string | null;
  linkedin: string | null;
  match: 'strong' | 'possible';
  reason: string;
  /** The page the AI found them on. */
  source: string | null;
  /** The AI that suggested them ("ChatGPT"). */
  foundBy: string;
  /** Marked "Right person" by a user of the job: the list shows this person's contact. */
  right: boolean;
  addedAt: string;
  contact: PersonContact;
}

export const NO_CONTACT: PersonContact = { status: 'none', message: null, at: null, by: null, info: null };

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const str = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** The people as saved; anything malformed is left out rather than trusted. */
export function peopleOf(json: unknown): UpworkPerson[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((raw): UpworkPerson[] => {
    const row = obj(raw);
    const id = str(row['id']);
    const name = str(row['name']);
    if (!id || !name) return [];
    const contact = obj(row['contact']);
    const info = contact['info'] && typeof contact['info'] === 'object' ? ({ ...EMPTY_CONTACT, ...obj(contact['info']) } as UpworkContact) : null;
    return [
      {
        id,
        name,
        title: str(row['title']),
        company: str(row['company']),
        location: str(row['location']),
        linkedin: str(row['linkedin']),
        match: row['match'] === 'strong' ? 'strong' : 'possible',
        reason: str(row['reason']) ?? '',
        source: str(row['source']),
        foundBy: str(row['foundBy']) ?? 'AI',
        right: row['right'] === true,
        addedAt: str(row['addedAt']) ?? new Date(0).toISOString(),
        contact: {
          status: (str(contact['status']) ?? 'none') as SearchStatus,
          message: str(contact['message']),
          at: str(contact['at']),
          by: str(contact['by']),
          info,
        },
      },
    ];
  });
}

export const peopleJson = (people: UpworkPerson[]) => people as unknown as Prisma.InputJsonValue;

export function personView(person: UpworkPerson) {
  const { by: _by, ...contact } = person.contact;
  return { ...person, contact: { ...searchView(person.contact), info: contact.info } };
}

const sameProfile = (a: UpworkPerson, b: FoundProfile) =>
  (a.linkedin && a.linkedin.toLowerCase() === b.linkedin.toLowerCase()) || a.name.toLowerCase() === b.name.toLowerCase();

/** The people already there stay (with what was found for them); new ones are added, strongest first, 10 at most. */
export function addPeople(existing: UpworkPerson[], found: FoundProfile[], foundBy: string): UpworkPerson[] {
  const people = [...existing];
  for (const profile of found) {
    const known = people.find((person) => sameProfile(person, profile));
    if (known) {
      known.title ??= profile.title;
      known.company ??= profile.company;
      known.location ??= profile.location;
      known.linkedin ??= profile.linkedin;
      if (profile.match === 'strong') known.match = 'strong';
      continue;
    }
    people.push({
      id: randomBytes(6).toString('base64url'),
      ...profile,
      foundBy,
      right: false,
      addedAt: new Date().toISOString(),
      contact: { ...NO_CONTACT },
    });
  }
  const rank = (person: UpworkPerson) => (person.right ? 0 : person.match === 'strong' ? 1 : 2);
  return people.sort((a, b) => rank(a) - rank(b)).slice(0, 10);
}

/** Who Find contact info's icon is for: the person marked right, else the one strong match. */
export function contactTarget(people: UpworkPerson[]): UpworkPerson | null {
  const right = people.find((person) => person.right);
  if (right) return right;
  const strong = people.filter((person) => person.match === 'strong');
  return strong.length === 1 ? strong[0]! : null;
}

type Tx = Prisma.TransactionClient;
type JobRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkJob.findUnique>>>;

/** Runs `work` with the job's row locked: what it reads is what it changes. */
export function withJobLock<T>(jobId: string, work: (tx: Tx, job: JobRow) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM upwork_jobs WHERE id = ${jobId}::uuid FOR UPDATE`;
    const job = await tx.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
    return work(tx, job);
  });
}
