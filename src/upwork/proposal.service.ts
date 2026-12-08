/**
 * The Proposal tab of an Upwork job (UPWORK-PROPOSAL-PLAN.md part A): four
 * steps, each made by an AI from the step before it.
 *
 *   1 Reference work · 2 Write proposal · 3 Hand-written · 4 Spam clean
 *
 * A proposal is one user's (their copy of the job, `upwork_job_users`): an
 * Upwork Admin may read another user's, never change it.
 *
 * Each step runs on its method's AI (`methods.ts`): in betaU's window (free; a
 * task in `upwork_ai_tasks` with kind `proposal`) or on an API key (only when
 * the method is set to it, or a key is picked for this one run). A step's text
 * keeps the version of the step before it was made from: another version now
 * means "Out of date". Run all runs every step that is empty, out of date or
 * failed, in order, and stops at a failure or at Stop.
 *
 * A run is known by its `taskId` (betaU's task, or an id of its own on a key):
 * only that run may end the step, so a run that was stopped, or replaced by a
 * newer one, changes nothing when its answer comes late.
 */
import { createHash, randomUUID } from 'node:crypto';
import { BadRequestError, ConflictError, ForbiddenError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { Prisma, type UpworkProposalStep } from '../generated/prisma/client.js';
import { AI_KEY_SERVICE, AI_NAMES, AiError, AiKeyError, askWithWebSearch, type AiSite, type Turn } from '../ai/web-search/index.js';
import { contactView } from './contact.service.js';
import { methodsOf, onRouteKeys, PROPOSAL_STEPS, routeFor, stepMethod, type CleanMode, type ProposalStep, type Route, type RouteInput } from './methods.js';
import { peopleOf } from './people.js';
import { problemOfAiError, problemOfReason, reportProblem, reportWorks } from './problems.js';
import {
  AGAIN_QUESTION,
  DEFAULT_PROMPTS,
  proposalCheck,
  proposalQuestion,
  pickedNumbers,
  PICKS_MAX,
  proposalResult,
  questionsOf,
  referenceItems,
  referenceLinks,
  referenceLinksText,
  rulesClean,
  splitProposal,
  STEP_TITLES,
  type PortfolioItem,
  type ProposalCheck,
  type ProposalClient,
  type ProposalJob,
  type ProposalPerson,
  type ReferenceItem,
  type ScreeningAnswer,
  type StepData,
} from './proposal-text.js';
import { afterUse } from './service-keys.js';
import { clientCompany, findOwned, type UpworkActor } from './upwork.service.js';

/** The texts kept for Undo. */
const HISTORY_MAX = 5;

/** A run that has not ended by then has failed (the page shows it, and the step may run again). */
const API_MS = 6 * 60_000;
const WAIT_MS = 10 * 60_000;
const WAIT_AUTO_MS = 125 * 60_000;
const WORK_MS = 15 * 60_000;

type StepRow = UpworkProposalStep;
type LinkRow = Awaited<ReturnType<typeof findOwned>>;

interface HistoryEntry {
  text: string;
  basedOn: number | null;
  inputs: Inputs | null;
  site: string | null;
  via: string | null;
  model: string | null;
  at: string | null;
}

/**
 * What a step's text was made from besides the step before: a short hash per
 * part. Another value now marks the step "Out of date", and says why. Texts made
 * before 2026-12-07 have none: only the step before counts for them.
 */
type Inputs = Record<string, string>;

const INPUT_WHY: Record<string, string> = {
  prompt: 'its prompt changed',
  prompt4: 'step 4’s prompt changed',
  job: 'the job changed',
  portfolio: 'your portfolio changed',
  note: 'your note changed',
  person: 'the person picked changed',
  questions: 'the job’s screening questions changed',
  links: 'your portfolio’s links changed',
  reference: 'step 1’s links changed (Use value or the ticks)',
};

const hashOf = (value: unknown) => createHash('sha1').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 12);

function inputsOf(value: unknown): Inputs | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Inputs = {};
  for (const [key, part] of Object.entries(value)) if (typeof part === 'string') out[key] = part;
  return Object.keys(out).length ? out : null;
}

const jsonOrNull = (value: Inputs | null | undefined) => (value ? (value as Prisma.InputJsonObject) : Prisma.DbNull);

const isStep = (value: number): value is ProposalStep => (PROPOSAL_STEPS as readonly number[]).includes(value);

export function stepOf(value: unknown): ProposalStep {
  const step = Number(value);
  if (!Number.isInteger(step) || !isStep(step)) throw new BadRequestError('The step is 1, 2, 3 or 4.');
  return step;
}

function historyOf(value: Prisma.JsonValue | null | undefined): HistoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw): HistoryEntry[] => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const row = raw as Record<string, unknown>;
    if (typeof row['text'] !== 'string') return [];
    const str = (key: string) => (typeof row[key] === 'string' ? (row[key] as string) : null);
    return [
      {
        text: row['text'],
        basedOn: typeof row['basedOn'] === 'number' ? row['basedOn'] : null,
        inputs: inputsOf(row['inputs']),
        site: str('site'),
        via: str('via'),
        model: str('model'),
        at: str('at'),
      },
    ];
  });
}

/** The text now, put on top of the history (for Undo). */
function pushed(row: StepRow | null | undefined): HistoryEntry[] {
  const history = historyOf(row?.history);
  if (!row?.text) return history;
  return [
    { text: row.text, basedOn: row.basedOn, inputs: inputsOf(row.inputs), site: row.site, via: row.via, model: row.model, at: row.madeAt?.toISOString() ?? null },
    ...history,
  ].slice(0, HISTORY_MAX);
}

const asJson = (history: HistoryEntry[]) => history as unknown as Prisma.InputJsonArray;

// ------------------------------------------------------------------ prompts and portfolio (My profile)

