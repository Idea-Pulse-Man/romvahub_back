/**
 * The study log: jobs where an AI found basic facts about the client — their
 * name, company or website — that are written in the job's own text, but that
 * romva's rules (`client-rules.ts`, no AI; betaU's own before 2026-12-18) missed
 * or got wrong. Users never see it. An admin downloads it (Upwork Admin, Super
 * Admin); its cases are handed to whoever updates the rules, so that, after one
 * update.bat, romva finds them without AI (old jobs too: `client-reread.ts`).
 *
 * Only facts in the job's text count — its title and description, the "About
 * the client" box, the reviews — what the AI found elsewhere on the web is not
 * something rules on the job page could have found. A case keeps only a little
 * part of the text around each missed fact, not the whole description or the
 * reviews (the user, 2026-12-18). One case per job (the latest answer). A
 * download gives the cases not downloaded before and marks them, so each
 * download holds only what is new; `all` gives every case.
 */
import type { Prisma } from '../generated/prisma/client.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { clientNames, companyForms, domainOf, ownWebsite, squash, squashCompany } from './contact-text.js';
import type { PeopleAnswer } from './questions.js';

type JobRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkJob.findUnique>>>;

export interface StudyRules {
  clientName: string | null;
  clientCompany: string | null;
  website: string | null;
}

