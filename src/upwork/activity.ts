/**
 * Upwork activity and restricted users (2026-12-21).
 *
 * The user: "upwork admin dashboard, can see users action rate, so how many linkedin, email, and phone find, and
 * how many use prospeo, signal hire, icypeas credit" (every service: "3, all service"); "admin can select the user
 * restrict … only can see own card, not auto-updated"; "only restricted user can't see, another user can see
 * restrict user find info".
 *
 * One row per search a user ran (`upwork_activity`): Find people, Find contact info for a job's contact, one of its
 * people or a person card, with what it brought (the people, emails, phones and LinkedIns), and one row for the
 * credits a contact service's key lost after a search (read again right after it: `service-keys.ts` afterUse).
 * The admin's Activity page counts them (`activityReport`).
 *
 * A restricted user's view of a shared job keeps only what their own rows hold (`seenJob`): the people their Find
 * people brought (the job page's and the website's people stay: they come with the job), and the emails, phones and
 * LinkedIns their searches brought or they typed. Their searches start from what they see, so a contact someone
 * else found never stops them ("already has an email"), and what they find is added to the shared job for the
 * others (`mergeContact`), never over it.
 */
import { prisma } from '../prisma.js';
import { EMPTY_CONTACT, linkedinUrl, withAll, type UpworkContact } from './contact-text.js';
import { NO_CONTACT, type UpworkPerson } from './people.js';

export type ActivityKind = 'people' | 'contact' | 'card' | 'typed' | 'credits';

/** The contact services whose credits are counted (an AI's key spends money, not credits: its searches are counted). */
export const CREDIT_SERVICES = ['hunter', 'tavily', 'prospeo', 'icypeas', 'signalhire', 'contactout'] as const;

// ------------------------------------------------------------------ values

const emailKey = (value: string) => value.trim().toLowerCase();
const phoneKey = (value: string) => value.replace(/\D/g, '');
const linkedinKey = (value: string) => (linkedinUrl(value) ?? value.trim()).toLowerCase().replace(/\/+$/, '');

export interface Values {
  emails: string[];
  phones: string[];
  linkedins: string[];
}

const NONE: Values = { emails: [], phones: [], linkedins: [] };

const uniq = (values: Array<string | null | undefined>, key: (value: string) => string) => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value?.trim()) continue;
    const k = key(value);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(value.trim());
  }
  return out;
};

/** Every email, phone and LinkedIn of a contact (the person's and the company's). */
export function valuesOf(c: UpworkContact | null | undefined): Values {
  if (!c) return NONE;
  return {
    emails: uniq([c.email, c.companyEmail, ...(c.emails ?? [])], emailKey),
    phones: uniq([c.phone, c.companyPhone, ...(c.phones ?? [])], phoneKey),
    linkedins: uniq([c.linkedin, c.companyLinkedin], linkedinKey),
  };
}

/** What `after` has that `before` had not. */
export function newValues(after: UpworkContact | null | undefined, before: UpworkContact | null | undefined): Values {
  const a = valuesOf(after);
  const b = valuesOf(before);
  const minus = (list: string[], gone: string[], key: (value: string) => string) => {
    const known = new Set(gone.map(key));
    return list.filter((value) => !known.has(key(value)));
  };
  return {
    emails: minus(a.emails, b.emails, emailKey),
    phones: minus(a.phones, b.phones, phoneKey),
    linkedins: minus(a.linkedins, b.linkedins, linkedinKey),
  };
}

// ------------------------------------------------------------------ writing

export interface SearchRecord {
  userId: string;
  kind: ActivityKind;
  service: string;
  services?: string[];
  jobId?: string | null;
  personId?: string | null;
  cardId?: string | null;
  status?: string | null;
  people?: string[];
  values?: Values;
  /** For the users' work log (`work-log.ts`): how it ran (api, tab, key), what it said, and when it started. */
  via?: string | null;
  message?: string | null;
  startedAt?: Date | string | null;
}