const settingsOf = (userId: string) =>
  prisma.upworkUserSettings.findUnique({ where: { userId }, select: { proposalPrompts: true, portfolio: true } });

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** Each step's prompt: the user's own, else the default. */
export function promptsOf(saved: Prisma.JsonValue | null | undefined): Record<ProposalStep, { text: string; custom: boolean }> {
  const own = obj(saved);
  const out = {} as Record<ProposalStep, { text: string; custom: boolean }>;
  for (const step of PROPOSAL_STEPS) {
    const text = own[String(step)];
    out[step] = typeof text === 'string' && text.trim() ? { text, custom: true } : { text: DEFAULT_PROMPTS[step], custom: false };
  }
  return out;
}

export async function getPrompts(userId: string) {
  const row = await settingsOf(userId);
  return { prompts: promptsOf(row?.proposalPrompts), defaults: DEFAULT_PROMPTS, titles: STEP_TITLES };
}

/** Saves the prompts given; null or empty: back to the default. */
export async function savePrompts(userId: string, input: Partial<Record<'1' | '2' | '3' | '4', string | null>>) {
  const row = await settingsOf(userId);
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj(row?.proposalPrompts))) if (typeof value === 'string') next[key] = value;
  for (const step of PROPOSAL_STEPS) {
    const key = String(step) as '1' | '2' | '3' | '4';
    if (!(key in input)) continue;
    const text = input[key]?.trim();
    // The default again is no prompt of one's own (a later change of the default reaches it).
    if (!text || text === DEFAULT_PROMPTS[step]) delete next[key];
    else next[key] = text;
  }
  const data = { proposalPrompts: Object.keys(next).length ? (next as Prisma.InputJsonObject) : Prisma.DbNull };
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return getPrompts(userId);
}

export function portfolioOf(saved: Prisma.JsonValue | null | undefined): PortfolioItem[] {
  if (!Array.isArray(saved)) return [];
  return saved.flatMap((raw): PortfolioItem[] => {
    const row = obj(raw);
    const title = typeof row['title'] === 'string' ? row['title'].trim() : '';
    if (!title) return [];
    const str = (key: string) => (typeof row[key] === 'string' && (row[key] as string).trim() ? (row[key] as string).trim() : null);
    const skills = Array.isArray(row['skills']) ? row['skills'].filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim()) : [];
    return [{ title, link: str('link'), description: str('description'), skills }];
  });
}

export async function getPortfolio(userId: string) {
  return { items: portfolioOf((await settingsOf(userId))?.portfolio) };
}

export async function savePortfolio(userId: string, items: PortfolioItem[]) {
  const clean = portfolioOf(items as unknown as Prisma.JsonValue);
  const data = { portfolio: clean as unknown as Prisma.InputJsonArray };
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return { items: clean };
}

/** The links a proposal may keep: the portfolio's. */
const allowedLinks = (portfolio: PortfolioItem[]) => portfolio.map((item) => item.link).filter((link): link is string => Boolean(link));

// ------------------------------------------------------------------ what a step is made from

/** Everything a step reads besides the step before, as it is now. */
interface Ctx {
  prompts: Record<ProposalStep, { text: string; custom: boolean }>;
  portfolio: PortfolioItem[];
  job: LinkRow['job'];
  note: string | null;
  /** Step 4: by the rules, an AI, or in step 3's run. */
  clean: CleanMode;
  /** "Use value" on card 1: step 2 gets step 1's links. */
  useLinks: boolean;
  /** What step 2 gets from step 1: the ticked works' links, one a line; null: nothing (Use value off, or no links). */
  reference: string | null;
}

async function contextOf(link: { id: string; userId: string; job: LinkRow['job'] }): Promise<Ctx> {
  const [settings, own, methods, first] = await Promise.all([
    settingsOf(link.userId),
    prisma.upworkJobUser.findUnique({ where: { id: link.id }, select: { proposalNote: true, proposalUseLinks: true } }),
    methodsOf(link.userId),
    prisma.upworkProposalStep.findUnique({ where: { jobUserId_step: { jobUserId: link.id, step: 1 } }, select: { text: true, picks: true, version: true } }),
  ]);
  const useLinks = own?.proposalUseLinks ?? false;
  return {
    prompts: promptsOf(settings?.proposalPrompts),
    portfolio: portfolioOf(settings?.portfolio),
    job: link.job,
    note: own?.proposalNote ?? null,
    clean: methods.proposal4.clean,
    useLinks,
    reference: useLinks && first ? referenceLinksText(referenceLinks(first.text, picksOf(first))) : null,
  };
}

/** Every part a step can be made from, as it is now; a step's `inputs` holds the ones its run used. */
function currentInputs(step: ProposalStep, ctx: Ctx): Inputs {
  const prompt = (at: ProposalStep) => hashOf(ctx.prompts[at].text);
  const job = hashOf([ctx.job.title, ctx.job.description, ctx.job.skills]);
  const links = hashOf(allowedLinks(ctx.portfolio));
  switch (step) {
    case 1:
      // From the web, not the portfolio (2026-12-07).
      return { prompt: prompt(1), job };
    case 2:
      return {
        prompt: prompt(2),
        job,
        note: hashOf(ctx.note?.trim() || null),
        person: hashOf(personOf(ctx.job.people)),
        questions: hashOf(questionsOf(ctx.job.screeningQuestions)),
        // Since 2026-12-08 step 2 gets only step 1's links (Use value): these, not step 1's version, make it out of date.
        reference: hashOf(ctx.reference),
      };
    case 3:
      return { prompt: prompt(3), prompt4: prompt(4), links, with4: '1' };
    default:
      return { prompt: prompt(4), links };
  }
}

/** The parts one run uses: step 3 reads step 4's prompt only when it does step 4 too; step 4 by the rules only the links. */
function runInputsFor(step: ProposalStep, ctx: Ctx, { rules = false, with4 = false } = {}): Inputs {
  const all = currentInputs(step, ctx);
  if (step === 3 && !with4) return { prompt: all['prompt']! };
  if (step === 4 && rules) return { links: all['links']! };
  return all;
}

