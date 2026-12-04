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
import { EMPTY_CONTACT, withAll, type UpworkContact } from './contact-text.js';
import { PERSON_ROLES, type FoundProfile, type PersonRole } from './questions.js';

export type SearchStatus = 'none' | 'finding' | 'found' | 'not_found' | 'need_info' | 'failed';

/**
 * What ran a search, and how: "hunter" (a contact service), "chatgpt:api" (the
 * user's key), "gemini:tab-wait:<task>" (waiting for betaU), "gemini:queued:<task>"
 * (a quick find in betaU's queue), "gemini:tab:<task>" (betaU is asking),
 * "chatgpt:key" (it failed for the key: a tab can be used).
 */
export interface By {
  service: string;
  via: 'api' | 'tab-wait' | 'queued' | 'tab' | 'key' | null;
  taskId: string | null;
}

export function parseBy(by: string | null | undefined): By | null {
  if (!by) return null;
  const [service = '', via = '', taskId = ''] = by.split(':');
  return {
    service,
    via: via === 'api' || via === 'tab-wait' || via === 'queued' || via === 'tab' || via === 'key' ? via : null,
    taskId: taskId || null,
  };
}

export const byText = (service: string, via?: By['via'], taskId?: string | null) =>
  [service, via, via && taskId ? taskId : null].filter(Boolean).join(':');

/** How long a search may say "finding" before it counts as cut off. */
const STALE_MS = { 'tab-wait': 2 * 60_000, queued: 125 * 60_000, tab: 12 * 60_000, other: 5 * 60_000 };

export interface SearchView {
  status: SearchStatus;
  message: string | null;
  at: string | null;
  /** The service or AI ("hunter", "chatgpt"), and how ("api", "tab"). */
  service: string | null;
  via: 'api' | 'tab' | null;
  /** It failed for the AI's key: offer a new tab with that AI instead. */
  retryInTab: boolean;
  /** A quick find waiting in betaU's queue. */
  queued: boolean;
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
    const limit = by?.via === 'tab-wait' || by?.via === 'queued' || by?.via === 'tab' ? STALE_MS[by.via] : STALE_MS.other;
    if (!at || at.getTime() < Date.now() - limit) {
      status = 'failed';
      message =
        by?.via === 'tab-wait' || by?.via === 'queued'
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
    queued: status === 'finding' && by?.via === 'queued',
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
  /** The job's poster, or the company's CEO, founder, co-founder or owner (null: not said). */
  role: PersonRole | null;
  company: string | null;
  location: string | null;
  linkedin: string | null;
  match: 'strong' | 'possible';
  reason: string;
  /** The page the AI found them on. */
  source: string | null;
  /** What suggested them: an AI ("ChatGPT"), "Job page" (betaU's rules) or "Website". */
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
    const saved = contact['info'] && typeof contact['info'] === 'object' ? obj(contact['info']) : null;
    const info = saved ? withAll({ ...EMPTY_CONTACT, ...saved, emails: [], phones: [] } as UpworkContact, { emails: saved['emails'], phones: saved['phones'] }) : null;
    return [
      {
        id,
        name,
        title: str(row['title']),
        role: (PERSON_ROLES as readonly string[]).includes(str(row['role']) ?? '') ? (str(row['role']) as PersonRole) : null,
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

const sameProfile = (a: UpworkPerson, b: Pick<FoundProfile, 'name' | 'linkedin'>) =>
  Boolean(a.linkedin && b.linkedin && a.linkedin.toLowerCase() === b.linkedin.toLowerCase()) || a.name.toLowerCase() === b.name.toLowerCase();

/** An email or phone found with the person: their contact, marked "not checked" by who found it. */
function withDetails(contact: PersonContact, profile: FoundProfile, foundBy: string): PersonContact {
  if (!profile.email && !profile.phone && !profile.linkedin) return contact;
  const info: UpworkContact = withAll(
    contact.info
      ? { ...contact.info, sources: [...contact.info.sources] }
      : { ...EMPTY_CONTACT, name: profile.name, title: profile.title, sources: [] },
  );
  const before = JSON.stringify(info);
  info.email ??= profile.email;
  info.phone ??= profile.phone;
  info.linkedin ??= profile.linkedin;
  withAll(info, { emails: profile.moreEmails, phones: profile.morePhones });
  if (JSON.stringify(info) === before) return contact;
  const source = `${foundBy} (not checked)`;
  if (!info.sources.includes(source)) info.sources.push(source);
  const reachable = Boolean(info.email || info.phone || info.linkedin);
  return {
    status: contact.status === 'finding' ? contact.status : reachable ? 'found' : contact.status,
    message: contact.message,
    at: contact.status === 'finding' ? contact.at : new Date().toISOString(),
    by: contact.by,
    info,
  };
}

/** The people already there stay (with what was found for them); new ones are added, strongest first, 10 at most. */
export function addPeople(existing: UpworkPerson[], found: FoundProfile[], foundBy: string): UpworkPerson[] {
  const people = [...existing];
  for (const profile of found) {
    const known = people.find((person) => sameProfile(person, profile));
    if (known) {
      known.title ??= profile.title;
      known.role ??= profile.role;
      known.company ??= profile.company;
      known.location ??= profile.location;
      known.linkedin ??= profile.linkedin;
      known.source ??= profile.source;
      if (profile.match === 'strong') known.match = 'strong';
      known.contact = withDetails(known.contact, profile, foundBy);
      continue;
    }
    people.push({
      id: randomBytes(6).toString('base64url'),
      name: profile.name,
      title: profile.title,
      role: profile.role,
      company: profile.company,
      location: profile.location,
      linkedin: profile.linkedin,
      match: profile.match,
      reason: profile.reason,
      source: profile.source,
      foundBy,
      right: false,
      addedAt: new Date().toISOString(),
      contact: withDetails({ ...NO_CONTACT }, profile, foundBy),
    });
  }
  // The person picked first; then the poster, strong matches, the rest.
  const rank = (person: UpworkPerson) => (person.right ? 0 : person.role === 'poster' ? 1 : person.match === 'strong' ? 2 : 3);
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
