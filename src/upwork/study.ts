/**
 * The study log: jobs where an AI found basic facts about the client — their
 * name, company or website — that are written in the job's own text, but that
 * betaU's rules (no AI) missed or got wrong. Users never see it. An admin
 * downloads it (Upwork Admin, Super Admin); its cases are handed to whoever
 * updates betaU's rules, so the next betaU finds them without AI.
 *
 * Only facts in the job's text count: what the AI found elsewhere on the web
 * is not something rules on the job page could have found. One case per job
 * (the latest answer). A download gives the cases not downloaded before and
 * marks them, so each download holds only what is new; `all` gives every case.
 */
import type { Prisma } from '../generated/prisma/client.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { clientNames, domainOf, ownWebsite, squash, squashCompany } from './contact-text.js';
import type { PeopleAnswer } from './questions.js';

type JobRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkJob.findUnique>>>;

export interface StudyRules {
  clientName: string | null;
  clientCompany: string | null;
  website: string | null;
}

/** The first name, lower case: "Justin T." → "justin". */
const firstName = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0]?.replace(/[^\p{L}'-]/gu, '').toLowerCase() ?? '';

/** The word `word` stands alone in `text` (not inside another word). */
const hasWord = (text: string, word: string) =>
  word.length >= 2 && new RegExp(`(^|[^\\p{L}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'iu').test(text);

/** Which basic facts the rules missed though the job's text has them. Empty: nothing to learn. */
export function missedFacts(job: Pick<JobRow, 'title' | 'description' | 'clientName' | 'clientCompany'> & { clientNames?: string[] }, answer: PeopleAnswer): { missed: string[]; rules: StudyRules } {
  const text = `${job.title}\n${job.description}`;
  const squashed = squash(text);
  const rules: StudyRules = {
    clientName: job.clientName,
    clientCompany: job.clientCompany,
    website: ownWebsite(job.description, job.clientCompany),
  };
  const missed: string[] = [];

  const company = answer.client.company;
  const companyKey = squashCompany(company);
  if (company && companyKey.length >= 3 && squashed.includes(squash(company)) && squashCompany(rules.clientCompany) !== companyKey) {
    missed.push('company');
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
  if (name && !isCompany && hasWord(text, name) && !ruleNames.includes(name)) missed.push('name');

  const website = domainOf(answer.client.website);
  if (website && text.toLowerCase().includes(website) && rules.website !== website) missed.push('website');

  // A CEO or founder named in the job's text, that the rules do not give as the client.
  const leader = answer.people.find((person) => person.role && person.role !== 'poster' && person.role !== 'other' && hasWord(text, firstName(person.name)));
  if (leader && !missed.includes('name') && !ruleNames.includes(firstName(leader.name))) missed.push('leader');

  return { missed, rules };
}

/** Saves the case when the rules missed something the job's text has. Never fails the search. */
export async function recordStudy(job: JobRow, answer: PeopleAnswer, foundBy: string, userId: string | null): Promise<void> {
  try {
    const { missed, rules } = missedFacts(job, answer);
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
      title: job.title,
      description: job.description,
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
      missed: row.missed,
      foundBy: row.foundBy,
      rules: row.rules,
      ai: row.ai,
      title: row.title,
      description: row.description,
      at: row.createdAt.toISOString(),
    })),
  };
}

/** How many cases there are, and how many were not downloaded yet (the admin's button). */
export async function studyCounts() {
  const [total, fresh] = await Promise.all([prisma.upworkStudyCase.count(), prisma.upworkStudyCase.count({ where: { downloadedAt: null } })]);
  return { total, new: fresh };
}