/** Why a step is out of date (none: it is not): the step before changed, or what it was made from. */
function whyOutOfDate(step: ProposalStep, row: StepRow | undefined, before: StepRow | undefined, ctx: Ctx): string[] {
  if (!row?.text) return [];
  const why: string[] = [];
  const saved = inputsOf(row.inputs);
  // Step 2 that knows what it got from step 1 (its links, or nothing): only that counts, not step 1's text.
  const byReference = step === 2 && saved !== null && 'reference' in saved;
  if (step > 1 && !byReference && isOutOfDate(row, before)) why.push(`step ${step - 1} changed`);
  if (saved) {
    const now = currentInputs(step, ctx);
    for (const key of Object.keys(saved)) if (key in now && now[key] !== saved[key]) why.push(INPUT_WHY[key] ?? `${key} changed`);
  }
  return why;
}

// ------------------------------------------------------------------ the view

export interface StepView {
  step: ProposalStep;
  title: string;
  text: string | null;
  version: number;
  status: 'idle' | 'waiting' | 'working' | 'done' | 'failed';
  message: string | null;
  site: string | null;
  via: string | null;
  model: string | null;
  madeAt: string | null;
  startedAt: string | null;
  /** The step before changed after this text was made, or something it was made from (its prompt, the note…). */
  outOfDate: boolean;
  /** Why it is out of date: "step 1 changed", "your note changed"… */
  staleWhy: string[];
  /** The step before has no text yet: this one cannot run. */
  blocked: boolean;
  /** Texts kept for Undo. */
  undo: number;
  /** betaU's task while it waits or runs in a window (the page hands it to betaU). */
  task: { id: string; site: string; auto: boolean } | null;
  /** The free check (steps 2–4 with text). */
  check: ProposalCheck | null;
  /** Step 1: the works in its text, and the ones ticked for step 2 (the first, until the user changes it). */
  items?: ReferenceItem[];
  picked?: number[];
  /** Step 1: the links step 2 gets when "Use value" is on (the ticked works', or every link of a text that is no list). */
  valueLinks?: ReferenceItem['links'];
}

export interface ProposalView {
  id: string;
  /** The user's own proposal (false: an Upwork Admin reading another user's: read only). */
  mine: boolean;
  note: string | null;
  runAll: boolean;
  /** "Use value" on card 1: step 2 gets step 1's `valueLinks` (off: nothing from step 1). */
  useLinks: boolean;
  steps: StepView[];
  /** Step 4's text, else the last step with text: Copy final. Only the cover letter when screening answers follow it. */
  final: string | null;
  /** The step `final` is from (null: no text yet). */
  finalStep: number | null;
  /** The screening answers after the cover letter: each pasted in its own box on Upwork. */
  finalAnswers: ScreeningAnswer[];
  /** Why the final text may not be ready ("Step 2 is out of date: your note changed."): Copy final asks first. */
  finalWarnings: string[];
  /** The job's screening questions (null: betaU has not read them yet; []: none). */
  questions: string[] | null;
  /** Step 4: by romva's rules (free), an AI, or in step 3's run (My profile → AI per method). */
  clean: CleanMode;
  portfolioCount: number;
}

const RUNNING = ['waiting', 'working'];

/** How long a run may take before it counts as failed: on a key (no betaU task), or waiting for / in betaU's window. */
function limitOf(row: StepRow, task: { auto: boolean } | null): number {
  if (!task) return API_MS;
  if (row.status === 'waiting') return task.auto ? WAIT_AUTO_MS : WAIT_MS;
  return WORK_MS;
}

const STALE_MESSAGE: Record<string, string> = {
  api: 'The AI did not answer in time. Try again.',
  waiting: 'betaU did not take it. Is betaU on, and signed in to romva with this account?',
  working: 'The AI’s window did not answer in time. Try again.',
};

/** Runs that never ended are failed (and their betaU task too), and Run all stops. */
async function expireStale(link: LinkRow, rows: StepRow[]): Promise<boolean> {
  let changed = false;
  const now = Date.now();
  for (const row of rows) {
    if (!RUNNING.includes(row.status) || !row.startedAt) continue;
    const task = row.taskId ? await prisma.upworkAiTask.findUnique({ where: { id: row.taskId }, select: { auto: true, status: true } }) : null;
    if (now - row.startedAt.getTime() < limitOf(row, task)) continue;
    const message = STALE_MESSAGE[task ? row.status : 'api'] ?? 'The run did not end. Try again.';
    const { count } = await prisma.upworkProposalStep.updateMany({
      where: { id: row.id, taskId: row.taskId, status: { in: RUNNING } },
      data: { status: 'failed', message, taskId: null, runBasedOn: null, runInputs: Prisma.DbNull },
    });
    if (count && row.taskId && task && RUNNING.includes(task.status)) {
      await prisma.upworkAiTask.update({ where: { id: row.taskId }, data: { status: 'failed', message, finishedAt: new Date() } });
    }
    if (count) changed = true;
  }
  if (changed) await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: false } });
  return changed;
}

async function stepRows(jobUserId: string): Promise<StepRow[]> {
  return prisma.upworkProposalStep.findMany({ where: { jobUserId }, orderBy: { step: 'asc' } });
}

const byStep = (rows: StepRow[]) => new Map(rows.map((row) => [row.step, row]));

/** The step needs a run: no text, out of date (the step before, or what it was made from), or it failed. */
function needsRun(row: StepRow | undefined, before: StepRow | undefined, step: ProposalStep, ctx: Ctx): boolean {
  if (!row?.text) return true;
  if (row.status === 'failed') return true;
  return whyOutOfDate(step, row, before, ctx).length > 0;
}

/** The first step Run all would run (none: every step is done and up to date). */
const nextToRun = (rows: Map<number, StepRow>, ctx: Ctx) =>
  PROPOSAL_STEPS.find((step) => needsRun(rows.get(step), rows.get(step - 1), step, ctx));

