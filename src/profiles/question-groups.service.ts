import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../auth/actor.js';
import { Prisma } from '../generated/prisma/client.js';
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { generateStructured } from '../ai/generate.js';
import { resolveAiConfigFor, serverAiProvider } from '../ai-config/ai-config.service.js';
import type { AiProvider } from '../resume/providers/index.js';
import * as profileService from '../profile/profile.service.js';
import { assertProfileAccess } from './profile-prompts.service.js';
import { questionKey } from './apply-defaults.service.js';
import type { LearnedBatchInput } from './apply-defaults.schemas.js';
import * as learnedService from './learned-fields.service.js';
import * as live from './question-live.js';

/**
 * Question groups (QUESTION-GROUPS-PLAN.md, phases 1 and 2). Study keeps every question betaR meets on
 * every Profile's forms (learned-fields.service.ts). Here they become groups, shared by every Profile:
 * every wording of the same question in one group — by the betaR rule or default question that
 * answered it ("rule:needsSponsorship", "qa:criminal", "profile:email"), else by its wording. Each
 * group is Personal or Technical (as betaR said, or as someone moved it); groups can be merged.
 *
 * Each Profile has its own answers to the Personal groups (Edit Profile → Questions): Generate
 * copies the answers this Profile already gave on forms, then AI writes the rest from the
 * Profile's details. betaR downloads them (forBetar) and fills from them before its own rules.
 * A Technical group never keeps an answer: AI answers it for each job from the Resume.
 */

