/**
 * Who found the addresses romva emailed, and how good they were (user, 2026-12-23: "where is the not found mail
 * address", "I want to see mail from where, so analyze find rates"): My profile → Mail → "Not found and blocked".
 *
 *   - `blocked`: every address of this user that is never emailed again (it came back, the person unsubscribed, or
 *     the user marked it), each with who found it;
 *   - `finders`: per service or AI, how often it found an email, and how many of its emails came back.
 *
 * Nothing new is kept for it. The finder of an address is what its contact says (`emailBy`: "Prospeo", "ChatGPT (not
 * checked)", "By hand"), else the first search that brought it (`upwork_activity`, since 2026-12-21), else the only
 * source of its contact; else null ("not known").
 */
import { AI_NAMES } from '../ai/web-search/index.js';
import { prisma } from '../prisma.js';
import { savedContact } from './contact.service.js';
import type { UpworkContact } from './contact-text.js';
import { emailedBy } from './mail-replies.js';
import { peopleOf } from './people.js';
import { mailSettings } from './proposal-mail.js';
import { SERVICE_NAMES } from './service-keys.js';

/** As far back as romva reads answers to its emails (`emailedBy`). */
const DAYS = 120;

export type BlockedWhy = 'not_found' | 'blocked' | 'unsubscribed' | 'marked';

export interface BlockedEmail {
  email: string;
  name: string | null;
  /** not_found: "Address not found"; blocked: the reader's server refused it ("Message blocked"). */
  why: BlockedWhy;
  /** Null: marked by hand, no date kept. */
  at: string | null;
  finder: string | null;
  job: { id: string; title: string } | null;
  /** The bounce marks to remove to take the ban off ([]: it is on "No more emails"). */
  markIds: string[];
}

export interface FinderRate {
  /** Null: not known. */
  finder: string | null;
  /** Searches that asked it, and those that brought an email romva did not have. */
  searches: number;
  found: number;
  /** Addresses of its finding that were emailed, and what came back. */
  emailed: number;
  notFound: number;
  unsubscribed: number;
  replied: number;
}

export interface MailFinders {
  days: number;
  blocked: BlockedEmail[];
  finders: FinderRate[];
}

const NAMES: Record<string, string> = { ...SERVICE_NAMES, ...AI_NAMES, manual: 'By hand', website: 'Website' };
const lower = (value: string | null | undefined) => value?.trim().toLowerCase() ?? '';
const plain = (source: string) => source.replace(/\s*\(not checked\)/i, '').trim();

/** Only one place this contact came from: that one. */
function onlySource(contact: UpworkContact): string | null {
  const sources = [...new Set(contact.sources.map(plain))];
  return sources.length === 1 ? sources[0]! : null;
}