/** The kinds of the free check that must not reach the client. */
const RED_KINDS = ['contact', 'link', 'length', 'placeholder'];

/** Why the final text may not be the one to send: Copy final asks first. */
function finalWarnings(steps: StepView[], last: StepView | undefined, answers: ScreeningAnswer[], questions: string[] | null): string[] {
  if (!last) return [];
  const out: string[] = [];
  if (steps.some((step) => RUNNING.includes(step.status))) out.push('A step is running: the text may still change.');
  if (last.step < 4) out.push(`Step 4 (Spam clean) has not run: this is step ${last.step}’s text.`);
  for (const step of steps) {
    if (step.step <= last.step && step.text && step.outOfDate) out.push(`Step ${step.step} is out of date: ${step.staleWhy.join(', ')}.`);
  }
  const red = (last.check?.issues ?? []).filter((issue) => RED_KINDS.includes(issue.kind)).map((issue) => issue.label);
  if (red.length) out.push(`Still in the text: ${red.join(', ')}.`);
  if (questions?.length && last.step >= 2 && answers.length === 0) {
    out.push(`The job asks ${questions.length} screening question${questions.length === 1 ? '' : 's'}; the text has no answers to ${questions.length === 1 ? 'it' : 'them'}.`);
  }
  return out;
}

function isOutOfDate(row: StepRow | undefined, before: StepRow | undefined): boolean {
  if (!row?.text || !before) return false;
  return row.basedOn !== null && row.basedOn !== before.version;
}

async function view(link: LinkRow, actorId: string): Promise<ProposalView> {
  let rows = await stepRows(link.id);
  if (await expireStale(link, rows)) rows = await stepRows(link.id);
  const fresh = await prisma.upworkJobUser.findUniqueOrThrow({ where: { id: link.id }, select: { proposalNote: true, proposalRunAll: true, userId: true } });
  const ctx = await contextOf({ id: link.id, userId: fresh.userId, job: link.job });
  const portfolio = ctx.portfolio;
  const links = allowedLinks(portfolio);
  const map = byStep(rows);
  const taskIds = rows.filter((row) => row.taskId && RUNNING.includes(row.status)).map((row) => row.taskId as string);
  const tasks = taskIds.length ? await prisma.upworkAiTask.findMany({ where: { id: { in: taskIds } }, select: { id: true, site: true, auto: true } }) : [];
  const steps = PROPOSAL_STEPS.map((step): StepView => {
    const row = map.get(step);
    const before = step > 1 ? map.get(step - 1) : undefined;
    const task = row?.taskId ? tasks.find((t) => t.id === row.taskId) : undefined;
    const staleWhy = whyOutOfDate(step, row, before, ctx);
    return {
      step,
      title: STEP_TITLES[step],
      text: row?.text ?? null,
      version: row?.version ?? 0,
      status: (row?.status ?? 'idle') as StepView['status'],
      message: row?.message ?? null,
      site: row?.site ?? null,
      via: row?.via ?? null,
      model: row?.model ?? null,
      madeAt: row?.madeAt?.toISOString() ?? null,
      startedAt: row?.startedAt?.toISOString() ?? null,
      outOfDate: staleWhy.length > 0,
      staleWhy,
      blocked: step > 1 && !before?.text,
      undo: historyOf(row?.history).length,
      task: task ? { id: task.id, site: task.site, auto: task.auto } : null,
      check: step > 1 && row?.text ? proposalCheck(row.text, links) : null,
      ...(step === 1 ? referenceView(row) : {}),
    };
  });
  const last = [...steps].reverse().find((step) => step.text);
  const parts = last?.text ? (last.step > 1 ? splitProposal(last.text) : { letter: last.text, answers: [] }) : null;
  const questions = questionsOf(link.job.screeningQuestions);
  return {
    id: link.id,
    mine: fresh.userId === actorId,
    note: fresh.proposalNote,
    runAll: fresh.proposalRunAll,
    useLinks: ctx.useLinks,
    steps,
    final: parts?.letter ?? null,
    finalStep: last?.step ?? null,
    finalAnswers: parts?.answers ?? [],
    finalWarnings: finalWarnings(steps, last, parts?.answers ?? [], questions),
    questions,
    clean: ctx.clean,
    portfolioCount: portfolio.length,
  };
}

export async function getProposal(actor: UpworkActor, id: string): Promise<ProposalView> {
  return view(await findOwned(actor, id), actor.id);
}

/** The user's own copy only: an Upwork Admin reads another user's proposal, never changes it. */
async function ownLink(actor: UpworkActor, id: string): Promise<LinkRow> {
  const link = await findOwned(actor, id);
  if (link.userId !== actor.id) throw new ForbiddenError('This is another user’s proposal: you can read it, not change it.');
  return link;
}

/** The works ticked on card 1, for its text as it is now; null: none chosen (the first counts). */
function picksOf(row: Pick<StepRow, 'picks' | 'version'> | null | undefined): number[] | null {
  const saved = obj(row?.picks);
  if (!row || saved['version'] !== row.version || !Array.isArray(saved['items'])) return null;
  const items = saved['items'].filter((n): n is number => Number.isInteger(n));
  return items.length ? items : null;
}

function referenceView(row: StepRow | undefined): Pick<StepView, 'items' | 'picked' | 'valueLinks'> {
  const items = referenceItems(row?.text);
  const picks = picksOf(row);
  return { items, picked: pickedNumbers(items, picks), valueLinks: referenceLinks(row?.text, picks) };
}

// ------------------------------------------------------------------ the data each step gets

const usd = (value: number | null) => (value === null ? null : `$${Number.isInteger(value) ? value : value.toFixed(2)}`);

function payText(job: LinkRow['job']): string | null {
  if (job.payType === 'fixed') return job.fixedBudget !== null ? `${usd(job.fixedBudget)} fixed price` : 'Fixed price';
  if (job.payType === 'hourly') {
    const range = [usd(job.hourlyMin), usd(job.hourlyMax)].filter(Boolean).join('–');
    return range ? `${range} an hour` : 'Hourly';
  }
  return null;
}