export const QUESTION_KINDS = ['personal', 'technical'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

/** Where an answer came from, shown as a label on the Profile page. */
export type AnswerOrigin = 'ai' | 'forms' | 'edited';

export interface QuestionGroupView {
  key: string;
  kind: QuestionKind;
  /** Answered from the Profile itself (name, contact, education, EEO): changed on its own tabs. */
  fromProfile: boolean;
  /** The wording met most. */
  title: string;
  /** Every wording, the most met first. */
  wordings: string[];
  sites: string[];
  /** Times met, on every Profile. */
  seen: number;
  element: string;
  options: string[];
  /** Groups merged into this one (key and title), to split off again. */
  merged: { key: string; title: string }[];
  /** This Profile's answer (Personal groups only). */
  answer: string | string[] | null;
  origin: AnswerOrigin | null;
  checked: boolean;
  answeredAt: string | null;
}

export interface QuestionListView {
  version: string;
  /** The default of the AI list next to Generate (the AI Settings platform). */
  defaultProvider: AiProvider;
  /** Each AI in that list, and whether Generate runs with an API key or in betaR's browser tab. */
  platforms: { id: GenerateProvider; name: string; way: 'key' | 'tab' }[];
  /** Generate parts waiting for (or being asked in) betaR's browser tab. */
  tab: GenerateTabStatus;
  groups: QuestionGroupView[];
}

interface Building {
  key: string;
  wordings: Map<string, number>;
  sites: Set<string>;
  seen: number;
  technicalSeen: number;
  element: Map<string, number>;
  options: string[];
  /** Per Profile: its latest answer met on a form, for Generate's copy. */
  formAnswers: Map<string, { answer: unknown; at: number }>;
}

const MAX_HOPS = 20;

/** A merged group's final group (a merge into a merged group follows on). */
function resolver(merges: Map<string, string>) {
  return (key: string) => {
    let at = key;
    for (let hop = 0; hop < MAX_HOPS && merges.has(at); hop += 1) at = merges.get(at)!;
    return at;
  };
}

const answerOf = (value: unknown): string | string[] | null => {
  if (Array.isArray(value)) {
    const list = value.map((item) => String(item ?? '').trim()).filter(Boolean);
    return list.length ? list : null;
  }
  const one = String(value ?? '').trim();
  return one ? one : null;
};

/** Every group, from every Profile's learned questions. */
async function buildGroups() {
  const [rows, settings] = await Promise.all([
    prisma.profileLearnedField.findMany({
      select: { profileId: true, site: true, question: true, questionKey: true, element: true, options: true, groupKey: true, kind: true, seenCount: true, lastAnswer: true, lastSeenAt: true },
    }),
    prisma.questionGroup.findMany(),
  ]);
  const merges = new Map(settings.filter((row) => row.mergedInto).map((row) => [row.key, row.mergedInto!]));
  const kinds = new Map(settings.filter((row) => row.kind).map((row) => [row.key, row.kind as QuestionKind]));
  const final = resolver(merges);

  // A wording betaR once answered by a rule belongs to that rule's group, also where ChatGPT answered it.
  const ruleSeen = new Map<string, Map<string, number>>();
  for (const row of rows) {
    if (!row.groupKey) continue;
    const counts = ruleSeen.get(row.questionKey) ?? new Map<string, number>();
    counts.set(row.groupKey, (counts.get(row.groupKey) ?? 0) + row.seenCount);
    ruleSeen.set(row.questionKey, counts);
  }
  const ruleFor = new Map<string, string>();
  for (const [key, counts] of ruleSeen) {
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) ruleFor.set(key, best[0]);
  }

  const groups = new Map<string, Building>();
  const baseKeys = new Map<string, Set<string>>();
  for (const row of rows) {
    const base = ruleFor.get(row.questionKey) ?? `q:${row.questionKey}`;
    const key = final(base);
    if (base !== key) (baseKeys.get(key) ?? baseKeys.set(key, new Set()).get(key)!).add(base);
    let group = groups.get(key);
    if (!group) {
      group = { key, wordings: new Map(), sites: new Set(), seen: 0, technicalSeen: 0, element: new Map(), options: [], formAnswers: new Map() };
      groups.set(key, group);
    }
    group.wordings.set(row.question, (group.wordings.get(row.question) ?? 0) + row.seenCount);
    group.sites.add(row.site);
    group.seen += row.seenCount;
    if (row.kind === 'technical') group.technicalSeen += row.seenCount;
    if (row.element) group.element.set(row.element, (group.element.get(row.element) ?? 0) + row.seenCount);
    for (const option of row.options) if (group.options.length < 60 && !group.options.includes(option)) group.options.push(option);
    const answer = answerOf(row.lastAnswer);
    const at = row.lastSeenAt.getTime();
    const had = group.formAnswers.get(row.profileId);
    if (answer && (!had || had.at < at)) group.formAnswers.set(row.profileId, { answer, at });
  }

  const top = (counts: Map<string, number>) => [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([value]) => value);
  const titleOf = (key: string) => {
    const group = groups.get(key);
    return (group ? top(group.wordings)[0] : undefined) ?? key.replace(/^q:/, '');
  };
  return [...groups.values()].map((group) => {
    const kind: QuestionKind = kinds.get(group.key) ?? (group.technicalSeen * 2 > group.seen ? 'technical' : 'personal');
    // A merged group's own titles, from the wordings it brought (its key is gone from `groups`).
    const merged = [...(baseKeys.get(group.key) ?? [])].map((key) => ({
      key,
      title: rows.find((row) => (ruleFor.get(row.questionKey) ?? `q:${row.questionKey}`) === key)?.question ?? titleOf(key),
    }));
    return {
      key: group.key,
      kind,
      fromProfile: group.key.startsWith('profile:'),
      title: top(group.wordings)[0] ?? '',
      wordings: top(group.wordings).slice(0, 50),
      sites: [...group.sites].sort(),
      seen: group.seen,
      element: top(group.element)[0] ?? '',
      options: group.options,
      merged,
      formAnswers: group.formAnswers,
    };
  });
}

type BuiltGroup = Awaited<ReturnType<typeof buildGroups>>[number];

/** A short fingerprint of everything betaR's copy depends on: changes when any of it does. */
async function listVersion(profileId: string): Promise<string> {
  const [answers, groups, learned] = await Promise.all([
    prisma.profileQuestionAnswer.aggregate({ where: { profileId }, _count: true, _max: { updatedAt: true } }),
    prisma.questionGroup.aggregate({ _count: true, _max: { updatedAt: true } }),
    prisma.profileLearnedField.aggregate({ _count: true, _max: { firstSeenAt: true } }),
  ]);
  const parts = [
    answers._count,
    answers._max.updatedAt?.getTime() ?? 0,
    groups._count,
    groups._max.updatedAt?.getTime() ?? 0,
    learned._count,
    learned._max.firstSeenAt?.getTime() ?? 0,
  ];
  return createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);
}