/** Notes one search. Never fails the search it is about. */
export async function recordSearch(record: SearchRecord): Promise<void> {
  const values = record.values ?? NONE;
  await prisma.upworkActivity
    .create({
      data: {
        userId: record.userId,
        kind: record.kind,
        service: record.service,
        services: [...new Set(record.services ?? [])],
        jobId: record.jobId ?? null,
        personId: record.personId ?? null,
        cardId: record.cardId ?? null,
        status: record.status ?? null,
        people: record.people ?? [],
        emails: values.emails,
        phones: values.phones,
        linkedins: values.linkedins,
        via: record.via ?? null,
        message: record.message ?? null,
        startedAt: record.startedAt ? new Date(record.startedAt) : null,
      },
    })
    .catch(() => undefined);
}

/** A contact service's key lost `credits` after `userId`'s search. */
export async function recordCredits(userId: string, service: string, credits: number): Promise<void> {
  if (!(credits > 0)) return;
  await prisma.upworkActivity.create({ data: { userId, kind: 'credits', service, credits } }).catch(() => undefined);
}

/** The service part of a search's "by" ("gemini:tab:…" → "gemini"). */
export const serviceOfBy = (by: string | null | undefined) => (by ?? '').split(':')[0] || 'unknown';
/** How it ran ("gemini:tab:…" → "tab"); a contact service: null. */
export const viaOfBy = (by: string | null | undefined) => (by ?? '').split(':')[1] || null;

// ------------------------------------------------------------------ restricted users

export async function isRestricted(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  const row = await prisma.user.findUnique({ where: { id: userId }, select: { upworkRestricted: true } });
  return row?.upworkRestricted === true;
}

/** What a user's own searches brought on one job. */
export interface Own {
  people: Set<string>;
  emails: Set<string>;
  phones: Set<string>;
  linkedins: Set<string>;
  /** Find people ran (their status shows). */
  peopleSearched: boolean;
  /** Find contact info ran for these people ("" is the job's own contact): their status shows. */
  contactSearched: Set<string>;
}

export const emptyOwn = (): Own => ({
  people: new Set(),
  emails: new Set(),
  phones: new Set(),
  linkedins: new Set(),
  peopleSearched: false,
  contactSearched: new Set(),
});

/** What `userId`'s searches brought on each of these shared jobs. */
export async function ownFinds(userId: string, jobIds: string[]): Promise<Map<string, Own>> {
  const out = new Map<string, Own>();
  if (jobIds.length === 0) return out;
  const rows = await prisma.upworkActivity.findMany({
    where: { userId, jobId: { in: [...new Set(jobIds)] }, kind: { in: ['people', 'contact', 'typed'] } },
    select: { jobId: true, kind: true, personId: true, people: true, emails: true, phones: true, linkedins: true },
  });
  for (const row of rows) {
    if (!row.jobId) continue;
    const own = out.get(row.jobId) ?? emptyOwn();
    out.set(row.jobId, own);
    for (const id of row.people) own.people.add(id);
    for (const value of row.emails) own.emails.add(emailKey(value));
    for (const value of row.phones) own.phones.add(phoneKey(value));
    for (const value of row.linkedins) own.linkedins.add(linkedinKey(value));
    if (row.kind === 'people') own.peopleSearched = true;
    if (row.kind === 'contact' || row.kind === 'typed') own.contactSearched.add(row.personId ?? '');
  }
  return out;
}

const reachable = (c: UpworkContact | null) => Boolean(c && (c.email || c.phone || c.linkedin || c.companyEmail || c.companyPhone || c.companyLinkedin));