function jobOf(job: LinkRow['job']): ProposalJob {
  return {
    title: job.title,
    description: job.description,
    skills: job.skills,
    pay: payText(job),
    category: job.category,
    experience: job.experienceLevel,
    duration: job.duration,
    workload: job.workload,
    location: job.locationLimit,
  };
}

function clientOf(job: LinkRow['job']): ProposalClient {
  const company = clientCompany(job, contactView(job).info);
  return {
    name: job.clientName,
    company: company.company,
    website: company.website,
    country: job.clientCountry,
    city: job.clientCity,
    industry: job.clientIndustry,
    size: job.clientCompanySize,
    rating: job.clientRating,
    reviews: job.clientReviews,
    spent: job.clientSpent,
    hires: job.clientHires,
    jobsPosted: job.clientJobsPosted,
    hireRate: job.clientHireRate,
    memberSince: job.clientMemberSince,
    paymentVerified: job.clientPaymentVerified,
    avgHourly: job.clientAvgHourly,
  };
}

/**
 * The person the user picked on the job (answer 6a): name, role and company,
 * never their email, phone or LinkedIn. A "possible" match, or a weak one (a
 * contact service doubts it is them, 2026-12-07), gives only the company: the
 * job's client company, never the employer the service named. Nobody picked: none.
 */
export function personOf(people: Prisma.JsonValue | null, clientCompany: string | null = null): ProposalPerson | null {
  const picked = peopleOf(people).find((person) => person.right);
  if (!picked) return null;
  if (picked.match !== 'strong' || picked.weak) {
    const company = picked.company ?? clientCompany;
    return company ? { name: null, title: null, company } : null;
  }
  return { name: picked.name, title: picked.title, company: picked.company ?? clientCompany };
}

function questionFor(step: ProposalStep, rows: Map<number, StepRow>, ctx: Ctx, with4: boolean): string {
  const job = ctx.job;
  const data: StepData = { job: jobOf(job) };
  if (step === 2) {
    data.client = clientOf(job);
    data.reviews = job.clientReviewText;
    data.person = personOf(job.people, data.client.company);
    // "Use value" on card 1: the ticked works' links only; off: nothing from step 1.
    data.reference = ctx.reference;
    data.note = ctx.note;
    data.questions = questionsOf(job.screeningQuestions);
  }
  if (step >= 3) data.before = rows.get(step - 1)?.text ?? null;
  if (step === 3 && with4) data.with4 = { prompt: ctx.prompts[4].text, allowedLinks: allowedLinks(ctx.portfolio) };
  if (step === 4) data.allowedLinks = allowedLinks(ctx.portfolio);
  return proposalQuestion(step, ctx.prompts[step].text, data);
}

/** "Cleaned: 1 email, 2 links." */
const cleanedText = (changes: string[]) => (changes.length ? `Cleaned: ${changes.join(', ')}.` : 'Nothing to take out.');

/**
 * Step 4 by romva's rules (free, at once, no AI): the step-3 text with the spam
 * taken out. Then Run all goes on (it ends: step 4 is the last).
 */
async function cleanByRules(link: LinkRow, row: StepRow | undefined, before: StepRow, ctx: Ctx): Promise<void> {
  const { text, changes } = rulesClean(before.text ?? '', allowedLinks(ctx.portfolio));
  if (!text.trim()) throw new BadRequestError('Nothing would be left of step 3 after the clean: look at it first.');
  const now = new Date();
  const data = {
    text,
    history: asJson(pushed(row)),
    version: (row?.version ?? 0) + 1,
    basedOn: before.version,
    inputs: jsonOrNull(runInputsFor(4, ctx, { rules: true })),
    status: 'done',
    message: cleanedText(changes),
    site: 'rules',
    via: 'rules',
    model: null,
    taskId: null,
    runBasedOn: null,
    runInputs: Prisma.DbNull,
    startedAt: now,
    madeAt: now,
  };
  if (row) {
    const { count } = await prisma.upworkProposalStep.updateMany({ where: { id: row.id, status: { notIn: RUNNING } }, data });
    if (!count) throw new ConflictError('Step 4 is running.');
  } else {
    await prisma.upworkProposalStep.create({ data: { jobUserId: link.id, step: 4, ...data } });
  }
  await continueRunAll(link.id, { wait: false });
}

// ------------------------------------------------------------------ one run

export interface ProposalStarted {
  view: ProposalView;
  /** A window run: the page hands its id to betaU (null: on a key, or nothing started). */
  task: { id: string; site: AiSite } | null;
  /** Ends when a run on a key has ended (tests wait for it); a window run's ends at once. */
  done: Promise<void>;
}

/**
 * Starts one step: checked, marked running, then asked in betaU's window (a
 * task) or on a key (here, in the background). `auto`: a later step of Run
 * all, which betaU takes by itself in a window that does not take the focus.
 */
/** One run's choice from the page: another AI, the window or a key (`RouteInput`), or step 4 by the rules. */
export type StepInput = RouteInput & { rules?: boolean };