/** The first name, lower case: "Justin T." → "justin". */
const firstName = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0]?.replace(/[^\p{L}'-]/gu, '').toLowerCase() ?? '';

/** A place in a text: [start, length]. */
type Hit = [number, number];

/** Where the word `word` stands alone in `text` (not inside another word), else null. */
function wordAt(text: string, word: string): Hit | null {
  if (word.length < 2) return null;
  const found = new RegExp(`(^|[^\\p{L}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[^\\p{L}]|$)`, 'iu').exec(text);
  return found ? [found.index + (found[1]?.length ?? 0), word.length] : null;
}

const hasWord = (text: string, word: string) => wordAt(text, word) !== null;

/** Where `term` is in `text`, by letters and digits only (as `squash` reads): "Apps Built With AI" in "apps-built-with-ai". */
function squashedAt(text: string, term: string): Hit | null {
  const want = squash(term);
  if (!want) return null;
  let flat = '';
  const from: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const letters = squash(text[i]);
    flat += letters;
    for (let k = 0; k < letters.length; k += 1) from.push(i);
  }
  const at = flat.indexOf(want);
  if (at < 0) return null;
  const start = from[at]!;
  return [start, from[at + want.length - 1]! + 1 - start];
}

/** Where a missed fact is written. */
type Where = 'title' | 'description' | 'about the client' | 'reviews';

/** A missed fact and the little part of the text around it. */
export interface StudyPart {
  fact: string;
  where: Where;
  text: string;
}

/** How many characters a part keeps on each side of the fact (cut at a space). */
const AROUND = 120;

function around(text: string, [at, length]: Hit): string {
  let start = Math.max(0, at - AROUND);
  let end = Math.min(text.length, at + length + AROUND);
  if (start > 0) {
    const space = text.slice(start, at).search(/\s/);
    if (space >= 0) start += space + 1;
  }
  if (end < text.length) {
    const space = text.slice(at + length, end).search(/\s\S*$/);
    if (space >= 0) end = at + length + space;
  }
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

type StudyJob = Pick<JobRow, 'title' | 'description' | 'clientName' | 'clientCompany'> & {
  clientNames?: string[];
  clientAbout?: string | null;
  clientReviewText?: string | null;
  freelancerReviewText?: string | null;
  clientHistory?: string | null;
};

/** Which basic facts the rules missed though the job's text has them, each with its part. Empty: nothing to learn. */
export function missedFacts(job: StudyJob, answer: PeopleAnswer): { missed: string[]; rules: StudyRules; parts: StudyPart[] } {
  const sources = (
    [
      ['title', job.title],
      ['description', job.description],
      ['about the client', job.clientAbout],
      ['reviews', job.clientReviewText],
      ['reviews', job.freelancerReviewText],
    ] as Array<[Where, string | null | undefined]>
  ).filter((source): source is [Where, string] => Boolean(source[1]?.trim()));
  const text = sources.map(([, words]) => words).join('\n');
  const squashed = squash(text);
  const rules: StudyRules = {
    clientName: job.clientName,
    clientCompany: job.clientCompany,
    website: ownWebsite(job.description, job.clientCompany, job.title, [job.clientHistory, job.freelancerReviewText].filter(Boolean).join('\n\n')),
  };
  const missed: string[] = [];
  const parts: StudyPart[] = [];
  /** A missed fact, and its part from the first place that has it. */
  const miss = (fact: string, find: (words: string) => Hit | null) => {
    missed.push(fact);
    for (const [where, words] of sources) {
      const hit = find(words);
      if (hit) {
        parts.push({ fact, where, text: around(words, hit) });
        return;
      }
    }
  };

  const company = answer.client.company;
  const companyKey = squashCompany(company);
  // 12-23: "NUADIRNA (نوادرنا) — HOUSE OF RARE PERFUMERY" is NUADIRNA: the AI's name with its tagline is no miss.
  const ruleKey = squashCompany(rules.clientCompany);
  const sameCompany = ruleKey === companyKey || (ruleKey.length >= 3 && companyForms(company).some((form) => squashCompany(form) === ruleKey));
  if (company && companyKey.length >= 3 && squashed.includes(squash(company)) && !sameCompany) {
    miss('company', (words) => squashedAt(words, company));
  }

  // The client's name: the AI's, else its poster's. Only a first name written in the job counts.
  const poster = answer.people.find((person) => person.role === 'poster');
  const fullName = answer.client.name ?? poster?.name;
  const name = firstName(fullName);
  // The client's people (two on one account, or changed hands): any one is the rules' answer.
  const ruleNames = clientNames(job).map(firstName);
  // "Instructo Ltd", "WattStar Electric" as the name: the AI gave the company, not a person.
  const nameKey = squashCompany(fullName);
  const isCompany = nameKey.length >= 3 && [company, rules.clientCompany].some((c) => squashCompany(c).startsWith(nameKey));
  if (name && !isCompany && hasWord(text, name) && !ruleNames.includes(name)) miss('name', (words) => wordAt(words, name));

  const website = domainOf(answer.client.website);
  if (website && text.toLowerCase().includes(website) && rules.website !== website) {
    miss('website', (words) => {
      const at = words.toLowerCase().indexOf(website);
      return at < 0 ? null : [at, website.length];
    });
  }

  // A CEO or founder named in the job's text, that the rules do not give as the client.
  const leader = answer.people.find((person) => person.role && person.role !== 'poster' && person.role !== 'other' && hasWord(text, firstName(person.name)));
  if (leader && !missed.includes('name') && !ruleNames.includes(firstName(leader.name))) {
    miss('leader', (words) => wordAt(words, firstName(leader.name)));
  }

  return { missed, rules, parts };
}

/** Saves the case when the rules missed something the job's text has. Never fails the search. */
export async function recordStudy(job: JobRow, answer: PeopleAnswer, foundBy: string, userId: string | null): Promise<void> {
  try {
    const { missed, rules, parts } = missedFacts(job, answer);
    if (missed.length === 0) return;
    const ai = {
      name: answer.client.name,
      company: answer.client.company,
      website: answer.client.website,
      people: answer.people.map((person) => ({ name: person.name, title: person.title, role: person.role })),
    };
    const data = {
      upworkId: job.upworkId,
      userId,
      betaUVersion: job.betaUVersion,
      rulesVersion: job.rulesVersion,
      title: job.title,
      // Only the parts around what was missed, never the whole description (it stays on the job).
      description: null,
      parts: parts as unknown as Prisma.InputJsonArray,
      rules: rules as unknown as Prisma.InputJsonObject,
      ai: ai as unknown as Prisma.InputJsonObject,
      missed,
      foundBy,
      downloadedAt: null,
    };
    await prisma.upworkStudyCase.upsert({ where: { jobId: job.id }, create: { jobId: job.id, ...data }, update: data });
  } catch (error) {
    logger.warn({ jobId: job.id, why: error instanceof Error ? error.message : String(error) }, 'Upwork: a study case was not saved');
  }
}

/** The cases to download: not downloaded before (or `all`), oldest first; marked as downloaded. */
export async function downloadStudy(all: boolean) {
  const cases = await prisma.upworkStudyCase.findMany({
    where: all ? {} : { downloadedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  if (cases.length > 0) {
    await prisma.upworkStudyCase.updateMany({ where: { id: { in: cases.map((row) => row.id) } }, data: { downloadedAt: new Date() } });
  }
  return {
    kind: 'betaU study log',
    madeAt: new Date().toISOString(),
    count: cases.length,
    cases: cases.map((row) => ({
      upworkId: row.upworkId,
      url: `https://www.upwork.com/jobs/${row.upworkId}`,
      betaUVersion: row.betaUVersion,
      rulesVersion: row.rulesVersion,
      missed: row.missed,
      foundBy: row.foundBy,
      rules: row.rules,
      ai: row.ai,
      title: row.title,
      parts: row.parts,
      // Cases saved before 2026-12-18 kept the whole description.
      ...(row.description ? { description: row.description } : {}),
      at: row.createdAt.toISOString(),
    })),
  };
}

/** How many cases there are, and how many were not downloaded yet (the admin's button). */
export async function studyCounts() {
  const [total, fresh] = await Promise.all([prisma.upworkStudyCase.count(), prisma.upworkStudyCase.count({ where: { downloadedAt: null } })]);
  return { total, new: fresh };
}