/** A contact with only what `own` holds (the company and its website stay: they come with the job). */
export function seenContact(c: UpworkContact | null, own: Own): UpworkContact | null {
  if (!c) return null;
  const email = (value: string | null) => (value && own.emails.has(emailKey(value)) ? value : null);
  const phone = (value: string | null) => (value && own.phones.has(phoneKey(value)) ? value : null);
  const linkedin = (value: string | null) => (value && own.linkedins.has(linkedinKey(value)) ? value : null);
  const out: UpworkContact = {
    ...c,
    email: email(c.email),
    phone: phone(c.phone),
    linkedin: linkedin(c.linkedin),
    companyEmail: email(c.companyEmail),
    companyPhone: phone(c.companyPhone),
    companyLinkedin: linkedin(c.companyLinkedin),
    emails: (c.emails ?? []).filter((value) => own.emails.has(emailKey(value))),
    phones: (c.phones ?? []).filter((value) => own.phones.has(phoneKey(value))),
    sources: [...(c.sources ?? [])],
  };
  // The main ones from the lists, when the shown one was someone else's.
  out.email ??= out.emails.find((value) => value.toLowerCase() !== out.companyEmail?.toLowerCase()) ?? null;
  out.phone ??= out.phones.find((value) => phoneKey(value) !== phoneKey(out.companyPhone ?? '')) ?? null;
  if (!reachable(out)) {
    out.sources = [];
    out.warning = null;
    out.emailBy = null;
  } else if (out.email !== c.email) {
    out.emailBy = null;
  }
  return out;
}

/** People that come with the job, not from someone's search. */
const withTheJob = (person: UpworkPerson) => person.foundBy === 'Job page' || person.foundBy === 'Website';

/** The job's people as a restricted user sees them. */
export function seenPeople(people: UpworkPerson[], own: Own): UpworkPerson[] {
  return people
    .filter((person) => withTheJob(person) || own.people.has(person.id))
    .map((person) => {
      const info = seenContact(person.contact.info, own);
      const searched = own.contactSearched.has(person.id) || person.contact.status === 'finding';
      return {
        ...person,
        linkedin: person.linkedin && own.linkedins.has(linkedinKey(person.linkedin)) ? person.linkedin : null,
        contact: searched || reachable(info) ? { ...person.contact, info } : { ...NO_CONTACT },
      };
    });
}

interface ViewJob {
  id: string;
  people: unknown;
  contact: unknown;
  contactStatus: string | null;
  contactMessage: string | null;
  contactAt: Date | null;
  contactBy: string | null;
  linkedinStatus: string | null;
  linkedinMessage: string | null;
  linkedinAt: Date | null;
  linkedinBy: string | null;
}

/** A shared job as a restricted user sees it (`own`: their finds on it). */
export function restrictJob<T extends ViewJob>(job: T, found: Own | undefined, read: { people: (json: unknown) => UpworkPerson[]; contact: (json: never) => UpworkContact | null }): T {
  const own = found ?? emptyOwn();
  const contact = seenContact(read.contact(job.contact as never), own);
  const contactShown = own.contactSearched.has('') || job.contactStatus === 'finding' || reachable(contact);
  const peopleShown = own.peopleSearched || job.linkedinStatus === 'finding';
  return {
    ...job,
    people: seenPeople(read.people(job.people), own) as unknown,
    contact: contact as unknown,
    ...(contactShown ? {} : { contactStatus: null, contactMessage: null, contactAt: null, contactBy: null }),
    ...(peopleShown ? {} : { linkedinStatus: null, linkedinMessage: null, linkedinAt: null, linkedinBy: null }),
  };
}

/** What a restricted user's search found, added to the shared contact: empty fields filled, the lists grown. */
export function mergeContact(shared: UpworkContact | null, mine: UpworkContact): UpworkContact {
  if (!shared) return mine;
  const out: UpworkContact = {
    ...EMPTY_CONTACT,
    ...shared,
    emails: [...(shared.emails ?? [])],
    phones: [...(shared.phones ?? [])],
    sources: [...new Set([...(shared.sources ?? []), ...(mine.sources ?? [])])],
  };
  const fields = ['name', 'title', 'email', 'phone', 'linkedin', 'company', 'website', 'companyEmail', 'companyPhone', 'companyLinkedin'] as const;
  for (const field of fields) out[field] ??= mine[field];
  out.emailBy ??= mine.emailBy ?? null;
  return withAll(out, { emails: [mine.email, ...(mine.emails ?? [])], phones: [mine.phone, ...(mine.phones ?? [])] });
}

// ------------------------------------------------------------------ the admin's Activity page

export interface ServiceUse {
  /** Searches that asked it. */
  searches: number;
  /** Credits its keys lost after them (contact services only; null: none counted). */
  credits: number | null;
}

