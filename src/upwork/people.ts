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
import { isFamous, isFamousHost, withoutFamous, EMPTY_CONTACT, companyInTitle, domainOf, isGenericEmail, otherCompanyEmail, plainSentence, rootDomain, squash, withAll, type EmailContext, type UpworkContact } from './contact-text.js';
import { notAName } from './not-a-name.js';
import { halfOrTypo, nameInAddress, nameParts, nearFirstName, sameFirstName } from './person-name.js';
import { PERSON_ROLES, type FoundProfile, type PersonRole } from './questions.js';
import { english } from './translate.js';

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
  /** Other names of theirs, from cards merged into this one ("Said", 2026-12-23): found under one again, still this card. */
  aka?: string[];
  title: string | null;
  /** The job's poster, or the company's CEO, founder, co-founder or owner (null: not said). */
  role: PersonRole | null;
  company: string | null;
  /** Their company's website, as an AI found it (2026-12-16): the contact services ask there first. */
  website?: string | null;
  /** Whether they still work at the client's company, as an AI said: "no" → the job's company is not asked for them. */
  atClient?: 'yes' | 'no' | null;
  location: string | null;
  linkedin: string | null;
  match: 'strong' | 'possible';
  reason: string;
  /**
   * A weak match (2026-12-07): a contact service doubts this is the person, e.g. "Prospeo says this
   * LinkedIn is Nash Ogden at TargetBay, not Factual Minds." The card says "weak match" and a
   * proposal gets only the company, as for a possible match. It follows the person's
   * `contact.info.warning`: a search that no longer doubts it, or a contact typed by hand, clears it.
   */
  weak: string | null;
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

const FAMOUS_ROLES = new Set<string>(['ceo', 'founder', 'cofounder', 'owner']);