async function startStep(link: LinkRow, step: ProposalStep, given: StepInput, auto: boolean): Promise<{ task: ProposalStarted['task']; done: Promise<void> }> {
  const rows = byStep(await stepRows(link.id));
  const row = rows.get(step);
  const before = step > 1 ? rows.get(step - 1) : undefined;
  if (row && RUNNING.includes(row.status)) throw new ConflictError(`Step ${step} is running. Wait for it, or press Stop.`);
  if (step > 1 && !before?.text) throw new BadRequestError(`Run step ${step - 1} first.`);
  if (before && RUNNING.includes(before.status)) throw new ConflictError(`Step ${step - 1} is running: this one starts from its text.`);

  const ctx = await contextOf(link);
  // Step 4 asks an AI only when it is set to one, or one is picked for this run; else romva's rules (free).
  const aiPicked = Boolean(given.site || given.via || given.keyId);
  if (step === 4 && (given.rules || (!aiPicked && ctx.clean !== 'ai'))) {
    await cleanByRules(link, row, before!, ctx);
    return { task: null, done: Promise.resolve() };
  }
  // "In step 3's run": step 3's question does step 4 too, and step 4 is made from its answer.
  const with4 = step === 3 && ctx.clean === 'with3';

  const route = await routeFor(link.userId, stepMethod(step), { site: given.site, via: given.via, keyId: given.keyId });
  if (!route) throw new BadRequestError('No AI is set for this step on My profile.');
  if (route.via === 'api' && !route.key) throw new BadRequestError(`No ${AI_NAMES[route.site]} API key to use. Save one on My profile → Keys, or use the window.`);

  const question = questionFor(step, rows, ctx, with4);
  const runId = randomUUID();
  const basedOn = before?.version ?? null;
  const running = {
    status: route.via === 'api' ? 'working' : 'waiting',
    message: route.fellBack === 'cap' ? 'The key reached its monthly cap: asked in the window.' : route.fellBack === 'gone' ? 'The key is gone: asked in the window.' : null,
    taskId: runId,
    runBasedOn: basedOn,
    runInputs: runInputsFor(step, ctx, { with4 }) as Prisma.InputJsonObject,
    startedAt: new Date(),
  };
  // Only one run may start: the row is made, or taken while it is not running.
  if (row) {
    const { count } = await prisma.upworkProposalStep.updateMany({ where: { id: row.id, status: { notIn: RUNNING } }, data: running });
    if (!count) throw new ConflictError(`Step ${step} is running.`);
  } else {
    try {
      await prisma.upworkProposalStep.create({ data: { jobUserId: link.id, step, ...running } });
    } catch {
      throw new ConflictError(`Step ${step} is running.`);
    }
  }

  if (route.via === 'tab') {
    await prisma.upworkAiTask.create({
      data: { id: runId, userId: link.userId, jobId: link.jobId, kind: 'proposal', step, site: route.site, level: route.level, auto, question },
    });
    return { task: { id: runId, site: route.site }, done: Promise.resolve() };
  }

  const done = runOnKey(link, step, route as Route & { key: NonNullable<Route['key']> }, runId, question).catch((error: unknown) =>
    logger.error({ err: error, jobUserId: link.id, step }, 'A proposal step could not be saved'),
  );
  return { task: null, done };
}

async function runOnKey(link: LinkRow, step: ProposalStep, route: Route & { key: NonNullable<Route['key']> }, runId: string, question: string): Promise<void> {
  const { site, level, api } = route;
  // Step 1 searches the web for reference solutions; steps 2–4 only write: no web search (cheaper, faster).
  const options = { webSearch: step === 1 };
  try {
    // The route's key, else (no credits, too many requests, refused) its owner's next ones.
    const text = await onRouteKeys(route, link.userId, async (key) => {
      const first: Turn[] = [{ role: 'user', text: question }];
      let answer = await askWithWebSearch(site, key.key, first, level, api, options);
      let text = proposalResult(answer);
      if (!text) {
        const again: Turn[] = [...first, { role: 'assistant', text: answer }, { role: 'user', text: AGAIN_QUESTION }];
        answer = await askWithWebSearch(site, key.key, again, level, api, options);
        text = proposalResult(answer);
      }
      return text;
    });
    afterUse(route.key, AI_KEY_SERVICE[site], link.userId);
    await reportWorks(link.userId, site);
    if (!text) {
      await endStep(link.id, step, runId, { failed: `${AI_NAMES[site]} gave no proposal text. Try again.` });
      return;
    }
    if (await endStep(link.id, step, runId, { text, site, via: 'api', model: api.model })) await continueRunAll(link.id, { wait: true });
  } catch (error) {
    // The key that failed last was noted by `onRouteKeys`.
    const keyFailed = error instanceof AiKeyError;
    const problem = problemOfAiError(error);
    if (problem) await reportProblem(link.userId, problem, site);
    if (!keyFailed && !(error instanceof AiError)) logger.error({ err: error, jobUserId: link.id, step }, 'A proposal step failed');
    const message = keyFailed
      ? `${error.message} Use the window from the ▾ menu.`
      : error instanceof AiError
        ? error.message
        : 'The AI could not be asked. Try again.';
    await endStep(link.id, step, runId, { failed: message });
  }
}

type Outcome = { text: string; site: string; via: 'api' | 'tab'; model: string | null } | { failed: string };

/**
 * Ends the run `runId` of a step. Ignored when another run (or Stop) took the
 * step meanwhile. A failure stops Run all. True: the text was saved.
 */
async function endStep(jobUserId: string, step: number, runId: string, outcome: Outcome): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.upworkProposalStep.findUnique({ where: { jobUserId_step: { jobUserId, step } } });
    if (!row || row.taskId !== runId || !RUNNING.includes(row.status)) return false;
    if ('failed' in outcome) {
      await tx.upworkProposalStep.update({
        where: { id: row.id },
        data: { status: 'failed', message: outcome.failed, taskId: null, runBasedOn: null, runInputs: Prisma.DbNull },
      });
      await tx.upworkJobUser.update({ where: { id: jobUserId }, data: { proposalRunAll: false } });
      return false;
    }
    const used = inputsOf(row.runInputs);
    await tx.upworkProposalStep.update({
      where: { id: row.id },
      data: {
        text: outcome.text,
        history: asJson(pushed(row)),
        version: row.version + 1,
        basedOn: row.runBasedOn,
        inputs: jsonOrNull(used),
        status: 'done',
        message: null,
        site: outcome.site,
        via: outcome.via,
        model: outcome.model,
        taskId: null,
        runBasedOn: null,
        runInputs: Prisma.DbNull,
        madeAt: new Date(),
      },
    });
    // Step 3 that did step 4 too: step 4 is its answer, with romva's rules after it (unless step 4 runs on its own now).
    if (step === 3 && used?.['with4']) await fourFromThree(tx, jobUserId, row.version + 1, outcome);
    return true;
  });
}