const byKind = (a: BuiltGroup, b: BuiltGroup) => b.seen - a.seen || a.title.localeCompare(b.title);

/** The Profile page's list: every group, with this Profile's answers. */
export async function listQuestions(actor: Actor, profileId: string): Promise<QuestionListView> {
  await assertProfileAccess(actor, profileId);
  const [groups, answers, version, defaultProvider, ways, tab] = await Promise.all([
    buildGroups(),
    prisma.profileQuestionAnswer.findMany({ where: { profileId } }),
    listVersion(profileId),
    serverAiProvider(),
    platforms(actor),
    tabStatus(profileId),
  ]);
  const mine = new Map(answers.map((row) => [row.groupKey, row]));
  return {
    version,
    defaultProvider,
    platforms: ways,
    tab,
    groups: groups.sort(byKind).map(({ formAnswers: _skip, ...group }) => {
      const row = group.kind === 'personal' && !group.fromProfile ? mine.get(group.key) : undefined;
      return {
        ...group,
        answer: row ? answerOf(row.answer) : null,
        origin: row ? (row.origin as AnswerOrigin) : null,
        checked: row?.checked ?? false,
        answeredAt: row ? row.updatedAt.toISOString() : null,
      };
    }),
  };
}

/** A group that exists (on some Profile's learned questions), or a NotFoundError. */
async function existingGroup(key: string): Promise<BuiltGroup> {
  const group = (await buildGroups()).find((item) => item.key === key);
  if (!group) throw new NotFoundError('No such question group.');
  return group;
}

/** This Profile's answer to a group, typed or chosen on the Profile page (empty: removed). */
export async function setAnswer(actor: Actor, profileId: string, input: { key: string; answer: string | string[] }) {
  await assertProfileAccess(actor, profileId);
  const group = await existingGroup(input.key);
  if (group.kind !== 'personal' || group.fromProfile) throw new BadRequestError('Only a Personal question that is not from the Profile takes an answer here.');
  const answer = answerOf(input.answer);
  const where = { profileId_groupKey: { profileId, groupKey: group.key } };
  if (!answer) {
    await prisma.profileQuestionAnswer.deleteMany({ where: { profileId, groupKey: group.key } });
    live.publish(profileId, 'questions');
    return { key: group.key, answer: null };
  }
  const data = { answer: answer as Prisma.InputJsonValue, origin: 'edited', checked: true, updatedBy: actor.id };
  await prisma.profileQuestionAnswer.upsert({ where, create: { profileId, groupKey: group.key, ...data }, update: data });
  live.publish(profileId, 'questions');
  return { key: group.key, answer };
}

/** ✓ on an answer (checked), or off again. */
export async function setChecked(actor: Actor, profileId: string, input: { key: string; checked: boolean }) {
  await assertProfileAccess(actor, profileId);
  const updated = await prisma.profileQuestionAnswer.updateMany({ where: { profileId, groupKey: input.key }, data: { checked: input.checked, updatedBy: actor.id } });
  if (!updated.count) throw new NotFoundError('This question has no answer yet.');
  // The label is the Profile page's only; betaR's copy is the same, but its version moved.
  live.publish(profileId, 'questions');
  return { key: input.key, checked: input.checked };
}

/** Move to Personal / Technical: for every Profile, and the rules never move it back. */
export async function moveGroup(actor: Actor, profileId: string, input: { key: string; kind: QuestionKind }) {
  await assertProfileAccess(actor, profileId);
  const group = await existingGroup(input.key);
  await prisma.questionGroup.upsert({ where: { key: group.key }, create: { key: group.key, kind: input.kind }, update: { kind: input.kind } });
  live.publish(null, 'questions');
  return { key: group.key, kind: input.kind };
}

/**
 * Merge: one group's questions join another's, for every Profile. A Profile's answer moves along
 * when the group it joins has none for that Profile.
 */
