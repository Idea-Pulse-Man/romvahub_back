import type { Actor } from '../auth/actor.js';
import { Prisma } from '../generated/prisma/client.js';
import { NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { questionKey } from './apply-defaults.service.js';
import type { LearnedBatchInput } from './apply-defaults.schemas.js';
import { assertProfileAccess } from './profile-prompts.service.js';

/**
 * Study (betaR): the questions auto apply meets on a job site's forms while
 * Study is on for that site (`sites.<site>.study` in the Profile's shared
 * answers), one row per site and question (worded alike: questionKey), with
 * the latest wording, the form's choices and the answer betaR gave.
 *
 * They are possible Q&A for the site's default form, listed on the Profile's
 * Job sites page (romva.space) and betaR's Defaults tab; a question is used to
 * fill a form only once someone adds it, with an answer, to the site's Q&A.
 * Same access as the shared answers: an admin, a User the Profile is shared
 * with, and the Profile's token.
 */

/** Most questions kept per Profile and site. */
export const MAX_LEARNED_PER_SITE = 400;

export interface LearnedFieldView {
  id: string;
  site: string;
  question: string;
  element: string;
  options: string[];
  required: boolean;
  lastAnswer: unknown;
  lastSource: string;
  lastJob: string;
  step: number;
  stepTitle: string;
  seenCount: number;
  dismissed: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
}

type LearnedRow = Omit<LearnedFieldView, 'firstSeenAt' | 'lastSeenAt'> & { firstSeenAt: Date; lastSeenAt: Date };

function view(row: LearnedRow): LearnedFieldView {
  return {
    id: row.id,
    site: row.site,
    question: row.question,
    element: row.element,
    options: row.options,
    required: row.required,
    lastAnswer: row.lastAnswer ?? null,
    lastSource: row.lastSource,
    lastJob: row.lastJob,
    step: row.step,
    stepTitle: row.stepTitle,
    seenCount: row.seenCount,
    dismissed: row.dismissed,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
  };
}

const SELECT = {
  id: true,
  site: true,
  question: true,
  element: true,
  options: true,
  required: true,
  lastAnswer: true,
  lastSource: true,
  lastJob: true,
  step: true,
  stepTitle: true,
  seenCount: true,
  dismissed: true,
  firstSeenAt: true,
  lastSeenAt: true,
} as const;

/**
 * Whether Study is on for `site` in the Profile's saved shared answers. From betaR 2.6.0 (the user,
 * 2026-12-01: "save the step and questions … all case of question") it is on unless someone switched
 * it off for that site (`study: false` in a document with `studyDefault: 'on'`); a Profile without
 * shared answers yet, or with an older document, keeps them too.
 */
export async function studyOn(profileId: string, site: string): Promise<boolean> {
  const row = await prisma.profileApplyDefaults.findUnique({ where: { profileId }, select: { data: true, version: true } });
  const data = row?.data as { studyDefault?: unknown; sites?: Record<string, { study?: unknown } | undefined> } | null;
  // A document from before betaR 2.6.0 (no studyDefault) said "off" for every site never switched on.
  if (data?.studyDefault !== 'on') return true;
  return data.sites?.[site]?.study !== false;
}

const answered = (answer: string | string[]) => (Array.isArray(answer) ? answer.length > 0 : answer.trim() !== '');

/**
 * One page's questions from betaR: each kept (a new row) or counted again (its row, with
 * the latest wording, choices and answer). Nothing is kept while Study is off for the site.
 */
export async function addLearned(actor: Actor, profileId: string, input: LearnedBatchInput): Promise<{ study: boolean; learned: number }> {
  await assertProfileAccess(actor, profileId);
  if (!(await studyOn(profileId, input.site))) return { study: false, learned: 0 };
  const now = new Date();
  let room = MAX_LEARNED_PER_SITE - (await prisma.profileLearnedField.count({ where: { profileId, site: input.site } }));
  let learned = 0;
  const seen = new Set<string>();
  for (const field of input.fields) {
    const key = questionKey(field.question);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const data = {
      question: field.question,
      element: field.element,
      options: field.options,
      required: field.required,
      lastAnswer: answered(field.answer) ? (field.answer as Prisma.InputJsonValue) : Prisma.DbNull,
      lastSource: field.source,
      lastJob: input.job,
      // A question met again on another step keeps the step it was last met on.
      ...(field.step ? { step: field.step, stepTitle: field.stepTitle } : {}),
      lastSeenAt: now,
    };
    const where = { profileId, site: input.site, questionKey: key };
    const again = () => prisma.profileLearnedField.updateMany({ where, data: { ...data, seenCount: { increment: 1 } } });
    if ((await again()).count) {
      learned += 1;
      continue;
    }
    if (room <= 0) continue;
    try {
      await prisma.profileLearnedField.create({ data: { profileId, site: input.site, questionKey: key, ...data, firstSeenAt: now } });
      room -= 1;
      learned += 1;
    } catch (error) {
      // The same question from another computer at the same moment: counted on its row.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      await again();
      learned += 1;
    }
  }
  return { study: true, learned };
}

/** The learned questions (of one site, or all), the ones not dismissed first, the latest met first. */
export async function listLearned(actor: Actor, profileId: string, site?: string): Promise<LearnedFieldView[]> {
  await assertProfileAccess(actor, profileId);
  const rows = await prisma.profileLearnedField.findMany({
    where: { profileId, ...(site ? { site } : {}) },
    orderBy: [{ dismissed: 'asc' }, { lastSeenAt: 'desc' }],
    take: 2000,
    select: SELECT,
  });
  return rows.map(view);
}

/** Dismisses one (hidden: not a question worth an answer), or puts it back. */
export async function setDismissed(actor: Actor, profileId: string, learnedId: string, dismissed: boolean): Promise<LearnedFieldView> {
  await assertProfileAccess(actor, profileId);
  const updated = await prisma.profileLearnedField.updateMany({ where: { id: learnedId, profileId }, data: { dismissed } });
  if (!updated.count) throw new NotFoundError('No such learned question.');
  return view(await prisma.profileLearnedField.findUniqueOrThrow({ where: { id: learnedId }, select: SELECT }));
}

export async function deleteLearned(actor: Actor, profileId: string, learnedId: string): Promise<void> {
  await assertProfileAccess(actor, profileId);
  const removed = await prisma.profileLearnedField.deleteMany({ where: { id: learnedId, profileId } });
  if (!removed.count) throw new NotFoundError('No such learned question.');
}