/** Step 4 made in step 3's run ("In step 3's run"): the same text, then the free rules. */
async function fourFromThree(tx: Prisma.TransactionClient, jobUserId: string, threeVersion: number, outcome: { text: string; site: string; model: string | null }) {
  const four = await tx.upworkProposalStep.findUnique({ where: { jobUserId_step: { jobUserId, step: 4 } } });
  if (four && RUNNING.includes(four.status)) return;
  const owner = await tx.upworkJobUser.findUniqueOrThrow({ where: { id: jobUserId }, select: { userId: true } });
  const settings = await tx.upworkUserSettings.findUnique({ where: { userId: owner.userId }, select: { portfolio: true } });
  const links = allowedLinks(portfolioOf(settings?.portfolio));
  const cleaned = rulesClean(outcome.text, links);
  const now = new Date();
  const data = {
    text: cleaned.text.trim() ? cleaned.text : outcome.text,
    history: asJson(pushed(four)),
    version: (four?.version ?? 0) + 1,
    basedOn: threeVersion,
    inputs: jsonOrNull({ links: hashOf(links) }),
    status: 'done',
    message: `Made in step 3’s run (both prompts)${cleaned.changes.length ? `; then ${cleanedText(cleaned.changes).toLowerCase()}` : '.'}`,
    site: outcome.site,
    via: 'with3',
    model: outcome.model,
    taskId: null,
    runBasedOn: null,
    runInputs: Prisma.DbNull,
    startedAt: now,
    madeAt: now,
  };
  if (four) await tx.upworkProposalStep.update({ where: { id: four.id }, data });
  else await tx.upworkProposalStep.create({ data: { jobUserId, step: 4, ...data } });
}

/**
 * Run all: the next step that needs a run, after one ended well; none left:
 * Run all is done. `wait`: also until a run on a key has ended (a key's run
 * goes on in its own chain; betaU's answer only starts the next).
 */
async function continueRunAll(jobUserId: string, { wait }: { wait: boolean }): Promise<void> {
  const link = await prisma.upworkJobUser.findUnique({ where: { id: jobUserId }, select: { id: true, proposalRunAll: true } });
  if (!link?.proposalRunAll) return;
  const full = await prisma.upworkJobUser.findUniqueOrThrow({ where: { id: jobUserId }, include: linkInclude });
  const rows = byStep(await stepRows(jobUserId));
  const next = nextToRun(rows, await contextOf(full as LinkRow));
  if (!next) {
    await prisma.upworkJobUser.update({ where: { id: jobUserId }, data: { proposalRunAll: false } });
    return;
  }
  try {
    const started = await startStep(full as LinkRow, next, {}, true);
    if (wait) await started.done;
  } catch (error) {
    // It could not start (no AI, no key…): Run all stops, and the step is failed with why, so it
    // does not look done. A step that runs now (started by hand meanwhile) is left as it is.
    const message = error instanceof Error ? error.message : 'Run all could not go on.';
    await prisma.upworkJobUser.update({ where: { id: jobUserId }, data: { proposalRunAll: false } });
    const row = rows.get(next);
    if (!row) await prisma.upworkProposalStep.create({ data: { jobUserId, step: next, status: 'failed', message } }).catch(() => undefined);
    else await prisma.upworkProposalStep.updateMany({ where: { id: row.id, status: { notIn: RUNNING } }, data: { status: 'failed', message } });
  }
}

/** The same rows `findOwned` reads (the job, and its user). */
const linkInclude = {
  job: true,
  user: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
} as const;

// ------------------------------------------------------------------ what the page asks

export async function generateStep(actor: UpworkActor, id: string, step: ProposalStep, given: StepInput): Promise<ProposalStarted> {
  const link = await ownLink(actor, id);
  await expireStale(link, await stepRows(link.id));
  const started = await startStep(link, step, given, false);
  return { view: await view(link, actor.id), ...started };
}

/** Run all: every step that is empty, out of date or failed, in order. The first is handed to betaU by the page. */
export async function runAll(actor: UpworkActor, id: string): Promise<ProposalStarted> {
  const link = await ownLink(actor, id);
  await expireStale(link, await stepRows(link.id));
  const rows = byStep(await stepRows(link.id));
  if (PROPOSAL_STEPS.some((step) => RUNNING.includes(rows.get(step)?.status ?? ''))) {
    // A step runs now: Run all goes on after it.
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: true } });
    return { view: await view(link, actor.id), task: null, done: Promise.resolve() };
  }
  const next = nextToRun(rows, await contextOf(link));
  if (!next) throw new BadRequestError('Every step is done and up to date.');
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: true } });
  try {
    const started = await startStep(link, next, {}, false);
    return { view: await view(link, actor.id), ...started };
  } catch (error) {
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: false } });
    throw error;
  }
}

/** Stop: Run all ends, and the steps running now are stopped (their answers, if they come, change nothing). */
export async function stopProposal(actor: UpworkActor, id: string): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: false } });
  const running = (await stepRows(link.id)).filter((row) => RUNNING.includes(row.status));
  for (const row of running) {
    await prisma.upworkProposalStep.updateMany({
      where: { id: row.id, taskId: row.taskId },
      data: { status: row.text ? 'done' : 'idle', message: 'Stopped.', taskId: null, runBasedOn: null, runInputs: Prisma.DbNull },
    });
    if (row.taskId) {
      await prisma.upworkAiTask.updateMany({ where: { id: row.taskId, status: { in: RUNNING } }, data: { status: 'failed', message: 'Stopped.', finishedAt: new Date() } });
    }
  }
  return view(link, actor.id);
}