export async function mergeGroups(actor: Actor, profileId: string, input: { from: string; into: string }) {
  await assertProfileAccess(actor, profileId);
  const groups = await buildGroups();
  const from = groups.find((item) => item.key === input.from);
  const into = groups.find((item) => item.key === input.into);
  if (!from || !into) throw new NotFoundError('No such question group.');
  if (from.key === into.key) throw new BadRequestError('A group cannot be merged into itself.');
  await prisma.$transaction(async (tx) => {
    await tx.questionGroup.upsert({ where: { key: from.key }, create: { key: from.key, mergedInto: into.key }, update: { mergedInto: into.key } });
    const moving = await tx.profileQuestionAnswer.findMany({ where: { groupKey: from.key } });
    for (const row of moving) {
      const has = await tx.profileQuestionAnswer.findUnique({ where: { profileId_groupKey: { profileId: row.profileId, groupKey: into.key } } });
      if (has) await tx.profileQuestionAnswer.delete({ where: { id: row.id } });
      else await tx.profileQuestionAnswer.update({ where: { id: row.id }, data: { groupKey: into.key } });
    }
  });
  live.publish(null, 'questions');
  return { from: from.key, into: into.key };
}

/** Split off: a merged group is its own group again (the answers stay where they are). */
export async function splitGroup(actor: Actor, profileId: string, input: { key: string }) {
  await assertProfileAccess(actor, profileId);
  const updated = await prisma.questionGroup.updateMany({ where: { key: input.key, mergedInto: { not: null } }, data: { mergedInto: null } });
  if (!updated.count) throw new NotFoundError('This group was not merged.');
  live.publish(null, 'questions');
  return { key: input.key };
}

// ---- Generate

/** At most this many questions in one AI call or chat (a long list makes long, slow answers). */
const GENERATE_BATCH = 40;

/** Every AI the list next to Generate offers. Grok has no API here: always its browser tab. */
export const GENERATE_PROVIDERS = ['openai', 'anthropic', 'gemini', 'deepseek', 'grok'] as const;
export type GenerateProvider = (typeof GENERATE_PROVIDERS)[number];

const PROVIDER_NAME: Record<GenerateProvider, string> = { openai: 'ChatGPT', anthropic: 'Claude', gemini: 'Gemini', deepseek: 'DeepSeek', grok: 'Grok' };

/** betaR's name for each AI's browser tab (apply/ai-answers.js). */
const TAB_SITE: Record<GenerateProvider, string> = { openai: 'chatgpt', anthropic: 'claude', gemini: 'gemini', deepseek: 'deepseek', grok: 'grok' };

const GeneratedSchema = z.object({
  answers: z.array(z.object({ key: z.string(), answer: z.string() })),
});

/** The instructions; `field` is how each question is named ("key" for the API, "id" for a chat tab). */
const systemFor = (field: 'key' | 'id') => `You fill in job application questions for one job applicant, from their profile.
Answer every question the way this applicant would answer it truthfully on any job application.
Rules:
- Use only the applicant's profile and saved answers. Never invent experience, employers, degrees or numbers.
- When a question has choices, the answer must be exactly one of the choices, copied word for word.
- Yes / No questions: answer "Yes" or "No" (or the matching choice).
- Keep answers short: a word, a choice, a number or one sentence.
- When the profile does not tell you and no safe default exists, answer "" (empty).
Return JSON: {"answers":[{"${field}":"<the question's ${field}>","answer":"<the answer>"}]}, one entry per question.`;

function profileFacts(profile: Awaited<ReturnType<typeof profileService.getProfileById>>, defaults: unknown) {
  const { workExperience, education, ...rest } = profile as unknown as Record<string, unknown> & { workExperience: unknown[]; education: unknown[] };
  const facts: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (/prompt|template|photo|avoid|id$|^userId$/i.test(key)) continue;
    if (value === '' || value === null || value === undefined || (Array.isArray(value) && !value.length)) continue;
    facts[key] = value instanceof Date ? value.toISOString().slice(0, 10) : value;
  }
  return JSON.stringify({ profile: facts, workExperience, education, savedApplicationAnswers: defaults ?? {} }, null, 1).slice(0, 30_000);
}

async function factsFor(profileId: string) {
  const profile = await profileService.getProfileById(profileId);
  const defaults = (await prisma.profileApplyDefaults.findUnique({ where: { profileId }, select: { data: true } }))?.data as { personal?: unknown; allSites?: unknown } | null;
  return profileFacts(profile, defaults ? { personal: defaults.personal, allSites: defaults.allSites } : null);
}