export interface UserActivity {
  id: string;
  name: string;
  email: string;
  upwork: 'admin' | 'user' | 'none';
  restricted: boolean;
  /** Find people: run, and how many brought someone. */
  peopleSearches: number;
  peopleFound: number;
  /** Find contact info (a job's contact, its people, person cards): run, and how many brought something new. */
  contactSearches: number;
  contactFound: number;
  /** What the searches brought. */
  linkedins: number;
  emails: number;
  phones: number;
  services: Record<string, ServiceUse>;
  lastAt: string | null;
}

/**
 * Every Upwork user's searches and credits since `days` days ago (null: all), most active first, and since when
 * anything is counted (2026-12-21: nothing before it was noted per user).
 */
export async function activityReport(days: number | null): Promise<{ since: string | null; from: string | null; users: UserActivity[]; services: string[] }> {
  const from = days ? new Date(Date.now() - days * 86_400_000) : null;
  const [users, rows, first] = await Promise.all([
    prisma.user.findMany({
      where: { OR: [{ upworkRole: { not: 'NONE' } }, { superAdmin: true }, { upworkActivity: { some: {} } }] },
      select: { id: true, email: true, upworkRole: true, superAdmin: true, upworkRestricted: true, profile: { select: { firstName: true, lastName: true } } },
    }),
    prisma.upworkActivity.findMany({
      where: from ? { createdAt: { gte: from } } : {},
      select: { userId: true, kind: true, service: true, services: true, status: true, people: true, emails: true, phones: true, linkedins: true, credits: true, createdAt: true },
    }),
    prisma.upworkActivity.findFirst({ orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
  ]);
  const byUser = new Map<string, UserActivity>();
  for (const user of users) {
    byUser.set(user.id, {
      id: user.id,
      name: [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.email,
      email: user.email,
      upwork: user.superAdmin || user.upworkRole === 'ADMIN' ? 'admin' : user.upworkRole === 'USER' ? 'user' : 'none',
      restricted: user.upworkRestricted,
      peopleSearches: 0,
      peopleFound: 0,
      contactSearches: 0,
      contactFound: 0,
      linkedins: 0,
      emails: 0,
      phones: 0,
      services: {},
      lastAt: null,
    });
  }
  const seen = new Set<string>();
  for (const row of rows) {
    const user = byUser.get(row.userId);
    if (!user) continue;
    const at = row.createdAt.toISOString();
    if (!user.lastAt || at > user.lastAt) user.lastAt = at;
    const use = (service: string) => {
      seen.add(service);
      return (user.services[service] ??= { searches: 0, credits: null });
    };
    if (row.kind === 'credits') {
      const one = use(row.service);
      one.credits = (one.credits ?? 0) + (row.credits ?? 0);
      continue;
    }
    if (row.kind === 'typed') continue;
    const brought = row.people.length + row.emails.length + row.phones.length + row.linkedins.length > 0;
    if (row.kind === 'people') {
      user.peopleSearches += 1;
      if (row.people.length > 0) user.peopleFound += 1;
    } else {
      user.contactSearches += 1;
      if (brought) user.contactFound += 1;
    }
    user.linkedins += row.linkedins.length;
    user.emails += row.emails.length;
    user.phones += row.phones.length;
    for (const service of row.services.length ? row.services : [row.service]) if (service && service !== 'website' && service !== 'unknown') use(service).searches += 1;
  }
  for (const user of byUser.values()) for (const one of Object.values(user.services)) if (one.credits !== null) one.credits = Math.round(one.credits * 100) / 100;
  const order = [...CREDIT_SERVICES, 'chatgpt', 'gemini', 'claude', 'deepseek', 'grok'];
  const services = [...seen].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
  const list = [...byUser.values()]
    .filter((user) => user.upwork !== 'none' || user.lastAt)
    .sort((a, b) => b.peopleSearches + b.contactSearches - (a.peopleSearches + a.contactSearches) || a.name.localeCompare(b.name));
  return { since: first?.createdAt.toISOString() ?? null, from: from?.toISOString() ?? null, users: list, services };
}