/** The user's own edit: the next steps use it (and are out of date). */
export async function saveStepText(actor: UpworkActor, id: string, step: ProposalStep, text: string): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  const rows = byStep(await stepRows(link.id));
  const row = rows.get(step);
  if (row && RUNNING.includes(row.status)) throw new ConflictError(`Step ${step} is running. Wait for it, or press Stop.`);
  const value = text.replace(/\r\n?/g, '\n');
  if ((row?.text ?? '') === value) return view(link, actor.id);
  const before = step > 1 ? rows.get(step - 1) : undefined;
  const data = {
    text: value.trim() ? value : null,
    history: asJson(pushed(row)),
    version: (row?.version ?? 0) + 1,
    // What it was made from stays; typed from nothing: from the step before as it is now, and nothing else.
    basedOn: row?.text ? row.basedOn : (before?.version ?? null),
    inputs: jsonOrNull(row?.text ? inputsOf(row.inputs) : null),
    status: value.trim() ? 'done' : 'idle',
    message: null,
    via: 'hand',
    madeAt: new Date(),
  };
  if (row) await prisma.upworkProposalStep.update({ where: { id: row.id }, data });
  else await prisma.upworkProposalStep.create({ data: { jobUserId: link.id, step, ...data } });
  return view(link, actor.id);
}

/** Undo: the text before comes back (the last 5 are kept). */
export async function undoStep(actor: UpworkActor, id: string, step: ProposalStep): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  const row = byStep(await stepRows(link.id)).get(step);
  if (row && RUNNING.includes(row.status)) throw new ConflictError(`Step ${step} is running. Wait for it, or press Stop.`);
  const [last, ...rest] = historyOf(row?.history);
  if (!row || !last) throw new BadRequestError('Nothing to undo.');
  await prisma.upworkProposalStep.update({
    where: { id: row.id },
    data: {
      text: last.text,
      history: asJson(rest),
      version: row.version + 1,
      basedOn: last.basedOn,
      inputs: jsonOrNull(last.inputs),
      status: 'done',
      message: null,
      site: last.site,
      via: last.via,
      model: last.model,
      madeAt: last.at ? new Date(last.at) : new Date(),
    },
  });
  return view(link, actor.id);
}

/** The note for this job's proposal, given to step 2. */
/**
 * Step 1: ticks the solutions step 2 takes ideas from (one or two). It is a
 * change of step 1 for the steps after it: step 2 made before is out of date.
 */
export async function savePicks(actor: UpworkActor, id: string, picks: number[]): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  const row = byStep(await stepRows(link.id)).get(1);
  if (row && RUNNING.includes(row.status)) throw new ConflictError('Step 1 is running. Wait for it, or press Stop.');
  const items = referenceItems(row?.text);
  if (!row || !items.length) throw new BadRequestError('Step 1 has no list of solutions to pick from.');
  const chosen = [...new Set(picks)].filter((n) => items.some((item) => item.n === n)).sort((a, b) => a - b);
  if (!chosen.length) throw new BadRequestError('Tick at least one solution.');
  if (chosen.length > PICKS_MAX) throw new BadRequestError(`Tick ${PICKS_MAX} solutions at most.`);
  const now = pickedNumbers(items, picksOf(row));
  if (chosen.join(',') === now.join(',')) return view(link, actor.id);
  const version = row.version + 1;
  await prisma.upworkProposalStep.update({
    where: { id: row.id },
    data: { version, picks: { version, items: chosen } as Prisma.InputJsonObject },
  });
  return view(link, actor.id);
}

/**
 * "Use value" on card 1 (2026-12-08): on, step 2 gets the links of the works
 * ticked there (only the links); off, nothing from step 1. A step 2 made with
 * the other choice is out of date.
 */
export async function saveUseLinks(actor: UpworkActor, id: string, use: boolean): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalUseLinks: use } });
  return view(link, actor.id);
}

export async function saveNote(actor: UpworkActor, id: string, note: string | null): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalNote: note?.trim() ? note.trim() : null } });
  return view(link, actor.id);
}

// ------------------------------------------------------------------ betaU's window (ai-tasks.ts)

type TaskRow = { id: string; userId: string; jobId: string; step: number | null; site: string; status: string };

async function stepOfTask(task: TaskRow) {
  const link = await prisma.upworkJobUser.findUnique({ where: { userId_jobId: { userId: task.userId, jobId: task.jobId } }, select: { id: true } });
  return link && task.step ? { jobUserId: link.id, step: task.step } : null;
}

/** betaU took the task: the step is "Asking … in a window". */
export async function proposalTaskTaken(task: TaskRow): Promise<void> {
  const at = await stepOfTask(task);
  if (!at) return;
  await prisma.upworkProposalStep.updateMany({
    where: { jobUserId: at.jobUserId, step: at.step, taskId: task.id, status: 'waiting' },
    data: { status: 'working', startedAt: new Date(), message: null },
  });
}

/** betaU's answer: the text, or (empty) asked once more by the caller. Ignored when the step moved on. */
export async function proposalTaskAnswer(task: TaskRow, answer: string, model: string | null): Promise<{ text: string | null }> {
  const text = proposalResult(answer);
  if (!text) return { text: null };
  const at = await stepOfTask(task);
  if (at && (await endStep(at.jobUserId, at.step, task.id, { text, site: task.site, via: 'tab', model }))) {
    await reportWorks(task.userId, task.site);
    await continueRunAll(at.jobUserId, { wait: false }).catch((error: unknown) => logger.error({ err: error, jobUserId: at.jobUserId }, 'Run all could not go on'));
  }
  return { text };
}

/** The window could not answer, or betaU gave up: the step failed, and Run all stops. */
export async function proposalTaskFailed(task: TaskRow, message: string): Promise<void> {
  const at = await stepOfTask(task);
  if (!at) return;
  await endStep(at.jobUserId, at.step, task.id, { failed: message });
  const problem = problemOfReason(message);
  if (problem === 'signout' || problem === 'verify human' || problem === 'limited') await reportProblem(task.userId, problem, task.site);
}