const questionsOf = (batch: BuiltGroup[], field: 'key' | 'id') =>
  batch.map((group) => ({ [field]: group.key, question: group.title, ...(group.options.length ? { choices: group.options } : {}) }));

/** Whose key Generate uses: the signed-in person's own (a token: the Profile's account's), else romva's. */
const keyOwner = (actor: Actor) => (actor.profileId ? undefined : actor.id);

/** Each AI in the list, and how Generate would run with it now: an API key, or betaR's browser tab. */
export async function platforms(actor: Actor): Promise<{ id: GenerateProvider; name: string; way: 'key' | 'tab' }[]> {
  return Promise.all(
    GENERATE_PROVIDERS.map(async (id) => {
      const key = id === 'grok' ? null : await resolveAiConfigFor(id, keyOwner(actor), { peek: true }).catch(() => null);
      return { id, name: PROVIDER_NAME[id], way: key ? ('key' as const) : ('tab' as const) };
    }),
  );
}

export interface GenerateResult {
  /** Copied from answers this Profile already gave on forms. */
  copied: number;
  /** Written by AI. */
  generated: number;
  /** Still without an answer (AI could not tell, or betaR's tab will answer them). */
  left: number;
  provider: GenerateProvider;
  /** No key for the chosen AI: this many parts wait for betaR's browser tab (the page shows "Waiting for betaR…"). */
  queued?: number;
  message?: string;
}

/** Saves an AI answer where this Profile has none yet (never over one copied from forms or edited). */
async function saveAiAnswer(profileId: string, groupKey: string, answer: string | string[], by: string) {
  return prisma.profileQuestionAnswer
    .create({ data: { profileId, groupKey, answer: answer as Prisma.InputJsonValue, origin: 'ai', updatedBy: by } })
    .then(() => true)
    .catch(() => false);
}

/** Generate: answers for every Personal group this Profile has none for; never one someone edited. */
export async function generate(actor: Actor, profileId: string, input: { provider?: string }): Promise<GenerateResult> {
  await assertProfileAccess(actor, profileId);
  const provider = (GENERATE_PROVIDERS as readonly string[]).includes(input.provider ?? '') ? (input.provider as GenerateProvider) : await serverAiProvider();
  const [groups, answers] = await Promise.all([buildGroups(), prisma.profileQuestionAnswer.findMany({ where: { profileId }, select: { groupKey: true } })]);
  const answered = new Set(answers.map((row) => row.groupKey));
  const open = groups.filter((group) => group.kind === 'personal' && !group.fromProfile && !answered.has(group.key));

  // 1. What this Profile already answered on real forms.
  let copied = 0;
  const rest: BuiltGroup[] = [];
  for (const group of open) {
    const form = group.formAnswers.get(profileId);
    if (!form) {
      rest.push(group);
      continue;
    }
    await prisma.profileQuestionAnswer.create({ data: { profileId, groupKey: group.key, answer: form.answer as Prisma.InputJsonValue, origin: 'forms', updatedBy: actor.id } }).catch(() => undefined);
    copied += 1;
  }
  if (copied) live.publish(profileId, 'questions');
  if (!rest.length) return { copied, generated: 0, left: 0, provider };

  // 2. AI writes the rest from the Profile's details: with an API key here, else in betaR's browser tab.
  const config = provider === 'grok' ? null : await resolveAiConfigFor(provider, keyOwner(actor), { profileId });
  const facts = await factsFor(profileId);
  if (!config) return queueForTab(actor, profileId, provider, rest, facts, copied);

  let generated = 0;
  for (let i = 0; i < rest.length; i += GENERATE_BATCH) {
    const batch = rest.slice(i, i + GENERATE_BATCH);
    let value: z.infer<typeof GeneratedSchema>;
    try {
      ({ value } = await generateStructured({
        schema: GeneratedSchema,
        name: 'application_answers',
        label: 'set of answers',
        system: systemFor('key'),
        user: `The applicant:\n${facts}\n\nThe questions:\n${JSON.stringify(questionsOf(batch, 'key'), null, 1)}`,
        config,
      }));
    } catch (error) {
      if (generated || copied) break;
      throw error;
    }
    const keys = new Set(batch.map((group) => group.key));
    for (const item of value.answers) {
      const answer = answerOf(item.answer);
      if (!answer || !keys.has(item.key)) continue;
      keys.delete(item.key);
      if (await saveAiAnswer(profileId, item.key, answer, actor.id)) generated += 1;
    }
  }
  if (generated) live.publish(profileId, 'questions');
  return { copied, generated, left: rest.length - generated, provider };
}

