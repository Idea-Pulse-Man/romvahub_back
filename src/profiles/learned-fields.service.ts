import type { Actor } from '../auth/actor.js';
import { Prisma } from '../generated/prisma/client.js';
import { NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { questionKey } from './apply-defaults.service.js';
import type { LearnedBatchInput } from './apply-defaults.schemas.js';
import { assertProfileAccess } from './profile-prompts.service.js';
import { publishNewQuestions } from './question-live.js';

/**
 * Study (betaR): every question met on a job site's forms, one row per site and
 * question (worded alike: questionKey), with the latest wording, the form's
 * choices, the last answer and every answer it got (`answers`). Since betaR
 * 2.8.0 (the user, 2026-12-12: "save all questions and answers on supabase …
 * every platform") it is kept for every site, whatever the site's Study switch
 * says, and with no limit on the number of questions.
 *
 * They are possible Q&A for the site's default form, listed on the Profile's
 * Job sites page (romva.space) and betaR's Defaults tab; a question is used to
 * fill a form only once someone adds it, with an answer, to the site's Q&A.
 * Same access as the shared answers: an admin, a User the Profile is shared
 * with, and the Profile's token.
 */

/** Most answers kept per question (the latest; one per job and answer). */
export const MAX_ANSWERS_PER_QUESTION = 200;

/** One answer a question got: what went in, from where, on which job, when. */
export interface LearnedAnswer {
  answer: string | string[];
  source: string;
  job: string;
  at: string;
}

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
  answers: LearnedAnswer[];
  groupKey: string;
  kind: string;
  step: number;
  stepTitle: string;
  seenCount: number;
  dismissed: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
}

type LearnedRow = Omit<LearnedFieldView, 'firstSeenAt' | 'lastSeenAt' | 'answers'> & { answers: unknown; firstSeenAt: Date; lastSeenAt: Date };

const answerList = (value: unknown): LearnedAnswer[] => (Array.isArray(value) ? (value as LearnedAnswer[]) : []);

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
    answers: answerList(row.answers),
    groupKey: row.groupKey,
    kind: row.kind,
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
  answers: true,
  groupKey: true,
  kind: true,
  step: true,
  stepTitle: true,
  seenCount: true,
  dismissed: true,
  firstSeenAt: true,
  lastSeenAt: true,
} as const;

const answered = (answer: string | string[]) => (Array.isArray(answer) ? answer.length > 0 : answer.trim() !== '');
const sameAnswer = (a: string | string[], b: string | string[]) => JSON.stringify(a) === JSON.stringify(b);

/** The answers with this one added: the same answer on the same job is met again (moved last), never doubled. */
function withAnswer(list: LearnedAnswer[], next: LearnedAnswer): LearnedAnswer[] {
  const kept = list.filter((item) => !(item.job === next.job && sameAnswer(item.answer, next.answer)));
  return [...kept, next].slice(-MAX_ANSWERS_PER_QUESTION);
}

/**
 * One page's questions from betaR: each kept (a new row) or met again (its row, with the latest
 * wording, choices and answer, and the answer added to its answers). Every site, every question.
 */
export async function addLearned(actor: Actor, profileId: string, input: LearnedBatchInput): Promise<{ study: boolean; learned: number }> {
  await assertProfileAccess(actor, profileId);
  const now = new Date();
  let learned = 0;
  let created = 0;
  const seen = new Set<string>();
  for (const field of input.fields) {
    const key = questionKey(field.question);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    // A technical question keeps no answer (the user, 2026-12-12): AI answers it for each job.
    const technical = field.type === 'technical';
    const has = !technical && answered(field.answer);
    const entry: LearnedAnswer | null = has ? { answer: field.answer, source: field.source, job: input.job, at: now.toISOString() } : null;
    const data = {
      question: field.question,
      element: field.element,
      options: field.options,
      required: field.required,
      lastAnswer: has ? (field.answer as Prisma.InputJsonValue) : Prisma.DbNull,
      lastSource: technical ? 'Technical: AI each job' : field.source,
      lastJob: input.job,
      kind: field.type,
      // The group betaR knows (a rule or the Profile answered it); kept when a later page knows none.
      ...(field.group ? { groupKey: field.group } : {}),
      // A question met again on another step keeps the step it was last met on.
      ...(field.step ? { step: field.step, stepTitle: field.stepTitle } : {}),
      lastSeenAt: now,
    };
    const unique = { profileId_site_questionKey: { profileId, site: input.site, questionKey: key } };
    const again = async () => {
      const row = await prisma.profileLearnedField.findUnique({ where: unique, select: { answers: true } });
      if (!row) return false;
      const answers = technical ? [] : entry ? withAnswer(answerList(row.answers), entry) : answerList(row.answers);
      await prisma.profileLearnedField.update({
        where: unique,
        data: { ...data, answers: answers as unknown as Prisma.InputJsonValue, seenCount: { increment: 1 } },
      });
      return true;
    };
    if (await again()) {
      learned += 1;
      continue;
    }
    try {
      await prisma.profileLearnedField.create({
        data: { profileId, site: input.site, questionKey: key, ...data, answers: (entry ? [entry] : []) as unknown as Prisma.InputJsonValue, firstSeenAt: now },
      });
      learned += 1;
      created += 1;
    } catch (error) {
      // The same question from another computer at the same moment: met again on its row.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      await again();
      learned += 1;
    }
  }
  // A new question: every betaR's list may change (QUESTION-GROUPS-PLAN phase 2, live updates).
  if (created) publishNewQuestions();
  return { study: true, learned };
}

/** The learned questions (of one site, or all), the ones not dismissed first, the latest met first. */
export async function listLearned(actor: Actor, profileId: string, site?: string): Promise<LearnedFieldView[]> {
  await assertProfileAccess(actor, profileId);
  const rows = await prisma.profileLearnedField.findMany({
    where: { profileId, ...(site ? { site } : {}) },
    orderBy: [{ dismissed: 'asc' }, { lastSeenAt: 'desc' }],
    take: 20000,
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