export async function mailFinders(userId: string): Promise<MailFinders> {
  const since = new Date(Date.now() - DAYS * 86_400_000);
  const [emailed, settings, marks, cards] = await Promise.all([
    emailedBy(userId),
    mailSettings(userId),
    prisma.upworkMailMark.findMany({ where: { userId }, orderBy: { at: 'desc' }, take: 5000 }),
    prisma.upworkPersonCard.findMany({ where: { userId }, select: { id: true, contact: true }, take: 3000 }),
  ]);
  const wanted = new Set([...emailed.keys(), ...marks.map((mark) => mark.email), ...settings.noMoreEmails]);
  const linkIds = [...new Set([...[...emailed.values()].flat().map((one) => one.jobUserId), ...marks.map((mark) => mark.jobUserId)])].filter((id): id is string => Boolean(id));
  const links = await prisma.upworkJobUser.findMany({
    where: { id: { in: linkIds }, userId },
    select: { id: true, jobId: true, job: { select: { title: true, contact: true, people: true } } },
  });

  const searches = await prisma.upworkActivity.findMany({
    where: {
      kind: { not: 'credits' },
      OR: [
        { userId, createdAt: { gte: since } },
        // A shared job's address may be another user's find.
        { emails: { isEmpty: false }, OR: [{ jobId: { in: [...new Set(links.map((link) => link.jobId))] } }, { emails: { hasSome: [...wanted] } }] },
      ],
    },
    orderBy: { createdAt: 'asc' },
    select: { userId: true, kind: true, service: true, services: true, status: true, emails: true, createdAt: true },
  });
  /** The chain stops at the service that found the email: the last one asked. */
  const finderOf = (row: (typeof searches)[number]) => {
    const key = row.services.at(-1) ?? row.service;
    return NAMES[key] ?? key;
  };

  // By how sure it is: what the contact says, the search that brought it, the contact's only source.
  const said = new Map<string, string>();
  const only = new Map<string, string>();
  const contacts = [...cards.map((card) => savedContact(card.contact)), ...links.flatMap(({ job }) => [savedContact(job.contact), ...peopleOf(job.people).map((person) => person.contact.info)])];
  for (const contact of contacts) {
    if (!contact) continue;
    const shown = lower(contact.email);
    if (shown && contact.emailBy && !said.has(shown)) said.set(shown, plain(contact.emailBy));
    const source = onlySource(contact);
    if (source) for (const email of [contact.email, contact.companyEmail, ...contact.emails].map(lower)) if (email && !only.has(email)) only.set(email, source);
  }
  const searched = new Map<string, string>();
  for (const row of searches) for (const email of row.emails.map(lower)) if (!searched.has(email)) searched.set(email, finderOf(row));
  const finder = (email: string) => said.get(email) ?? searched.get(email) ?? only.get(email) ?? null;

  // ---- the addresses never emailed again
  const jobs = new Map(links.map((link) => [link.id, { id: link.id, title: link.job.title }]));
  const jobOf = (email: string, id: string | null) => (id && jobs.get(id)) || (emailed.get(email) ?? []).map((one) => one.jobUserId && jobs.get(one.jobUserId)).find(Boolean) || null;
  const blocked: BlockedEmail[] = [];
  const bounces = new Map<string, typeof marks>();
  for (const mark of marks) if (mark.kind === 'bounced') bounces.set(mark.email, [...(bounces.get(mark.email) ?? []), mark]);
  for (const [email, list] of bounces) {
    const newest = list[0]!;
    const refused = /message blocked|has been blocked/i.test(`${newest.subject}\n${newest.snippet}`);
    blocked.push({ email, name: newest.name, why: refused ? 'blocked' : 'not_found', at: newest.at.toISOString(), finder: finder(email), job: jobOf(email, newest.jobUserId), markIds: list.map((mark) => mark.id) });
  }
  for (const email of settings.noMoreEmails) {
    const mark = marks.find((one) => one.email === email && one.kind === 'unsubscribed');
    blocked.push({ email, name: mark?.name ?? null, why: mark ? 'unsubscribed' : 'marked', at: mark?.at.toISOString() ?? null, finder: finder(email), job: jobOf(email, mark?.jobUserId ?? null), markIds: [] });
  }
  blocked.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || a.email.localeCompare(b.email));

  // ---- the rates
  const rates = new Map<string | null, FinderRate>();
  const rate = (name: string | null) => {
    const one = rates.get(name) ?? { finder: name, searches: 0, found: 0, emailed: 0, notFound: 0, unsubscribed: 0, replied: 0 };
    rates.set(name, one);
    return one;
  };
  for (const row of searches) {
    // A search that did not run (no credits, a detail missing) says nothing about the service.
    if (row.userId !== userId || row.createdAt < since || row.kind === 'typed' || row.status === 'failed' || row.status === 'need_info') continue;
    for (const key of row.services.length ? row.services : [row.service]) rate(NAMES[key] ?? key).searches += 1;
    if (row.emails.length) rate(finderOf(row)).found += 1;
  }
  const marked = (kind: string) => new Set(marks.filter((mark) => mark.kind === kind).map((mark) => mark.email));
  const [gone, stopped, answered] = [marked('bounced'), marked('unsubscribed'), marked('replied')];
  for (const email of emailed.keys()) {
    const one = rate(finder(email));
    one.emailed += 1;
    if (gone.has(email)) one.notFound += 1;
    if (stopped.has(email)) one.unsubscribed += 1;
    if (answered.has(email)) one.replied += 1;
  }
  const finders = [...rates.values()].sort((a, b) => Number(a.finder === null) - Number(b.finder === null) || b.emailed - a.emailed || b.searches - a.searches);
  return { days: DAYS, blocked, finders };
}