// ---- Generate in betaR's browser tab (no API key)

/** A part a betaR took and never answered goes back to the queue after this long. */
export const TAKEN_LIMIT_MS = 15 * 60_000;
/** No betaR took a part for this long: the page says to open betaR with this Profile's token. */
export const NOBODY_MS = 3 * 60_000;

/** The questions without an answer go to the queue, about 40 a part; parts waiting from before are replaced. */
async function queueForTab(actor: Actor, profileId: string, provider: GenerateProvider, rest: BuiltGroup[], facts: string, copied: number): Promise<GenerateResult> {
  await prisma.questionGenerateJob.deleteMany({ where: { profileId, status: 'queued' } });
  // A part a betaR is asking now keeps going; its questions are not asked twice.
  const busy = await prisma.questionGenerateJob.findMany({ where: { profileId, status: 'taken' }, select: { items: true } });
  const asked = new Set(busy.flatMap((job) => (Array.isArray(job.items) ? (job.items as { id?: string }[]) : []).map((item) => String(item?.id ?? ''))));
  const todo = rest.filter((group) => !asked.has(group.key));
  let parts = 0;
  for (let i = 0; i < todo.length; i += GENERATE_BATCH) {
    const batch = todo.slice(i, i + GENERATE_BATCH);
    const items = questionsOf(batch, 'id');
    const prompt = `${systemFor('id')}\n\nThe applicant:\n${facts}\n\nThe questions:\n${JSON.stringify(items, null, 1)}\n\nReply with the JSON only, in one code block: {"answers":[{"id":"<the question's id>","answer":"<the answer>"}]}, one entry for every question above.`;
    await prisma.questionGenerateJob.create({ data: { profileId, provider, items: items as Prisma.InputJsonValue, prompt, createdBy: actor.id } });
    parts += 1;
  }
  if (parts) live.publish(profileId, 'generate');
  return {
    copied,
    generated: 0,
    left: rest.length,
    provider,
    queued: parts,
    message: parts
      ? `No API key for ${PROVIDER_NAME[provider]}: ${todo.length} question(s) wait for betaR, which asks the ${PROVIDER_NAME[provider]} tab.`
      : `betaR is already asking ${PROVIDER_NAME[provider]} these questions.`,
  };
}

export interface GenerateTabStatus {
  /** Parts waiting for a betaR, and parts a betaR is asking now. */
  queued: number;
  taken: number;
  provider: GenerateProvider | null;
  /** The oldest waiting part's time (no betaR for NOBODY_MS: the page says so). */
  waitingSince: string | null;
  takenBy: string;
  /** The last part's problem, when nothing waits any more. */
  failed: { error: string; at: string } | null;
  /** Answers betaR's tab wrote in the last hour. */
  answered: number;
}

async function tabStatus(profileId: string): Promise<GenerateTabStatus> {
  const since = new Date(Date.now() - 60 * 60_000);
  const jobs = await prisma.questionGenerateJob.findMany({ where: { profileId, OR: [{ status: { in: ['queued', 'taken'] } }, { updatedAt: { gte: since } }] }, orderBy: { createdAt: 'asc' } });
  const queued = jobs.filter((job) => job.status === 'queued');
  const taken = jobs.filter((job) => job.status === 'taken');
  const last = [...jobs].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  return {
    queued: queued.length,
    taken: taken.length,
    provider: ((queued[0] ?? taken[0] ?? last)?.provider as GenerateProvider | undefined) ?? null,
    waitingSince: queued[0]?.createdAt.toISOString() ?? null,
    takenBy: taken[0]?.takenBy ?? '',
    failed: !queued.length && !taken.length && last?.status === 'failed' ? { error: last.error, at: last.updatedAt.toISOString() } : null,
    answered: jobs.filter((job) => job.status === 'done').reduce((sum, job) => sum + job.answered, 0),
  };
}