/** The people as saved; anything malformed is left out rather than trusted. */
export function peopleOf(json: unknown): UpworkPerson[] {
  if (!Array.isArray(json)) return [];
  // Each person once: cards of the same person saved before 2026-12-03 are shown as one.
  return oneLinkedinEach(onceEach(json.flatMap((raw): UpworkPerson[] => {
    const row = obj(raw);
    const id = str(row['id']);
    const name = str(row['name']);
    if (!id || !name) return [];
    const contact = obj(row['contact']);
    // 12-23: "Training", read out of a review: no person, unless someone picked the card or a search found something on it.
    if (notAName(name) && row['right'] !== true && !row['linkedin'] && !contact['info'] && /^(?:Job page|Website)$/.test(str(row['foundBy']) ?? '')) return [];
    const saved = contact['info'] && typeof contact['info'] === 'object' ? obj(contact['info']) : null;
    const info = saved ? withoutFamous(withAll({ ...EMPTY_CONTACT, ...saved, emails: [], phones: [] } as UpworkContact, { emails: saved['emails'], phones: saved['phones'] })) : null;
    // An AI may write the company into the title only ("Founder, Kohabit"): taken from there.
    const company = str(row['company']) ?? companyInTitle(str(row['title']));
    // 12-22: Unity's own CEO is never the client of a Unity job. Someone else's employer may be a famous one, when
    // their LinkedIn says so; without one, "Unity" is only what the job works with.
    const atFamous = isFamous(company) || isFamousHost(str(row['website']));
    const own = row['right'] === true || row['role'] === 'poster';
    if (atFamous && !own && FAMOUS_ROLES.has(str(row['role']) ?? '')) return [];
    const famous = atFamous && !str(row['linkedin']);
    const aka = Array.isArray(row['aka']) ? row['aka'].map(str).filter((one): one is string => one !== null).slice(0, 10) : [];
    return [
      {
        id,
        name,
        ...(aka.length ? { aka } : {}),
        title: str(row['title']),
        role: (PERSON_ROLES as readonly string[]).includes(str(row['role']) ?? '') ? (str(row['role']) as PersonRole) : null,
        company: famous ? null : company,
        website: famous ? null : str(row['website']),
        atClient: row['atClient'] === 'yes' || row['atClient'] === 'no' ? row['atClient'] : null,
        location: str(row['location']),
        linkedin: str(row['linkedin']),
        match: row['match'] === 'strong' && (!famous || own) ? 'strong' : 'possible',
        // Saved before 2026-12-08, a citation link cut in half ("([linkedin.com](https"): shown as plain words.
        reason: plainSentence(str(row['reason']) ?? '', 600),
        weak: str(row['weak']),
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
  })));
}

export const peopleJson = (people: UpworkPerson[]) => people as unknown as Prisma.InputJsonValue;

/** The words of a person a card shows, translated when not in English letters (`translate.ts`). */
const SHOWN = ['name', 'title', 'company', 'location', 'reason'] as const;

/** The texts `personView` shows, to translate first (`learnEnglish`). */
export const shownTexts = (person: UpworkPerson) => [
  ...SHOWN.map((field) => person[field]),
  person.contact.info?.name,
  person.contact.info?.title,
  person.contact.info?.company,
];

/**
 * A person as the API sends it: in English (the user reads English only), and
 * `original` with the words as the AI wrote them when any was translated.
 */
export function personView(person: UpworkPerson) {
  const { by: _by, ...contact } = person.contact;
  const shown = { ...person };
  const original: Partial<Record<(typeof SHOWN)[number], string>> = {};
  for (const field of SHOWN) {
    const value = person[field];
    const text = english(value);
    if (value && text !== value) {
      original[field] = value;
      shown[field] = text as never;
    }
  }
  return {
    ...shown,
    original: Object.keys(original).length ? original : null,
    contact: { ...searchView(person.contact), info: contactInEnglish(contact.info) },
  };
}

/** A contact's person and company in English. */
export function contactInEnglish(info: UpworkContact | null): UpworkContact | null {
  return info ? { ...info, name: english(info.name), title: english(info.title), company: english(info.company) } : null;
}

const nameWords = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\s.'-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** "Rogers" / "Roger's" → "roger" (2026-12-15: the poster "Roger" and "Rogers" on one job, one client); else the word. */
const withoutS = (word: string) => (word.length >= 4 && /\p{L}'?s$/u.test(word) ? word.replace(/'?s$/, '') : word);

/** The same first name, or one with an "s" on the end ("Roger", "Rogers", "Roger's"). */
const sameFirst = (a: string, b: string) => a === b || withoutS(a) === b || a === withoutS(b);

/** "Justin T." → the initial "t"; a full word → null. */
const initialOf = (word: string | undefined) => (word && /^\p{L}\.?$/u.test(word) ? word[0]! : null);

/**
 * The same person: the same name, or a first name alone (the job page's
 * "Jorge", "Justin T.") and a full name starting with it ("Jorge Conde-Berrocal",
 * "Justin Reed"): the job page knows only the first name of the people an AI
 * then finds in full.
 */
export function samePerson(a: string, b: string): boolean {
  const x = nameWords(a);
  const y = nameWords(b);
  if (x.length === 0 || y.length === 0) return false;
  if (x.join(' ') === y.join(' ')) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  // A first name alone is the nickname of the full one too: "Mike" and 'Xinguo "Mike" Wang' (real job, 2026-12-16).
  const nick = squash(nameParts(x.length <= y.length ? b : a).nick);
  if (short.length === 1 && nick && sameFirst(squash(short[0]), nick)) return true;
  if (!sameFirst(short[0]!, long[0]!)) return false;
  if (short.length === 1) return true;
  // "Justin T." and "Justin Reed": the initial is the last name's.
  const initial = initialOf(short[1]);
  return short.length === 2 && initial !== null && long.length >= 2 && long[long.length - 1]![0] === initial;
}

/** Merged before (by romva or the user): the other card's name is one of this person's. */
export const knownAs = (a: Pick<UpworkPerson, 'aka'>, name: string) => (a.aka ?? []).some((one) => squash(one) === squash(name));

export const sameProfile = (a: UpworkPerson, b: Pick<FoundProfile, 'name' | 'linkedin'> & Pick<UpworkPerson, 'aka'>) =>
  knownAs(a, b.name) || knownAs(b, a.name) ||
  Boolean(a.linkedin && b.linkedin && a.linkedin.toLowerCase() === b.linkedin.toLowerCase()) || samePerson(a.name, b.name);

/** The fuller of two names of the same person ("Jorge" → "Jorge Conde-Berrocal"); "Roger" over "Rogers". */
export const fuller = (a: string, b: string) => {
  const x = nameWords(a);
  const y = nameWords(b);
  if (y.length !== x.length) return y.length > x.length ? b : a;
  // "Saidakhmad Arislanov" over "Said Arislanov" (2026-12-23); one letter more is a typo.
  if (x.length > 1 && x[0]!.length >= 4 && y[0]!.length > x[0]!.length + 1 && y[0]!.startsWith(x[0]!) && x.at(-1) === y.at(-1)) return b;
  return x.length === 1 && withoutS(x[0]!) === y[0] ? b : a;
};

const ROLE_TITLE: Partial<Record<PersonRole, string>> = { ceo: 'CEO', founder: 'Founder', cofounder: 'Co-founder', owner: 'Owner' };
/** The person's title, else their role as one ("CEO"); never "poster". */
const titleOf = (person: Pick<UpworkPerson, 'title' | 'role'>) => person.title ?? (person.role ? (ROLE_TITLE[person.role] ?? null) : null);

/** Two cards of the same person made one (`into` keeps its id): nothing either knew is lost. */
function mergeInto(into: UpworkPerson, other: UpworkPerson): void {
  const names = [into.name, other.name, ...(into.aka ?? []), ...(other.aka ?? [])];
  into.name = fuller(into.name, other.name);
  const aka = [...new Set(names)].filter((name) => !samePerson(name, into.name)).slice(0, 10);
  if (aka.length) into.aka = aka;
  else delete into.aka;
  // The job's poster stays the poster; a title ("CEO") says what else they are.
  if (into.role !== 'poster' && other.role === 'poster') {
    into.title = titleOf(into);
    into.role = 'poster';
  } else {
    into.role ??= other.role;
  }
  into.title ??= titleOf(other);
  into.company ??= other.company;
  into.website ??= other.website ?? null;
  into.atClient ??= other.atClient ?? null;
  into.location ??= other.location;
  into.linkedin ??= other.linkedin;
  into.source ??= other.source;
  if (other.match === 'strong') into.match = 'strong';
  if (other.right) into.right = true;
  if (!into.reason) into.reason = other.reason;
  const mine = into.contact.info;
  const theirs = other.contact.info;
  if (!mine && theirs) into.contact = other.contact;
  else if (mine && theirs) {
    const info: UpworkContact = { ...mine, sources: [...new Set([...mine.sources, ...theirs.sources])] };
    info.email ??= theirs.email;
    info.phone ??= theirs.phone;
    info.linkedin ??= theirs.linkedin;
    info.title ??= theirs.title;
    into.contact = { ...into.contact, info: withAll(info, { emails: theirs.emails, phones: theirs.phones }) };
    if (into.contact.status !== 'finding' && (info.email || info.phone || info.linkedin)) into.contact.status = 'found';
  }
}

/** "https://www.linkedin.com/in/hutch-ashoo-8a17918b/" → "hutch-ashoo-8a17918b" (null: not a person's LinkedIn). */
export const linkedinSlug = (url: string) => {
  const slug = /linkedin\.com\/in\/([^/?#]+)/i.exec(url)?.[1];
  if (!slug) return null;
  try {
    return decodeURIComponent(slug).toLowerCase();
  } catch {
    return slug.toLowerCase();
  }
};

/** The person's first or last name is in their LinkedIn's address ("hutch-ashoo-…" is Hutch's). */
const nameInLinkedin = (person: UpworkPerson, slug: string) => {
  const address = squash(slug);
  const names = [person.name, person.contact.info?.name].flatMap((name) => (name ?? '').split(/[\s.,-]+/)).map(squash);
  return names.some((word) => word.length >= 3 && address.includes(word));
};

/**
 * One LinkedIn is one person's (real job, 2026-12-09: ChatGPT gave Angela's card Hutch's LinkedIn,
 * "hutch-ashoo-8a17918b"). Shared by cards: kept only on the card(s) whose name is in its address, taken
 * off the others with a warning; no card's name in it: kept, and each card says it is on another card too.
 */
export function oneLinkedinEach(people: UpworkPerson[]): UpworkPerson[] {
  const linkedinOf = (person: UpworkPerson) => person.linkedin ?? person.contact.info?.linkedin ?? null;
  // "The same LinkedIn … on X's card too" is worked out again below: one saved before (X's card since merged) goes.
  for (const person of people) {
    if (person.contact.info?.warning?.startsWith('The same LinkedIn (')) person.contact.info.warning = null;
  }
  const groups = new Map<string, UpworkPerson[]>();
  for (const person of people) {
    const url = linkedinOf(person);
    const slug = url ? linkedinSlug(url) : null;
    if (slug) groups.set(slug, [...(groups.get(slug) ?? []), person]);
  }
  const warn = (person: UpworkPerson, text: string) => {
    const info = person.contact.info ?? { ...EMPTY_CONTACT, name: person.name, sources: [] };
    info.warning ??= text;
    person.contact = { ...person.contact, info };
  };
  for (const [slug, cards] of groups) {
    if (cards.length < 2) continue;
    const shown = `linkedin.com/in/${slug}`;
    const owners = cards.filter((person) => nameInLinkedin(person, slug));
    if (!owners.length) {
      for (const person of cards) {
        const others = cards.filter((p) => p !== person).map((p) => p.name).join(', ');
        warn(person, `The same LinkedIn (${shown}) is on ${others}’s card too: it can be only one person’s.`);
      }
      continue;
    }
    for (const person of cards) {
      if (owners.includes(person)) continue;
      const theirs = (url: string | null | undefined) => Boolean(url && linkedinSlug(url) === slug);
      if (theirs(person.linkedin)) person.linkedin = null;
      if (person.contact.info && theirs(person.contact.info.linkedin)) person.contact.info.linkedin = null;
      warn(person, `The LinkedIn found for ${person.name} (${shown}) is ${owners.map((p) => p.name).join(' or ')}’s, not ${person.name}’s: taken off this card.`);
    }
  }
  return people;
}

/** One name's words all in the other's: "Cameron" and "Darnell Cameron". */
const wordsWithin = (a: string, b: string) => {
  const x = nameWords(a);
  const y = nameWords(b);
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length > 0 && short.every((word) => long.includes(word));
};

/**
 * A first name spelled one letter apart, a short form or a nickname, with the same last name or one card's first
 * name alone (real job, 2026-12-17: the poster "Luka" and ChatGPT's "Luke Palder", "I think same person").
 */
const nearNames = (a: string, b: string) => {
  if (!sameFirstName(a, b) && !nearFirstName(a, b)) return false;
  const [x, y] = [nameParts(a), nameParts(b)];
  return !x.last || !y.last || squash(x.last) === squash(y.last);
};

/** The LinkedIn `oneLinkedinEach` took off this card, as its warning says ("…found for Luka (linkedin.com/in/lukepalder) is…"). */
const takenOffSlug = (person: UpworkPerson) =>
  /^The LinkedIn found for .+? \(linkedin\.com\/in\/([^)\s]+)\) is /.exec(person.contact.info?.warning ?? '')?.[1] ?? null;

/** The card's LinkedIn address, on the card, found by a contact search, or taken off it before. */
const slugOf = (person: UpworkPerson) => {
  const url = person.linkedin ?? person.contact.info?.linkedin ?? null;
  return url ? linkedinSlug(url) : takenOffSlug(person);
};

/** The first and last name a LinkedIn address spells: "said-arislanov-65758bba" → ["said", "arislanov"]; null: it spells none. */
const namesInSlug = (slug: string | null): [string, string] | null => {
  const words = (slug ?? '').split('-').filter((word) => /^\p{L}{3,}$/u.test(word)).map(squash);
  return words.length === 2 ? [words[0]!, words[1]!] : null;
};

/** "Said" for "Saidakhmad": a first name cut short, 4 letters or more. */
const cutShort = (short: string, long: string) => short.length >= 4 && long.startsWith(short);

/**
 * One of the client's people under half a name, and the card whose LinkedIn address spells both halves (real job,
 * 2026-12-23: Upwork's "Said" and "Arislanov", and Gemini's "Saidakhmad Arislanov" on said-arislanov-65758bba, three
 * cards of one man). Both are the job's posters, and the other card's own name must fit the address too.
 */
const halfNameCard = (a: UpworkPerson, b: UpworkPerson) => {
  if (a.role !== 'poster' || b.role !== 'poster') return false;
  const fits = (half: UpworkPerson, card: UpworkPerson) => {
    const spelled = namesInSlug(slugOf(card));
    const one = nameWords(half.name).map(squash);
    // The half card has no LinkedIn of its own, or the same one.
    if (!spelled || one.length !== 1 || !spelled.includes(one[0]!) || (slugOf(half) && slugOf(half) !== slugOf(card))) return false;
    const own = nameWords(card.name).map(squash);
    return own.every((word) => spelled.includes(word) || cutShort(spelled[0], word));
  };
  return fits(a, b) || fits(b, a);
};

/**
 * A name from the job page with nothing found on it, which is another card's last name or that name mistyped (real job,
 * 2026-12-29: the reviews' "Michael" and "Cresi", and Michael Cresci). Not when it fits someone else on the job.
 */
const typoCard = (a: UpworkPerson, b: UpworkPerson, all: UpworkPerson[]) => {
  const fits = (half: UpworkPerson, card: UpworkPerson) => {
    const info = half.contact.info;
    if (half.role !== 'poster' || half.right || half.linkedin || info?.email || info?.phone || info?.linkedin) return false;
    // Mistyped only between two posters: a poster "Martin" is not the CEO Luis Marin.
    const lastName = squash(half.name) === squash(nameParts(card.name).last);
    if (!(card.role === 'poster' || (card.match === 'strong' && lastName)) || !halfOrTypo(half.name, card.name)) return false;
    return !all.some((p) => p !== half && p !== card && !samePerson(p.name, card.name) && (samePerson(p.name, half.name) || halfOrTypo(half.name, p.name)));
  };
  return fits(a, b) || fits(b, a);
};

/**
 * The same LinkedIn on two cards, saved on the card or found by a contact search (or taken off it before), whose
 * names fit it and each other (real job, 2026-12-09: the poster "Cameron" and ChatGPT's "Darnell Cameron", both with
 * linkedin.com/in/darnellcameron, shown as two cards): one person.
 */
const sameLinkedinCard = (a: UpworkPerson, b: UpworkPerson) => {
  const slug = slugOf(a);
  if (!slug || slug !== slugOf(b) || !(wordsWithin(a.name, b.name) || nearNames(a.name, b.name))) return false;
  // Every name word in the address ("darnellcameron"): never "Jane Cameron" on Darnell's LinkedIn.
  const address = squash(slug);
  const words = nameWords(fuller(a.name, b.name)).map(squash).filter((word) => word.length >= 2);
  if (words.length > 0 && words.every((word) => address.includes(word))) return true;
  // 2026-12-16 (real job: "Mike" and 'Xinguo "Mike" Wang' on mike-wang-17320221, "Hyder" and "E M Moinuddin Hyder" on
  // emmhyder, asked twice): the last name in the address, with the first name, the nickname or the initials.
  if (nameInAddress(fuller(a.name, b.name), slug)) return true;
  // 2026-12-23: "Saidakhmad Arislanov" on said-arislanov-…: the first name cut short, and the last name.
  const spelled = namesInSlug(slug);
  if (spelled && words.length >= 2 && cutShort(spelled[0], words[0]!) && words.at(-1) === spelled[1]) return true;
  // 2026-12-14 (real job: the poster "Berlin" and ChatGPT's "Daniel Berlin", both on linkedin.com/in/dirtygutdan):
  // an address without the name, the first name in an email on the cards (daniel@dirtygut.com).
  const first = words[0];
  const emails = [a, b].flatMap((person) => [person.contact.info?.email, ...(person.contact.info?.emails ?? [])]);
  return Boolean(first && first.length >= 3 && emails.some((email) => email && squash(email.split('@')[0]!).includes(first)));
};

/** Each person once: a first-name card and the full-name card of the same person are one. */
export function onceEach(people: UpworkPerson[]): UpworkPerson[] {
  const out: UpworkPerson[] = [];
  for (const person of people) {
    const byName = out.find((p) => sameProfile(p, person));
    const half = byName ? undefined : out.find((p) => halfNameCard(p, person));
    const typo = byName || half ? undefined : out.find((p) => typoCard(p, person, people));
    const known = byName ?? half ?? typo ?? out.find((p) => sameLinkedinCard(p, person));
    if (!known) {
      out.push(person);
      continue;
    }
    const name = known.name;
    // A full name that was only possible stays so, whichever card came first.
    const unsure = typo && known.match === 'possible' ? known.reason : null;
    // "Said" and "Arislanov": two halves of one name, put together in the LinkedIn's order.
    const spelled = half && nameWords(name).length === 1 && nameWords(person.name).length === 1 ? namesInSlug(slugOf(known) ?? slugOf(person)) : null;
    const halves = spelled ? spelled.map((word) => [name, person.name].find((one) => squash(one) === word)) : [];
    mergeInto(known, person);
    if (halves.length === 2 && halves.every(Boolean)) {
      known.name = halves.join(' ');
      known.aka = [...new Set([name, person.name, ...(known.aka ?? [])])].filter((one) => !samePerson(one, known.name));
    }
    // "…taken off this card" goes once the card is one with the LinkedIn's owner.
    const info = known.contact.info;
    const slug = takenOffSlug(known);
    if (info && slug && [known.linkedin, info.linkedin].some((url) => url && linkedinSlug(url) === slug)) info.warning = null;
    if (unsure !== null) {
      known.match = 'possible';
      known.reason = unsure;
    }
    // A fuller name from a possible card ("Darnell Cameron" for the poster "Cameron") is itself only possible.
    if (!byName && known.name !== name && person.match === 'possible') {
      known.match = 'possible';
      known.reason = person.reason;
    }
  }
  return out;
}

/**
 * Two cards the user says are one person (the Merge button, 2026-12-23): `keepId`'s card stays, with the fuller name
 * and everything the other knew. Null: a card is not there. The other name is remembered (`aka`), so it never splits again.
 */
export function mergeCards(people: UpworkPerson[], keepId: string, otherId: string): UpworkPerson[] | null {
  const keep = people.find((person) => person.id === keepId);
  const other = people.find((person) => person.id === otherId);
  if (!keep || !other || keep === other) return null;
  mergeInto(keep, other);
  const info = keep.contact.info;
  // "…is X's, not Y's: taken off this card", "The same LinkedIn is on X's card too": X and Y are one now.
  if (info?.warning && /^(?:The LinkedIn found for |The same LinkedIn \()/.test(info.warning)) info.warning = null;
  return people.filter((person) => person !== other);
}

/**
 * An email or phone found with the person: their contact, marked "not checked" by who found it. An email at another
 * company's domain than theirs (2026-12-16: an AI gave Joseph Tingley's at spencer-ogden.com for THE AUREUM COLLECTION)
 * is one of the more, never shown as theirs; `at` is the job's company and website.
 */
function withDetails(contact: PersonContact, profile: FoundProfile, foundBy: string, at: EmailContext = {}): PersonContact {
  if (!profile.email && !profile.phone && !profile.linkedin) return contact;
  const info: UpworkContact = withAll(
    contact.info
      ? { ...contact.info, sources: [...contact.info.sources] }
      : { ...EMPTY_CONTACT, name: profile.name, title: profile.title, sources: [] },
  );
  const before = JSON.stringify(info);
  // A shared inbox ("info@", "sales@") is the company's, never the person's own email: one of the more.
  const shared = profile.email && isGenericEmail(profile.email) ? profile.email : null;
  const away =
    profile.email && !shared &&
    otherCompanyEmail(profile.email, {
      companies: [profile.company, ...(at.companies ?? [])],
      domains: [profile.website, ...(at.domains ?? [])],
      name: profile.name,
      source: profile.source,
    })
      ? profile.email
      : null;
  const hadEmail = Boolean(info.email);
  info.email ??= shared || away ? null : profile.email;
  if (!hadEmail && info.email) info.emailBy = `${foundBy} (not checked)`;
  if (away) {
    const host = rootDomain(domainOf(away.split('@')[1] ?? '') ?? '');
    if (host && !(info.elsewhere ?? []).includes(host)) info.elsewhere = [...(info.elsewhere ?? []), host].slice(-10);
  }
  info.phone ??= profile.phone;
  info.linkedin ??= profile.linkedin;
  withAll(info, { emails: [...(shared ? [shared] : []), ...(away ? [away] : []), ...(profile.moreEmails ?? [])], phones: profile.morePhones });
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

/** Why a person found from a name and a place alone is only "possible". */
export const GUESS_REASON = 'the job shows only a name and a place';

const DEVELOPER = /\b(developers?|dev|engineers?|engineering|programmers?|coders?|freelancers?|freelance|designers?|full[- ]?stack|front[- ]?end|back[- ]?end|software|web\s*dev\w*|devops|qa)\b/i;
const BUSINESS = /\b(owner|co-?owner|founder|co-?founder|ceo|cto|coo|cfo|cmo|chief|president|partner|director|head|vp|vice president|manager|principal|proprietor|entrepreneur|executive|chair\w*)\b/i;

/**
 * A client hires on Upwork: a business person, not a developer (the user's rule). A title that says developer,
 * engineer, freelancer… with no business role in it ("Full Stack Developer"; not "Founder & Lead Developer").
 */
export const developerOnly = (title: string | null | undefined) => Boolean(title && DEVELOPER.test(title) && !BUSINESS.test(title));

/**
 * The people already there stay (with what was found for them); new ones are added, strongest first, 10 at most.
 * `guess`: the job shows only the client's name and place (no company, no website), so whoever an AI found from
 * them may be someone else with that name: each is "possible", also a card it gave a profile or a fuller name to.
 * A developer who only shares the client's name is left out then: the client is a business person.
 */
export function addPeople(existing: UpworkPerson[], given: FoundProfile[], foundBy: string, { guess = false, at = {} as EmailContext } = {}): UpworkPerson[] {
  const people = [...existing];
  const found = guess
    ? given
        .filter((profile) => !developerOnly(profile.title))
        .map((profile) => ({ ...profile, match: 'possible' as const, reason: profile.reason.includes(GUESS_REASON) ? profile.reason : `${profile.reason} · ${GUESS_REASON}` }))
    : given;
  for (const profile of found) {
    const known = people.find((person) => sameProfile(person, profile));
    if (known) {
      // The same person again ("Jorge" from the job page, "Jorge Conde-Berrocal, CEO" from an AI): one card.
      const before = { name: known.name, linkedin: known.linkedin };
      known.contact = withDetails(known.contact, profile, foundBy, at);
      mergeInto(known, { ...known, ...profile, id: known.id, foundBy, right: false, addedAt: known.addedAt, contact: known.contact });
      // "Jorge" from the job page is sure; "Jorge Conde-Berrocal" and his profile, found from a name and a city, are not.
      if (guess && (known.name !== before.name || known.linkedin !== before.linkedin)) {
        known.match = 'possible';
        known.reason = profile.reason;
      }
      continue;
    }
    people.push({
      id: randomBytes(6).toString('base64url'),
      name: profile.name,
      title: profile.title,
      role: profile.role,
      company: profile.company,
      website: profile.website ?? null,
      atClient: profile.atClient ?? null,
      location: profile.location,
      linkedin: profile.linkedin,
      match: profile.match,
      reason: profile.reason,
      weak: null,
      source: profile.source,
      foundBy,
      right: false,
      addedAt: new Date().toISOString(),
      contact: withDetails({ ...NO_CONTACT }, profile, foundBy, at),
    });
  }
  return people.sort((a, b) => personRank(a) - personRank(b)).slice(0, 10);
}

/** The person picked first; then the poster, strong matches, the rest. */
export const personRank = (person: UpworkPerson) => (person.right ? 0 : person.role === 'poster' ? 1 : person.match === 'strong' ? 2 : 3);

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
export async function withJobLock<T>(jobId: string, work: (tx: Tx, job: JobRow) => Promise<T>): Promise<T> {
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM upwork_jobs WHERE id = ${jobId}::uuid FOR UPDATE`;
    const job = await tx.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
    return work(tx, job);
  });
  await jobWritten(jobId);
  return result;
}

/**
 * After a job's people or contact changed: its client keeps them (`clients.ts` sets `written`), and
 * the job's users keep each person found with a LinkedIn, an email or a phone (`saved-people.ts` sets `kept`).
 */
export const jobWriteHooks: { written?: (jobId: string) => Promise<void>; kept?: (jobId: string) => Promise<void> } = {};

export async function jobWritten(jobId: string): Promise<void> {
  await Promise.all([jobWriteHooks.written?.(jobId).catch(() => undefined), jobWriteHooks.kept?.(jobId).catch(() => undefined)]);
}