/** The Profile page's Stop: parts waiting are dropped, a part being asked is let go. */
export async function cancelGenerate(actor: Actor, profileId: string) {
  await assertProfileAccess(actor, profileId);
  const dropped = await prisma.questionGenerateJob.deleteMany({ where: { profileId, status: 'queued' } });
  const stopped = await prisma.questionGenerateJob.updateMany({ where: { profileId, status: 'taken' }, data: { status: 'failed', error: 'Stopped on the Profile page.' } });
  return { stopped: dropped.count + stopped.count };
}

/**
 * betaR (the Profile's token) takes the next waiting part: the message for the chat, the AI's tab
 * and the questions (by id). A part taken and never answered goes back to the queue after 15 minutes.
 */
export async function nextGenerateJob(actor: Actor, profileId: string, worker = '') {
  await assertProfileAccess(actor, profileId);
  await prisma.questionGenerateJob.updateMany({
    where: { profileId, status: 'taken', takenAt: { lt: new Date(Date.now() - TAKEN_LIMIT_MS) } },
    data: { status: 'queued', takenBy: '', takenAt: null },
  });
  for (let tries = 0; tries < 3; tries += 1) {
    const job = await prisma.questionGenerateJob.findFirst({ where: { profileId, status: 'queued' }, orderBy: { createdAt: 'asc' } });
    if (!job) return { job: null };
    // Only if no other betaR took it in between.
    const took = await prisma.questionGenerateJob.updateMany({ where: { id: job.id, status: 'queued' }, data: { status: 'taken', takenBy: worker.slice(0, 120), takenAt: new Date() } });
    if (!took.count) continue;
    return {
      job: {
        id: job.id,
        provider: job.provider,
        site: TAB_SITE[job.provider as GenerateProvider] ?? 'chatgpt',
        name: PROVIDER_NAME[job.provider as GenerateProvider] ?? 'ChatGPT',
        prompt: job.prompt,
        items: job.items,
      },
    };
  }
  return { job: null };
}

/** betaR's tab answered a part (or could not): the answers are saved where this Profile has none yet. */
export async function finishGenerateJob(
  actor: Actor,
  profileId: string,
  jobId: string,
  input: { answers?: { id: string; answer: string | string[] }[]; error?: string; worker?: string },
) {
  await assertProfileAccess(actor, profileId);
  const job = await prisma.questionGenerateJob.findFirst({ where: { id: jobId, profileId } });
  if (!job) throw new NotFoundError('No such Generate part.');
  if (job.status !== 'taken') return { saved: 0, status: job.status };
  if (input.error && !input.answers?.length) {
    await prisma.questionGenerateJob.update({ where: { id: job.id }, data: { status: 'failed', error: input.error.slice(0, 300) } });
    return { saved: 0, status: 'failed' };
  }
  const keys = new Set((Array.isArray(job.items) ? (job.items as { id?: string }[]) : []).map((item) => String(item?.id ?? '')));
  const by = `betaR${input.worker ? ` · ${input.worker.slice(0, 80)}` : ''}`;
  let saved = 0;
  for (const item of input.answers ?? []) {
    const answer = answerOf(item.answer);
    if (!answer || !keys.has(item.id)) continue;
    keys.delete(item.id);
    if (await saveAiAnswer(profileId, item.id, answer, by)) saved += 1;
  }
  await prisma.questionGenerateJob.update({ where: { id: job.id }, data: { status: 'done', answered: saved, error: '' } });
  if (saved) live.publish(profileId, 'questions');
  return { saved, status: 'done' };
}

// ---- Answers from betaR's Autofill window

/**
 * betaR's Autofill window ("Save to profile", Study) and ChatGPT's answers that are the same for every
 * job: they become this Profile's answers (QUESTION-GROUPS-PLAN phase 2: betaR keeps no Q&A of its
 * own). Each question is kept as met on the site first, so it has a group. `edited`: the bidder chose
 * it (Checked, over any answer); `forms`: only where the Profile has none yet. Never a Technical
 * question, or one answered from the Profile itself.
 */
export async function saveFromBetar(
  actor: Actor,
  profileId: string,
  input: { site: string; job: string; origin: 'edited' | 'forms'; worker?: string; items: { question: string; answer: string | string[]; element?: string; options?: string[] }[] },
) {
  await assertProfileAccess(actor, profileId);
  const items = input.items.filter((item) => answerOf(item.answer));
  const skipped: { question: string; why: string }[] = [];
  if (!items.length) return { saved: 0, skipped };
  const groupsByWording = async () => {
    const map = new Map<string, BuiltGroup>();
    for (const group of await buildGroups()) for (const wording of group.wordings) map.set(questionKey(wording), group);
    return map;
  };
  // A known Technical or from-the-Profile question is not kept again as Personal (it would tip its kind).
  const before = await groupsByWording();
  const why = (group: BuiltGroup | undefined) => (group?.kind === 'technical' ? 'technical' : group?.fromProfile ? 'from the Profile' : '');
  const keep = items.filter((item) => {
    const reason = why(before.get(questionKey(item.question)));
    if (reason) skipped.push({ question: item.question, why: reason });
    return !reason;
  });
  if (!keep.length) return { saved: 0, skipped };
  await learnedService.addLearned(actor, profileId, {
    site: input.site as LearnedBatchInput['site'],
    job: input.job,
    fields: keep.map((item) => ({
      question: item.question,
      element: item.element ?? '',
      options: item.options ?? [],
      required: false,
      answer: item.answer,
      source: input.origin === 'edited' ? 'You' : 'ChatGPT',
      step: 0,
      stepTitle: '',
      group: '',
      type: 'personal' as const,
    })),
  });
  const byWording = await groupsByWording();
  const by = `betaR${input.worker ? ` · ${input.worker.slice(0, 80)}` : ''}`;
  let saved = 0;
  for (const item of keep) {
    const group = byWording.get(questionKey(item.question));
    const answer = answerOf(item.answer)!;
    if (!group) skipped.push({ question: item.question, why: 'not found' });
    else if (group.kind !== 'personal') skipped.push({ question: item.question, why: 'technical' });
    else if (group.fromProfile) skipped.push({ question: item.question, why: 'from the Profile' });
    else if (input.origin === 'edited') {
      const data = { answer: answer as Prisma.InputJsonValue, origin: 'edited', checked: true, updatedBy: by };
      await prisma.profileQuestionAnswer.upsert({ where: { profileId_groupKey: { profileId, groupKey: group.key } }, create: { profileId, groupKey: group.key, ...data }, update: data });
      saved += 1;
    } else {
      const made = await prisma.profileQuestionAnswer
        .create({ data: { profileId, groupKey: group.key, answer: answer as Prisma.InputJsonValue, origin: 'forms', updatedBy: by } })
        .then(() => true)
        .catch(() => false);
      if (made) saved += 1;
      else skipped.push({ question: item.question, why: 'has an answer' });
    }
  }
  if (saved) live.publish(profileId, 'questions');
  return { saved, skipped };
}

// ---- betaR

export interface BetarQuestionsView {
  version: string;
  /** Same version as the one betaR has: nothing else is sent. */
  same?: boolean;
  /** Each wording of an answered Personal group, with this Profile's answer. */
  items?: { question: string; answer: string | string[]; group: string }[];
  /** Every Technical group's wordings (betaR asks AI for these on each job). */
  technical?: string[];
}

/** betaR's download (on start and every few minutes): this Profile's answers by every wording. */
export async function forBetar(actor: Actor, profileId: string, version?: string): Promise<BetarQuestionsView> {
  await assertProfileAccess(actor, profileId);
  const now = await listVersion(profileId);
  if (version && version === now) return { version: now, same: true };
  const [groups, answers] = await Promise.all([buildGroups(), prisma.profileQuestionAnswer.findMany({ where: { profileId } })]);
  const mine = new Map(answers.map((row) => [row.groupKey, answerOf(row.answer)]));
  const items: NonNullable<BetarQuestionsView['items']> = [];
  const technical: string[] = [];
  for (const group of groups) {
    if (group.kind === 'technical') {
      technical.push(...group.wordings);
      continue;
    }
    const answer = group.fromProfile ? null : mine.get(group.key);
    if (!answer) continue;
    for (const question of group.wordings) items.push({ question, answer, group: group.key });
  }
  return { version: now, items, technical };
}
