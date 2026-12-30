/**
 * The Proposal tab of an Upwork job (UPWORK-PROPOSAL-PLAN.md part A): four
 * steps, each made by an AI from the step before it.
 *
 *   1 Reference work · 2 Write proposal · 3 Hand-written · 4 Anti-spam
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
import { AppError, BadRequestError, ConflictError, ForbiddenError } from '../http/errors.js';
import { seesPage } from '../auth/pages.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { Prisma, type UpworkProposalStep } from '../generated/prisma/client.js';
import { AI_KEY_SERVICE, AI_NAMES, AiError, AiKeyError, askWithWebSearch, type AiSite, type Turn } from '../ai/web-search/index.js';
import { METHOD_NAMES, onRouteKeys, PROPOSAL_STEPS, routeFor, stepMethod, type Method, type ProposalStep, type Route, type RouteInput } from './methods.js';
import { problemOfAiError, problemOfReason, reportProblem, reportWorks } from './problems.js';
import {
  AGAIN_QUESTION,
  DEFAULT_HTML_PROMPT,
  DEFAULT_PROMPTS,
  DEFAULT_REPLY_PROMPT,
  DEFAULT_WEBSITE_PROMPT,
  DEFAULT_FOLLOWUP_PROMPT,
  htmlStepResult,
  proposalCheck,
  proposalQuestion,
  pickedNumbers,
  PICKS_MAX,
  proposalResult,
  questionsOf,
  referenceItems,
  referenceLinks,
  referenceLinksText,
  referenceText,
  withSignOff,
  splitProposal,
  splitTitle,
  STEP_TITLES,
  type PortfolioItem,
  type ProposalCheck,
  type ProposalJob,
  type ReferenceItem,
  type ScreeningAnswer,
  type StepData,
} from './proposal-text.js';
import { CV_STEP, cvAgain, cvBuildOf, cvDetailsOf, cvFailed, cvFile, cvFileName, cvQuestion, cvFactsOf, cvTemplateOf, readCvAnswer, saveCvFacts, saveCvTemplate, type CvBuild, type CvFormat, type CvTemplate } from './proposal-cv.js';
import {
  applicationTitle,
  BID_CV_STEP,
  bidCvContact,
  bidCvFile,
  bidCvOf,
  bidCvProblems,
  bidCvQuestion,
  DEFAULT_BID_CV_PROMPT,
  DEFAULT_RESUME_PROMPT,
  DEFAULT_SHORT_PROMPT,
  parseBidCv,
  parseResume,
  readBidCv,
  readResume,
  readShortMail,
  RESUME_STEP,
  resumeOf,
  resumeProblems,
  resumeQuestion,
  SHORT_NAMES,
  SHORT_STEP,
  SHORT_STEPS,
  shortAgain,
  shortFailed,
  shortMailQuestion,
  wordCount,
  type BidCv,
  type BidCvBuild,
  type BidFile,
  type MailCv,
  type Resume,
  type ShortSource,
  type ShortStep,
} from './bid-cv.js';
import { biddersOf, bidderNamed, bidderUsed, phoneOf, rateOf, sameBidder, type Bidder, type SavedBidder } from './bidders.js';
import { afterUse } from './service-keys.js';
import { savedContact } from './contact.service.js';
import { peopleOf } from './people.js';
import { english } from './translate.js';
import { clientPeople, findOwned, reachOf, type UpworkActor } from './upwork.service.js';

/** The texts kept for Undo. */
const HISTORY_MAX = 5;

/** A run that has not ended by then has failed (the page shows it, and the step may run again). */
const API_MS = 6 * 60_000;
const WAIT_MS = 10 * 60_000;
const WAIT_AUTO_MS = 125 * 60_000;
const WORK_MS = 15 * 60_000;

type StepRow = UpworkProposalStep;
type LinkRow = Awaited<ReturnType<typeof findOwned>>;
/** A user's copy of a job, as the proposal reads it (the job and its user). */
export type ProposalLink = LinkRow;

interface HistoryEntry {
  text: string;
  /** Steps 2–4: the title with that text (undefined: kept before titles existed, 2026-12-17). */
  subject?: string | null;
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
  job: 'the job changed',
  portfolio: 'your portfolio changed',
  links: 'your portfolio’s links changed',
  reference: 'step 1’s value changed (Use value, the ticks or its text)',
  client: 'the client info changed',
  bidder: 'the bidder changed',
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
        ...('subject' in row ? { subject: str('subject') } : {}),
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
    {
      text: row.text,
      subject: row.subject,
      basedOn: row.basedOn,
      inputs: inputsOf(row.inputs),
      site: row.site,
      via: row.via,
      model: row.model,
      at: row.madeAt?.toISOString() ?? null,
    },
    ...history,
  ].slice(0, HISTORY_MAX);
}

const asJson = (history: HistoryEntry[]) => history as unknown as Prisma.InputJsonArray;

// ------------------------------------------------------------------ prompts and portfolio (My profile)

const settingsOf = (userId: string) =>
  prisma.upworkUserSettings.findUnique({ where: { userId }, select: { proposalPrompts: true, proposalDefaults: true, portfolio: true, proposalBidders: true } });

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

type StepKey = '1' | '2' | '3' | '4';
/** The four steps' system prompts, and the HTML email's (the HTML Style tab's AI option, 2026-12-17). */
/** `website` (PLAN.md §4, 2026-12-19): the AI's website design and free design. */
/** `followup` (2026-12-20): the follow-up email after the proposal email. */
/** `reply` (2026-12-28): the replies of a job's Reply tab. */
/** `resume`, `bidCv` and `shortMail` (PLAN.md §18, split 2026-12-30): the short email's resume and cover letter, and the short email. */
type PromptKey = StepKey | 'html' | 'website' | 'followup' | 'reply' | 'resume' | 'bidCv' | 'shortMail';
const PROMPT_KEYS: readonly PromptKey[] = ['1', '2', '3', '4', 'html', 'website', 'followup', 'reply', 'resume', 'bidCv', 'shortMail'];
const BUILTIN_PROMPTS: Record<PromptKey, string> = {
  '1': DEFAULT_PROMPTS[1],
  '2': DEFAULT_PROMPTS[2],
  '3': DEFAULT_PROMPTS[3],
  '4': DEFAULT_PROMPTS[4],
  html: DEFAULT_HTML_PROMPT,
  website: DEFAULT_WEBSITE_PROMPT,
  followup: DEFAULT_FOLLOWUP_PROMPT,
  reply: DEFAULT_REPLY_PROMPT,
  resume: DEFAULT_RESUME_PROMPT,
  bidCv: DEFAULT_BID_CV_PROMPT,
  shortMail: DEFAULT_SHORT_PROMPT,
};
const PROMPT_TITLES: Record<PromptKey, string> = { '1': STEP_TITLES[1], '2': STEP_TITLES[2], '3': STEP_TITLES[3], '4': STEP_TITLES[4], html: 'HTML email (AI)', website: 'Website design (AI)', followup: 'Follow-up email (AI)', reply: 'Reply to the client (AI)', resume: 'Short email: the resume (AI)', bidCv: 'Short email: the cover letter (AI)', shortMail: 'Short email: the email (AI)' };

/**
 * Where a step's system prompt comes from (the user's names, 2026-12-17):
 * `job` this job's own (the card's ✎), `custom` the user's custom system
 * prompt, `default` the default system prompt an Upwork Admin saved, `builtin`
 * romva's built-in one (the default system prompt while no admin saved one),
 * `missing` none yet: cards 1–3 of a user who fills in their own first (`OWN_FIRST`).
 */
export type PromptSource = 'job' | 'custom' | 'default' | 'builtin' | 'missing';
export interface PromptNow {
  text: string;
  /** The user's custom system prompt (My profile → Prompts). */
  custom: boolean;
  source: PromptSource;
}

/** The saved texts per key ({ "1": "…", "html": "…" }); empty ones left out. */
function savedTexts(value: unknown): Partial<Record<PromptKey, string>> {
  const saved = obj(value);
  const out: Partial<Record<PromptKey, string>> = {};
  for (const key of PROMPT_KEYS) {
    const text = saved[key];
    if (typeof text === 'string' && text.trim()) out[key] = text;
  }
  return out;
}

/** The saved texts of the four steps only (this job's own prompts are steps only). */
function stepTexts(value: unknown): Partial<Record<StepKey, string>> {
  const saved = savedTexts(value);
  return Object.fromEntries((['1', '2', '3', '4'] as const).flatMap((key) => (saved[key] ? [[key, saved[key]]] : [])));
}

/** The default system prompts an Upwork Admin saved; a key missing: romva's built-in. */
async function adminDefaults(): Promise<Partial<Record<PromptKey, string>>> {
  const row = await prisma.serverSettings.findUnique({ where: { id: 1 }, select: { upworkPromptDefaults: true } });
  return savedTexts(row?.upworkPromptDefaults);
}

/** Each default system prompt now: the admins', else romva's built-in. */
const defaultsOf = (admin: Partial<Record<PromptKey, string>>) =>
  Object.fromEntries(PROMPT_KEYS.map((key) => [key, admin[key] ?? BUILTIN_PROMPTS[key]])) as Record<PromptKey, string>;

/**
 * Cards 1–3 (user, 2026-12-22): their default system prompts are written for one account (`proposalDefaults`:
 * its sites, its sign-off). Every other user fills in their own before the first run.
 */
const OWN_FIRST: readonly PromptKey[] = ['1', '2', '3'];
/**
 * The HTML prompts (user, 2026-12-23): only accounts with the HTML Style page (`auth/pages.ts`) see them, and they
 * write their own: the default is never shown to them. An account without the page keeps running on the default
 * (an email set to the AI's HTML before), which it cannot see.
 */
const HTML_PROMPTS: readonly PromptKey[] = ['html', 'website'];

/** The keys this user writes their own prompt for before the first run. */
const ownFirstOf = (defaults: boolean, htmlPage: boolean): readonly PromptKey[] => (defaults ? [] : htmlPage ? [...OWN_FIRST, ...HTML_PROMPTS] : OWN_FIRST);

/**
 * One system prompt for a user: their custom one (an admin's change never touches it), else the default (an admin's,
 * else romva's). A key in `ownFirst` has none until the user fills it in (`missing`, no text).
 */
function promptNow(key: PromptKey, own: Partial<Record<PromptKey, string>>, admin: Partial<Record<PromptKey, string>>, ownFirst: readonly PromptKey[]): PromptNow {
  const custom = own[key];
  const byAdmin = admin[key];
  if (custom) return { text: custom, custom: true, source: 'custom' };
  if (ownFirst.includes(key)) return { text: '', custom: false, source: 'missing' };
  if (byAdmin) return { text: byAdmin, custom: false, source: 'default' };
  return { text: BUILTIN_PROMPTS[key], custom: false, source: 'builtin' };
}

/** Each step's system prompt for a user. */
export function promptsOf(
  settings: { proposalPrompts: Prisma.JsonValue; proposalDefaults: boolean } | null,
  admin: Partial<Record<PromptKey, string>> = {},
): Record<ProposalStep, PromptNow> {
  const own = savedTexts(settings?.proposalPrompts);
  const out = {} as Record<ProposalStep, PromptNow>;
  for (const step of PROPOSAL_STEPS) out[step] = promptNow(String(step) as StepKey, own, admin, ownFirstOf(settings?.proposalDefaults ?? false, false));
  return out;
}

/**
 * The HTML email's system prompt for a user (the HTML Style tab's AI option). `madeWith`: the text an HTML made
 * before is compared with; while the user's own is `missing`, the default it was made with (it is not out of date).
 */
export async function htmlPromptOf(userId: string, key: Exclude<PromptKey, StepKey> = 'html'): Promise<PromptNow & { madeWith: string }> {
  const [row, admin, page] = await Promise.all([settingsOf(userId), adminDefaults(), seesPage(userId, 'htmlStyle')]);
  const now = promptNow(key, savedTexts(row?.proposalPrompts), admin, ownFirstOf(row?.proposalDefaults ?? false, page));
  return { ...now, madeWith: now.source === 'missing' ? defaultsOf(admin)[key] : now.text };
}

/** The user has no HTML prompt of their own yet (2026-12-23): the page opens it (`data.key`). */
export class HtmlPromptMissingError extends AppError {
  constructor(key: 'html' | 'website') {
    super(400, 'PROMPT_MISSING', `Write your own “${PROMPT_TITLES[key]}” prompt first (My profile → Prompts).`, undefined, { key });
  }
}

/**
 * My profile → Prompts: the user's system prompts (the steps' and the HTML email's), the defaults, and whether they
 * may edit those. An account without the HTML Style page gets no HTML prompts; one that writes its own gets no
 * default text for them.
 */
export async function getPrompts(userId: string, canEditDefaults = false) {
  const [row, admin, html] = await Promise.all([settingsOf(userId), adminDefaults(), seesPage(userId, 'htmlStyle')]);
  const own = savedTexts(row?.proposalPrompts);
  const keys = PROMPT_KEYS.filter((key) => html || !HTML_PROMPTS.includes(key));
  const each = <T>(value: (key: PromptKey) => T) => Object.fromEntries(keys.map((key) => [key, value(key)])) as Partial<Record<PromptKey, T>>;
  const defaults = defaultsOf(admin);
  const ownFirst = ownFirstOf(row?.proposalDefaults ?? false, html);
  const unseen = (key: PromptKey) => !canEditDefaults && HTML_PROMPTS.includes(key) && ownFirst.includes(key);
  return {
    prompts: each((key) => promptNow(key, own, admin, ownFirst)),
    /** The default system prompt per key now: the admins', else romva's built-in. */
    defaults: each((key) => (unseen(key) ? '' : defaults[key])),
    /** romva's built-in ones: an admin's Reset goes back to them. */
    builtins: each((key) => (unseen(key) ? '' : BUILTIN_PROMPTS[key])),
    /** The keys whose default system prompt an Upwork Admin saved. */
    adminSaved: each((key) => Boolean(admin[key])),
    titles: each((key) => PROMPT_TITLES[key]),
    /** The keys with no default for this user: they write their own (cards 1–3, 2026-12-22; the HTML ones, 2026-12-23). */
    ownFirst,
    canEditDefaults,
  };
}

/**
 * Saves the user's custom system prompts given; null, empty or the default
 * system prompt itself: back to following the default (an admin's later change
 * reaches it again). A user with no default on cards 1–3 keeps what they save, the default's text too.
 */
export async function savePrompts(userId: string, input: Partial<Record<PromptKey, string | null>>, canEditDefaults = false) {
  const page = await seesPage(userId, 'htmlStyle');
  if (HTML_PROMPTS.some((key) => key in input) && !page) {
    throw new ForbiddenError('HTML Style is not turned on for this account. Ask an admin.');
  }
  const [row, admin] = await Promise.all([settingsOf(userId), adminDefaults()]);
  const defaults = defaultsOf(admin);
  const ownFirst = ownFirstOf(row?.proposalDefaults ?? false, page);
  const next: Record<string, string> = { ...savedTexts(row?.proposalPrompts) };
  for (const key of PROMPT_KEYS) {
    if (!(key in input)) continue;
    const text = input[key]?.trim();
    const follows = !ownFirst.includes(key);
    if (!text || (follows && text === defaults[key].trim())) delete next[key];
    else next[key] = text;
  }
  const data = { proposalPrompts: Object.keys(next).length ? (next as Prisma.InputJsonObject) : Prisma.DbNull };
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return getPrompts(userId, canEditDefaults);
}

/**
 * An Upwork Admin saves the default system prompts given (2026-12-17); null,
 * empty or romva's built-in text: back to romva's built-in. Users with a custom
 * system prompt keep theirs.
 */
export async function saveDefaultPrompts(actor: UpworkActor, input: Partial<Record<PromptKey, string | null>>) {
  if (actor.upwork !== 'admin') throw new ForbiddenError('Only an Upwork Admin can change the default system prompts.');
  const next: Record<string, string> = { ...(await adminDefaults()) };
  for (const key of PROMPT_KEYS) {
    if (!(key in input)) continue;
    const text = input[key]?.trim();
    if (!text || text === BUILTIN_PROMPTS[key]) delete next[key];
    else next[key] = text;
  }
  const data = { upworkPromptDefaults: Object.keys(next).length ? (next as Prisma.InputJsonObject) : Prisma.DbNull };
  await prisma.serverSettings.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
  return getPrompts(actor.id, true);
}

export function portfolioOf(saved: Prisma.JsonValue | null | undefined): PortfolioItem[] {
  if (!Array.isArray(saved)) return [];
  return saved.flatMap((raw): PortfolioItem[] => {
    const row = obj(raw);
    const title = typeof row['title'] === 'string' ? row['title'].trim() : '';
    if (!title) return [];
    const str = (key: string) => (typeof row[key] === 'string' && (row[key] as string).trim() ? (row[key] as string).trim() : null);
    const skills = Array.isArray(row['skills']) ? row['skills'].filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim()) : [];
    const image = str('image');
    return [{ title, link: str('link'), description: str('description'), skills, ...(image ? { image } : {}) }];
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

// ------------------------------------------------------------------ what a step is made from

/** Everything a step reads besides the step before, as it is now. */
interface Ctx {
  /** Each step's system prompt for this job: this job's own, else the user's custom one, else the default. */
  prompts: Record<ProposalStep, PromptNow>;
  portfolio: PortfolioItem[];
  job: LinkRow['job'];
  /** "Use value" on card 1: step 2 gets step 1's value. */
  useLinks: boolean;
  /**
   * What step 2 gets from step 1 ("Past project"): the ticked works' links, one a line, or all of card 1 when the
   * user typed or edited it (2026-12-17); null: nothing (Use value off, or nothing in it).
   */
  reference: string | null;
  /** Card 1 was typed or edited by the user: all of it is the value. */
  referenceAll: boolean;
  /** The same links as read until 2026-12-28 (with the "Why" lines' and "?utm_…"): a step 2 made with them stays up to date. */
  referenceBefore: string | null;
  /** Step 2's "Client info" (2026-12-17). */
  client: { name: string | null; location: string | null };
  /** Step 2's "Bidder" (2026-12-18): the job's bidder, who signs the proposal; and (2026-12-21) their hourly rate. */
  bidder: { name: string | null; country: string | null; rate: string | null };
}

/**
 * Step 2's "Client info" (2026-12-17): the person chosen on the Job tab (else
 * the client's name as read on Upwork), and the client's city and country.
 */
export function clientOf(job: LinkRow['job']): Ctx['client'] {
  const people = peopleOf(job.people);
  const reach = reachOf(people, savedContact(job.contact));
  const name = english(reach.person) ?? english(clientPeople(job, people).name);
  const location = [job.clientCity, job.clientCountry].filter(Boolean).join(', ');
  return { name: name?.trim() || null, location: location || null };
}

async function contextOf(link: { id: string; userId: string; job: LinkRow['job'] }): Promise<Ctx> {
  const [settings, own, first, admin] = await Promise.all([
    settingsOf(link.userId),
    prisma.upworkJobUser.findUnique({
      where: { id: link.id },
      select: { proposalUseLinks: true, proposalPrompts: true, proposalBidderName: true, proposalBidderCountry: true, proposalBidderRate: true },
    }),
    prisma.upworkProposalStep.findUnique({
      where: { jobUserId_step: { jobUserId: link.id, step: 1 } },
      select: { text: true, picks: true, version: true, via: true },
    }),
    adminDefaults(),
  ]);
  const useLinks = own?.proposalUseLinks ?? false;
  const prompts = promptsOf(settings, admin);
  for (const [key, text] of Object.entries(stepTexts(own?.proposalPrompts))) prompts[Number(key) as ProposalStep] = { text, custom: false, source: 'job' };
  // Typed or edited by the user (2026-12-17): all of it goes to step 2, links or not.
  const referenceAll = first?.via === 'hand' && Boolean(first.text?.trim());
  const links = (text: string) => referenceLinksText(referenceLinks(text, picksOf(first)));
  const value = !useLinks || !first?.text ? null : referenceAll ? first.text.trim() : links(referenceText(first.text));
  return {
    prompts,
    portfolio: portfolioOf(settings?.portfolio),
    job: link.job,
    useLinks,
    reference: value || null,
    referenceAll,
    referenceBefore: useLinks && first?.text && !referenceAll ? links(first.text) : null,
    client: clientOf(link.job),
    bidder: {
      name: own?.proposalBidderName ?? null,
      country: own?.proposalBidderCountry ?? null,
      rate: own?.proposalBidderName ? (own.proposalBidderRate ?? null) : null,
    },
  };
}

/** Every part a step can be made from, as it is now; a step's `inputs` holds the ones its run used. */
function currentInputs(step: ProposalStep, ctx: Ctx): Inputs {
  const prompt = (at: ProposalStep) => hashOf(ctx.prompts[at].text);
  const job = hashOf([ctx.job.title, ctx.job.description, ctx.job.skills]);
  switch (step) {
    case 1:
      // From the web, not the portfolio (2026-12-07).
      return { prompt: prompt(1), job };
    case 2:
      // Step 2 reads only the job description, step 1's value (Use value), since 2026-12-17 the client info and since
      // 2026-12-18 the bidder: these, not step 1's version, make it out of date.
      return {
        prompt: prompt(2),
        job,
        reference: hashOf(ctx.reference),
        client: hashOf([ctx.client.name, ctx.client.location]),
        // The rate (2026-12-21) only when there is one: a step 2 made before it stays up to date.
        bidder: hashOf(ctx.bidder.rate ? [ctx.bidder.name, ctx.bidder.country, ctx.bidder.rate] : [ctx.bidder.name, ctx.bidder.country]),
      };
    default:
      // Steps 3 and 4 (2026-12-10): their prompt and the step before's result (its version), nothing else.
      return { prompt: prompt(step) };
  }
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
    // No prompt of their own yet (2026-12-22): a text made on the default before stays good until they fill one in.
    if (ctx.prompts[step].source === 'missing') delete now['prompt'];
    if (step === 2 && ctx.referenceBefore && saved['reference'] === hashOf(ctx.referenceBefore)) delete now['reference'];
    for (const key of Object.keys(saved)) if (key in now && now[key] !== saved[key]) why.push(INPUT_WHY[key] ?? `${key} changed`);
  }
  return why;
}

// ------------------------------------------------------------------ the view

export interface StepView {
  step: ProposalStep;
  title: string;
  text: string | null;
  /** Steps 2–4 (2026-12-17): the proposal's title, the email subject (null: none yet). */
  subject: string | null;
  /** Where this step's system prompt comes from now: this job's own, the user's custom, the default or romva's built-in. */
  promptSource: PromptSource;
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
  /** The step before has no text yet: this one cannot run (steps 3 and 4; step 2 runs without step 1). */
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
  /** Step 1: the links step 2 gets when "Use value" is on (the ticked works'). */
  valueLinks?: ReferenceItem['links'];
  /** Step 1 typed or edited by the user (2026-12-17): with Use value, step 2 gets all of its text, not only links. */
  valueAll?: boolean;
}

export interface ProposalView {
  id: string;
  /** The user's own proposal (false: an Upwork Admin reading another user's: read only). */
  mine: boolean;
  note: string | null;
  runAll: boolean;
  /** Run all sends the email when it ends ("Run all + Apply by email", 2026-12-19). */
  applyAfter: boolean;
  /** Run all ended and its email is being sent now (2026-12-20). */
  applying: boolean;
  /** Run all ended and the AI makes the HTML email before it goes (Run all + Apply by HTML email, 2026-12-21). */
  makingHtml: boolean;
  /** "Use value" on card 1: step 2 gets step 1's `valueLinks` (off: nothing from step 1). */
  useLinks: boolean;
  steps: StepView[];
  /** The CV with the proposal (2026-12-23). */
  cv: CvView;
  /** What Apply sends (PLAN.md §18, 2026-12-29): the full proposal, or the short email with the resume and the cover letter. */
  mailKind: 'full' | 'short';
  /** Which of the resume and the cover letter go out with the short email (2026-12-30): at least one true. */
  shortFiles: { resume: boolean; letter: boolean };
  resume: ResumeView;
  bidCv: BidCvView;
  shortMail: ShortMailView;
  /** Step 4's text, else the last step with text: Copy final. Only the cover letter when screening answers follow it. */
  final: string | null;
  /** The step `final` is from (null: no text yet). */
  finalStep: number | null;
  /** That step's title (the email subject; null: none). */
  finalSubject: string | null;
  /** The bidder this proposal goes out as (null: none chosen). */
  bidder: Bidder | null;
  /** The user's bidders, newest first, with their saved profiles (their own proposal only; [] for another user's). */
  bidders: SavedBidder[];
  /** The screening answers after the cover letter: each pasted in its own box on Upwork. */
  finalAnswers: ScreeningAnswer[];
  /** Why the final text may not be ready ("Step 2 is out of date: your note changed."): Copy final asks first. */
  finalWarnings: string[];
  /** The job's screening questions (null: betaU has not read them yet; []: none). */
  questions: string[] | null;
  portfolioCount: number;
}

/** A run beside the four cards: how it stands. */
interface ExtraView {
  made: boolean;
  status: StepView['status'];
  message: string | null;
  site: string | null;
  via: string | null;
  model: string | null;
  madeAt: string | null;
  startedAt: string | null;
  outOfDate: boolean;
  staleWhy: string[];
  task: StepView['task'];
}

/** The CV card (step 6, `proposal-cv.ts`). */
export interface CvView extends ExtraView {
  /** "CV" ticked: Run all makes it too, and Apply attaches it as a PDF. */
  on: boolean;
  /** The bidder's template (null: none uploaded, or no bidder); the facts only for the proposal's own user. */
  template: { fileName: string; savedAt: string; facts: string } | null;
  /** The bidder's facts, also without a template (null: none saved, or another user's proposal). */
  facts: string | null;
  /** "Acian CV.pdf" (null: not made). */
  fileName: string | null;
}

/** The short email's cover letter (step 8, `bid-cv.ts`). */
export interface BidCvView extends ExtraView {
  cv: BidCv | null;
}

/** The short email's resume (step 10). */
export interface ResumeView extends ExtraView {
  cv: Resume | null;
}

/** The short email (step 9). */
export interface ShortMailView extends ExtraView {
  text: string | null;
  /** "Application for …" (romva's, from the job post), or as typed. */
  subject: string;
  words: number;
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
  if (changed) await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: false, proposalApplyAfter: null } });
  return changed;
}

async function stepRows(jobUserId: string): Promise<StepRow[]> {
  const rows = await prisma.upworkProposalStep.findMany({ where: { jobUserId }, orderBy: { step: 'asc' } });
  // Card 1's list, also one made before 2026-12-28: names and links only. The user's own text stays as typed.
  return rows.map((row) => (row.step === 1 && row.text && row.via !== 'hand' ? { ...row, text: referenceText(row.text) } : row));
}

const byStep = (rows: StepRow[]) => new Map(rows.map((row) => [row.step, row]));

/** The step needs a run: no text, out of date (the step before, or what it was made from), or it failed. */
function needsRun(row: StepRow | undefined, before: StepRow | undefined, step: ProposalStep, ctx: Ctx): boolean {
  if (!row?.text) return true;
  if (row.status === 'failed') return true;
  return whyOutOfDate(step, row, before, ctx).length > 0;
}

/**
 * Run all's need (2026-12-17): card 1 runs only with reference work (Use value
 * on) and only while it has no text: made by the AI or typed by the user, it is
 * never made again by Run all, even when out of date. The other steps as always.
 */
function runAllNeeds(row: StepRow | undefined, before: StepRow | undefined, step: ProposalStep, ctx: Ctx): boolean {
  if (step === 1) return ctx.useLinks && !row?.text;
  return needsRun(row, before, step, ctx);
}

/** The first step Run all would run (none: every step is done and up to date). */
const nextToRun = (rows: Map<number, StepRow>, ctx: Ctx) =>
  PROPOSAL_STEPS.find((step) => runAllNeeds(rows.get(step), rows.get(step - 1), step, ctx));

/** The kinds of the free check that must not reach the client. */
const RED_KINDS = ['contact', 'length', 'placeholder'];

/** Why the final text may not be the one to send: Copy final asks first. */
function finalWarnings(steps: StepView[], last: StepView | undefined, answers: ScreeningAnswer[], questions: string[] | null): string[] {
  if (!last) return [];
  const out: string[] = [];
  if (steps.some((step) => RUNNING.includes(step.status))) out.push('A step is running: the text may still change.');
  if (last.step < 4) out.push(`Step 4 (${STEP_TITLES[4]}) has not run: this is step ${last.step}’s text.`);
  for (const step of steps) {
    // Card 1 is never made again by Run all (2026-12-17): its own "Out of date" stays on the card, not here.
    if (step.step > 1 && step.step <= last.step && step.text && step.outOfDate) out.push(`Step ${step.step} is out of date: ${step.staleWhy.join(', ')}.`);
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

/** The proposal as the page shows it (`proposal-mail.ts` reads the final letter and title from it). */
export const proposalView = (link: LinkRow, actorId: string) => view(link, actorId);

async function view(link: LinkRow, actorId: string): Promise<ProposalView> {
  let rows = await stepRows(link.id);
  if (await expireStale(link, rows)) rows = await stepRows(link.id);
  const fresh = await prisma.upworkJobUser.findUniqueOrThrow({
    where: { id: link.id },
    select: {
      proposalNote: true,
      proposalRunAll: true,
      proposalApplyAfter: true,
      proposalCv: true,
      proposalMailKind: true,
      proposalSendResume: true,
      proposalSendLetter: true,
      userId: true,
      proposalBidderName: true,
      proposalBidderCountry: true,
      proposalBidderAddress: true,
      proposalBidderRate: true,
      proposalBidderWhatsapp: true,
    },
  });
  const ctx = await contextOf({ id: link.id, userId: fresh.userId, job: link.job });
  const mine = fresh.userId === actorId;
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
      subject: step > 1 ? (row?.subject ?? null) : null,
      promptSource: ctx.prompts[step].source,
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
      blocked: step > 2 && !before?.text,
      undo: historyOf(row?.history).length,
      task: task ? { id: task.id, site: task.site, auto: task.auto } : null,
      check: step > 1 && row?.text ? proposalCheck(row.text) : null,
      ...(step === 1 ? referenceView(row) : {}),
    };
  });
  const last = [...steps].reverse().find((step) => step.text);
  const parts = last?.text ? (last.step > 1 ? splitProposal(last.text) : { letter: last.text, answers: [] }) : null;
  const questions = questionsOf(link.job.screeningQuestions);
  const bidders = mine ? biddersOf((await settingsOf(fresh.userId))?.proposalBidders) : [];
  const cvRow = map.get(CV_STEP);
  const [cvTemplate, cvFacts] = await Promise.all([cvTemplateOf(fresh.userId, fresh.proposalBidderName), cvFactsOf(fresh.userId, fresh.proposalBidderName)]);
  const cvName = cvBuildFrom(cvRow)?.name;
  const extraView = (row: StepRow | undefined, why: string[]): ExtraView => {
    const task = row?.taskId ? tasks.find((t) => t.id === row.taskId) : undefined;
    return {
      made: Boolean(row?.text),
      status: (row?.status ?? 'idle') as StepView['status'],
      message: row?.message ?? null,
      site: row?.site ?? null,
      via: row?.via ?? null,
      model: row?.model ?? null,
      madeAt: row?.madeAt?.toISOString() ?? null,
      startedAt: row?.startedAt?.toISOString() ?? null,
      outOfDate: why.length > 0,
      staleWhy: why,
      task: task ? { id: task.id, site: task.site, auto: task.auto } : null,
    };
  };
  const resumeRow = map.get(RESUME_STEP);
  const bidRow = map.get(BID_CV_STEP);
  const shortRow = map.get(SHORT_STEP);
  const shortFrom = resumeRow || bidRow || shortRow ? await shortSource(link, rows) : null;
  const cv: CvView = {
    on: fresh.proposalCv,
    template: cvTemplate ? { fileName: cvTemplate.fileName, savedAt: cvTemplate.updatedAt.toISOString(), facts: mine ? cvTemplate.facts : '' } : null,
    facts: mine ? (cvFacts?.facts ?? null) : null,
    fileName: cvName ? cvFileName(cvName, 'pdf') : null,
    ...extraView(cvRow, whyCvOld(cvRow, cvTemplate, link.job)),
  };
  return {
    id: link.id,
    mine,
    note: fresh.proposalNote,
    // Run all is on until its email went too (2026-12-20: the page stopped looking before it was sent).
    runAll: fresh.proposalRunAll || Boolean(fresh.proposalApplyAfter),
    applyAfter: Boolean(fresh.proposalApplyAfter),
    applying: !fresh.proposalRunAll && Boolean(fresh.proposalApplyAfter),
    makingHtml: !fresh.proposalRunAll && Boolean(fresh.proposalApplyAfter) && rows.some((row) => row.step === HTML_STEP && RUNNING.includes(row.status)),
    useLinks: ctx.useLinks,
    steps,
    cv,
    mailKind: mailKindOf(fresh),
    shortFiles: { resume: fresh.proposalSendResume, letter: fresh.proposalSendLetter },
    resume: { ...extraView(resumeRow, whyShortOld(RESUME_STEP, resumeRow, shortFrom)), cv: parseResume(resumeRow?.text) },
    bidCv: { ...extraView(bidRow, whyShortOld(BID_CV_STEP, bidRow, shortFrom)), cv: parseBidCv(bidRow?.text) },
    shortMail: {
      ...extraView(shortRow, whyShortOld(SHORT_STEP, shortRow, shortFrom)),
      text: shortRow?.text ?? null,
      subject: shortRow?.subject ?? applicationTitle(link.job.title),
      words: wordCount(shortRow?.text ?? ''),
    },
    final: parts?.letter ?? null,
    finalStep: last?.step ?? null,
    finalSubject: last?.subject ?? null,
    bidder: fresh.proposalBidderName
      ? {
          name: fresh.proposalBidderName,
          country: fresh.proposalBidderCountry,
          address: fresh.proposalBidderAddress,
          rate: fresh.proposalBidderRate,
          whatsapp: fresh.proposalBidderWhatsapp,
        }
      : null,
    bidders,
    finalAnswers: parts?.answers ?? [],
    finalWarnings: finalWarnings(steps, last, parts?.answers ?? [], questions),
    questions,
    portfolioCount: ctx.portfolio.length,
  };
}

export async function getProposal(actor: UpworkActor, id: string): Promise<ProposalView> {
  return view(await findOwned(actor, id), actor.id);
}

/** The user's own copy only: an Upwork Admin reads another user's proposal, never changes it. */
export async function ownLink(actor: UpworkActor, id: string): Promise<LinkRow> {
  const link = await findOwned(actor, id);
  if (link.userId !== actor.id) throw new ForbiddenError('This is another user’s proposal: you can read it, not change it.');
  return link;
}

/** The works ticked on card 1, for its text as it is now; null: never chosen (the first counts); []: the user unticked all (no reference work). */
function picksOf(row: Pick<StepRow, 'picks' | 'version'> | null | undefined): number[] | null {
  const saved = obj(row?.picks);
  if (!row || saved['version'] !== row.version || !Array.isArray(saved['items'])) return null;
  return saved['items'].filter((n): n is number => Number.isInteger(n));
}

function referenceView(row: StepRow | undefined): Pick<StepView, 'items' | 'picked' | 'valueLinks' | 'valueAll'> {
  const items = referenceItems(row?.text);
  const picks = picksOf(row);
  // Typed or edited by the user (2026-12-17): all of it is the value, so there is nothing to tick.
  const valueAll = row?.via === 'hand' && Boolean(row.text?.trim());
  return { items: valueAll ? [] : items, picked: pickedNumbers(items, picks), valueLinks: referenceLinks(row?.text, picks), valueAll };
}

// ------------------------------------------------------------------ the bidder (2026-12-17)

/**
 * The bidder on this job's Proposal tab: kept on the job, and put first in the
 * user's list (the profile's last one; a used name brings its country and address back; a saved profile is not changed).
 * No name: the job has no bidder. `address` or `rate` left out: the job keeps the one it has. `whatsapp` left out: the
 * same, but another bidder starts without one (null: Run all's pop-up offers theirs, so no number goes out unseen);
 * empty: taken out on this job.
 */
export async function saveBidder(
  actor: UpworkActor,
  id: string,
  input: { name: string | null; country: string | null; address?: string | null; rate?: string | null; whatsapp?: string | null },
): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  const name = input.name?.trim().slice(0, 80) || null;
  const country = name ? input.country?.trim().slice(0, 60) || null : null;
  const typed = input.address === undefined ? link.proposalBidderAddress : input.address;
  const address = name ? typed?.trim().slice(0, 300) || null : null;
  const rate = name ? rateOf(input.rate === undefined ? link.proposalBidderRate : input.rate) : null;
  let whatsapp: string | null = null;
  if (name && input.whatsapp !== undefined) whatsapp = input.whatsapp?.trim() === '' ? '' : phoneOf(input.whatsapp, 'WhatsApp');
  else if (name) whatsapp = sameBidder(name, link.proposalBidderName ?? '') ? link.proposalBidderWhatsapp : null;
  await prisma.upworkJobUser.update({
    where: { id: link.id },
    data: { proposalBidderName: name, proposalBidderCountry: country, proposalBidderAddress: address, proposalBidderRate: rate, proposalBidderWhatsapp: whatsapp },
  });
  if (name) {
    await bidderUsed(link.userId, { name, country, address, rate, whatsapp });
  }
  return view(link, actor.id);
}

// ------------------------------------------------------------------ this job's own system prompts (the card's ✎)

/** Each step's system prompt for this job, and where it comes from (the card's ✎ pop-up). */
export async function getJobPrompts(actor: UpworkActor, id: string) {
  const link = await findOwned(actor, id);
  const ctx = await contextOf(link);
  return { prompts: ctx.prompts, titles: STEP_TITLES };
}

/**
 * Saves this job's own system prompt for one step (2026-12-17): only this job
 * uses it. Null, empty or the user's own system prompt itself: this job follows
 * the user's system prompt again ("Back to my system prompt").
 */
export async function saveJobPrompt(actor: UpworkActor, id: string, step: ProposalStep, text: string | null): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  const [own, settings, admin] = await Promise.all([
    prisma.upworkJobUser.findUniqueOrThrow({ where: { id: link.id }, select: { proposalPrompts: true } }),
    settingsOf(link.userId),
    adminDefaults(),
  ]);
  const key = String(step) as StepKey;
  const next: Record<string, string> = { ...stepTexts(own.proposalPrompts) };
  const value = text?.trim();
  if (!value || value === promptsOf(settings, admin)[step].text.trim()) delete next[key];
  else next[key] = value;
  const data = { proposalPrompts: Object.keys(next).length ? (next as Prisma.InputJsonObject) : Prisma.DbNull };
  await prisma.upworkJobUser.update({ where: { id: link.id }, data });
  return view(link, actor.id);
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

function questionFor(step: ProposalStep, rows: Map<number, StepRow>, ctx: Ctx): string {
  const data: StepData = { job: jobOf(ctx.job) };
  // Step 2 (the user's template, 2026-12-17): the job description, the client info, the bidder (2026-12-18), and card
  // 1's value when Use value is on.
  if (step === 2) {
    data.reference = ctx.reference;
    data.client = ctx.client;
    data.bidder = ctx.bidder;
  }
  // Steps 3 and 4 (2026-12-10): the step before's result, and its title (2026-12-17).
  if (step >= 3) {
    data.before = rows.get(step - 1)?.text ?? null;
    data.beforeSubject = rows.get(step - 1)?.subject ?? null;
  }
  return proposalQuestion(step, ctx.prompts[step].text, data);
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
/** Cards the user must fill in the prompt of first; the page asks for them and runs again (`data.steps`). */
class PromptMissingError extends AppError {
  constructor(steps: ProposalStep[]) {
    const cards = steps.length === 1 ? `card ${steps[0]}` : `cards ${steps.slice(0, -1).join(', ')} and ${steps.at(-1)}`;
    super(400, 'PROMPT_MISSING', `Fill in your prompt for ${cards} first (My profile → Prompts).`, undefined, { steps });
  }
}

/** One run's choice from the page: another AI, the window or a key (`RouteInput`). */
export type StepInput = RouteInput;

async function startStep(link: LinkRow, step: ProposalStep, given: StepInput, auto: boolean): Promise<{ task: ProposalStarted['task']; done: Promise<void> }> {
  const rows = byStep(await stepRows(link.id));
  const row = rows.get(step);
  const before = step > 1 ? rows.get(step - 1) : undefined;
  if (row && RUNNING.includes(row.status)) throw new ConflictError(`Step ${step} is running. Wait for it, or press Stop.`);
  // Step 2 reads only the job and card 1's links (2026-12-12): it runs without step 1, with no reference work.
  if (step > 2 && !before?.text) throw new BadRequestError(`Run step ${step - 1} first.`);
  if (before && RUNNING.includes(before.status)) throw new ConflictError(`Step ${step - 1} is running: this one starts from its text.`);

  const ctx = await contextOf(link);
  if (ctx.prompts[step].source === 'missing') throw new PromptMissingError([step]);
  const route = await routeFor(link.userId, stepMethod(step), { site: given.site, via: given.via, keyId: given.keyId });
  if (!route) throw new BadRequestError('No AI is set for this step on My profile.');
  if (route.via === 'api' && !route.key) throw new BadRequestError(`No ${AI_NAMES[route.site]} API key to use. Save one on My profile → Keys, or use the window.`);

  const question = questionFor(step, rows, ctx);
  const runId = randomUUID();
  const basedOn = before?.version ?? null;
  const running = {
    status: route.via === 'api' ? 'working' : 'waiting',
    message: route.fellBack === 'cap' ? 'The key reached its monthly cap: asked in the window.' : route.fellBack === 'gone' ? 'The key is gone: asked in the window.' : null,
    taskId: runId,
    runBasedOn: basedOn,
    runInputs: currentInputs(step, ctx) as Prisma.InputJsonObject,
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

/** Step 5 (2026-12-17): the HTML email of the HTML Style tab's AI option, kept as a row like the steps' (no card). */
export const HTML_STEP = 5;

/**
 * What a run's answer holds: the step's text, (step 5) the HTML, (step 6) the CV's JSON, looked at against the
 * template the run began with, or (steps 8 to 10) the short email's cover letter, the email and the resume, against the bidder's facts. None: "", with what to say when it is asked once more (`again`), and why it failed.
 */
async function resultOf(jobUserId: string, step: number, answer: string): Promise<{ text: string; again?: string; failed?: string }> {
  if (step === HTML_STEP) return { text: htmlStepResult(answer) };
  if (isShortStep(step)) {
    const link = await prisma.upworkJobUser.findUnique({ where: { id: jobUserId }, include: linkInclude });
    const source = link ? await shortSource(link as LinkRow) : null;
    if (!source?.facts) return { text: '', failed: NO_FACTS };
    const { text, problems } = (step === RESUME_STEP ? readResume : step === BID_CV_STEP ? readBidCv : readShortMail)(answer, source);
    return text ? { text } : { text, again: shortAgain(step, problems), failed: shortFailed(step, problems) };
  }
  if (step !== CV_STEP) return { text: proposalResult(answer) };
  const row = await prisma.upworkProposalStep.findUnique({ where: { jobUserId_step: { jobUserId, step } }, select: { runInputs: true } });
  const sha256 = inputsOf(row?.runInputs)?.['template'];
  // Stopped meanwhile: `endStep` takes nothing of it.
  if (!sha256) return { text: '' };
  const { text, problems } = await readCvAnswer(answer, sha256);
  return text ? { text } : { text, again: cvAgain(problems), failed: cvFailed(problems) };
}

async function runOnKey(link: LinkRow, step: number, route: Route & { key: NonNullable<Route['key']> }, runId: string, question: string): Promise<void> {
  const { site, level, api } = route;
  // Step 1 searches the web for reference solutions; steps 2–4 (and the HTML) only write: no web search (cheaper, faster).
  // Step 1 finds reference products; the resume (2026-12-30) looks for 3 similar companies to find its wording, never printed.
  const options = { webSearch: step === 1 || step === RESUME_STEP };
  try {
    // The route's key, else (no credits, too many requests, refused) its owner's next ones.
    const { text, failed } = await onRouteKeys(route, link.userId, async (key) => {
      const first: Turn[] = [{ role: 'user', text: question }];
      let answer = await askWithWebSearch(site, key.key, first, level, api, options);
      let read = await resultOf(link.id, step, answer);
      if (!read.text) {
        const again: Turn[] = [...first, { role: 'assistant', text: answer }, { role: 'user', text: read.again ?? AGAIN_QUESTION }];
        answer = await askWithWebSearch(site, key.key, again, level, api, options);
        read = await resultOf(link.id, step, answer);
      }
      return read;
    });
    afterUse(route.key, AI_KEY_SERVICE[site], link.userId);
    await reportWorks(link.userId, site);
    if (!text) {
      await endStep(link.id, step, runId, { failed: failed ?? `${AI_NAMES[site]} gave no ${step === HTML_STEP ? 'HTML' : 'proposal text'}. Try again.` });
      return;
    }
    const saved = await endStep(link.id, step, runId, { text, site, via: 'api', model: api.model });
    if (saved && step !== HTML_STEP) await continueRunAll(link.id, { wait: true });
    if (saved && step === HTML_STEP) await afterHtml(link.id);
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
      await tx.upworkJobUser.update({ where: { id: jobUserId }, data: { proposalRunAll: false, proposalApplyAfter: null } });
      return false;
    }
    const used = inputsOf(row.runInputs);
    // Steps 2–4 (2026-12-17): the title on the answer's first line goes to its own box; without one, steps 3 and 4
    // keep the step before's title, and step 2 keeps its own.
    let text = outcome.text;
    let subject = row.subject;
    const letterStep = step >= 2 && step <= 4;
    if (letterStep) {
      const parts = splitTitle(outcome.text);
      text = parts.text;
      subject = parts.subject ?? subject;
      if (!parts.subject && step >= 3) {
        const before = await tx.upworkProposalStep.findUnique({ where: { jobUserId_step: { jobUserId, step: step - 1 } }, select: { subject: true } });
        subject = before?.subject ?? subject;
      }
      if (!text.trim()) {
        await tx.upworkProposalStep.update({
          where: { id: row.id },
          data: { status: 'failed', message: 'The AI gave a title but no proposal text. Try again.', taskId: null, runBasedOn: null, runInputs: Prisma.DbNull },
        });
        await tx.upworkJobUser.update({ where: { id: jobUserId }, data: { proposalRunAll: false, proposalApplyAfter: null } });
        return false;
      }
    }
    // Steps 2–4 (2026-12-18): signed with the job's bidder now; the client's name is never taken for theirs.
    const signed = letterStep || step === SHORT_STEP;
    const owner = signed ? await tx.upworkJobUser.findUnique({ where: { id: jobUserId }, select: { proposalBidderName: true, job: true } }) : null;
    await tx.upworkProposalStep.update({
      where: { id: row.id },
      data: {
        // Steps 2–4: the proposal ends with a sign-off ("Best Regards" when the AI left it out) and the bidder's name.
        text: signed ? withSignOff(text, { bidder: owner?.proposalBidderName, client: owner ? clientOf(owner.job).name : null }) : text,
        // The short email keeps the title typed on its card (none: "Application for …").
        subject: signed ? subject : null,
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
    return true;
  });
}

/**
 * Run all: the next step that needs a run, after one ended well; none left:
 * Run all is done. `wait`: also until a run on a key has ended (a key's run
 * goes on in its own chain; betaU's answer only starts the next).
 */
async function continueRunAll(jobUserId: string, { wait }: { wait: boolean }): Promise<void> {
  const link = await prisma.upworkJobUser.findUnique({ where: { id: jobUserId }, select: { id: true, proposalRunAll: true, proposalApplyAfter: true } });
  if (!link?.proposalRunAll) return;
  const full = await prisma.upworkJobUser.findUniqueOrThrow({ where: { id: jobUserId }, include: linkInclude });
  const rows = byStep(await stepRows(jobUserId));
  const next = nextToRun(rows, await contextOf(full as LinkRow));
  if (!next) {
    if (await runAllExtras(full as LinkRow, { wait })) return;
    // Taken once (two answers at once never send twice); "Apply after" is kept until the email went, so the page
    // keeps looking and shows it sent (2026-12-20).
    const { count } = await prisma.upworkJobUser.updateMany({ where: { id: jobUserId, proposalRunAll: true }, data: { proposalRunAll: false } });
    if (!count) return;
    // "Run all + Apply by email" (2026-12-19): the email goes out now (the AI's HTML first, 2026-12-21).
    if (link.proposalApplyAfter) await applyNow(jobUserId, link.proposalApplyAfter);
    return;
  }
  try {
    const started = await startStep(full as LinkRow, next, {}, true);
    if (wait) await started.done;
  } catch (error) {
    // It could not start (no AI, no key…): Run all stops, and the step is failed with why, so it
    // does not look done. A step that runs now (started by hand meanwhile) is left as it is.
    const message = error instanceof Error ? error.message : 'Run all could not go on.';
    await prisma.upworkJobUser.update({ where: { id: jobUserId }, data: { proposalRunAll: false, proposalApplyAfter: null } });
    const row = rows.get(next);
    if (!row) await prisma.upworkProposalStep.create({ data: { jobUserId, step: next, status: 'failed', message } }).catch(() => undefined);
    else await prisma.upworkProposalStep.updateMany({ where: { id: row.id, status: { notIn: RUNNING } }, data: { status: 'failed', message } });
  }
}

/**
 * Run all's runs after the last card: the CV when "CV" is ticked (2026-12-23), or the resume, the cover letter and
 * the short email (PLAN.md §18), each when there is none, or an old one. True: one runs now (or could not start, which stops
 * Run all), and Run all goes on when it is made.
 */
async function runAllExtras(link: LinkRow, { wait }: { wait: boolean }): Promise<boolean> {
  const next = await extraNeed(link);
  if (!next) return false;
  if (next.running) return true;
  try {
    const started = await startExtra(link, next.step, {}, true);
    if (wait) await started.done;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'It could not be started.';
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: false, proposalApplyAfter: null } });
    await prisma.upworkProposalStep.upsert({
      where: { jobUserId_step: { jobUserId: link.id, step: next.step } },
      create: { jobUserId: link.id, step: next.step, status: 'failed', message },
      update: { status: 'failed', message },
    });
  }
  return true;
}

/** The first run after the cards that Run all must make (null: none left). */
async function extraNeed(link: LinkRow): Promise<{ step: typeof CV_STEP | ShortStep; running: boolean } | null> {
  const own = await prisma.upworkJobUser.findUnique({ where: { id: link.id }, select: { proposalMailKind: true } });
  if (!own) return null;
  if (mailKindOf(own) === 'full') {
    const need = await cvNeed(link);
    return need === 'no' ? null : { step: CV_STEP, running: need === 'running' };
  }
  const rows = await stepRows(link.id);
  const source = await shortSource(link, rows);
  for (const step of SHORT_STEPS) {
    if (step === RESUME_STEP && !source.send.resume) continue;
    if (step === BID_CV_STEP && !source.send.letter) continue;
    const row = rows.find((one) => one.step === step);
    if (row && RUNNING.includes(row.status)) return { step, running: true };
    if (!row?.text || row.status === 'failed' || whyShortOld(step, row, source).length) return { step, running: false };
  }
  return null;
}

const startExtra = (link: LinkRow, step: typeof CV_STEP | ShortStep, given: StepInput, auto: boolean) =>
  step === CV_STEP ? startCv(link, given, auto) : startShort(link, step, given, auto);

/**
 * Run all's email: sent now. With the AI making the HTML (Run all + Apply by HTML email, 2026-12-21) and no HTML
 * made yet, or an old one: the AI makes it first, and "Apply after" is kept until it is done (`afterHtml`).
 * `htmlDone`: the HTML was just made, so it is never asked for again (sent, or not with why).
 */
async function applyNow(jobUserId: string, mailboxId: string, htmlDone = false): Promise<void> {
  let waiting = false;
  try {
    waiting = await (await import('./proposal-mail.js')).applyAfterRunAll(jobUserId, mailboxId, { makeHtml: !htmlDone });
  } finally {
    if (!waiting) await prisma.upworkJobUser.updateMany({ where: { id: jobUserId, proposalRunAll: false }, data: { proposalApplyAfter: null } });
  }
}

/** The HTML email (step 5) was made: Run all's email that waited for it goes now. */
async function afterHtml(jobUserId: string): Promise<void> {
  const link = await prisma.upworkJobUser.findUnique({ where: { id: jobUserId }, select: { proposalRunAll: true, proposalApplyAfter: true } });
  if (!link?.proposalApplyAfter || link.proposalRunAll) return;
  await applyNow(jobUserId, link.proposalApplyAfter, true);
}

/** On start: an email Run all was sending when the server stopped is no longer waited for. */
export async function clearStuckApplies(): Promise<void> {
  await prisma.upworkJobUser.updateMany({ where: { proposalRunAll: false, proposalApplyAfter: { not: null } }, data: { proposalApplyAfter: null } });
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

/**
 * Run all: every step that is empty, out of date or failed, in order. The first is handed to betaU by the page.
 * With reference work (the default, 2026-12-17) Use value turns on and card 1 runs only while it is empty;
 * without, Use value turns off and card 1 never runs (step 2 gets no "Past project").
 * `short` (PLAN.md §18, 2026-12-29): after the last card, the resume, the cover letter and the short email, which Apply sends.
 */
export async function runAll(actor: UpworkActor, id: string, reference = true, applyFrom: string | null = null, short = false): Promise<ProposalStarted> {
  const link = await ownLink(actor, id);
  await expireStale(link, await stepRows(link.id));
  // Every prompt Run all needs is asked for at once, before anything changes (2026-12-22): from the first card with
  // no good text on (the ones after it run again too).
  const had = byStep(await stepRows(link.id));
  const now = { ...(await contextOf(link)), useLinks: reference };
  const from = nextToRun(had, now);
  const missing = PROPOSAL_STEPS.filter((step) => from !== undefined && step >= from && now.prompts[step].source === 'missing');
  if (missing.length) throw new PromptMissingError(missing);
  // Its email with the AI's HTML needs that prompt at the end: said now, not after four cards.
  if (applyFrom && link.proposalHtmlBy && !short) {
    const key = link.proposalHtmlBy === 'ai' ? 'html' : 'website';
    if ((await htmlPromptOf(link.userId, key)).source === 'missing') throw new HtmlPromptMissingError(key);
  }
  if (short) {
    if (!link.proposalBidderName?.trim()) throw new BadRequestError('Choose the bidder first: the resume is theirs.');
    if (!(await cvFactsOf(link.userId, link.proposalBidderName))) throw new BadRequestError(NO_FACTS);
    if (applyFrom) await refuseCvInBrowser(link.userId, applyFrom, true);
  } else if (link.proposalCv) {
    if (!(await cvTemplateOf(link.userId, link.proposalBidderName))) throw new BadRequestError(NO_TEMPLATE);
    if (applyFrom) await refuseCvInBrowser(link.userId, applyFrom);
  }
  // "Run all + Apply by email" (2026-12-19): the mailbox the email goes out from when Run all ends.
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalUseLinks: reference, proposalApplyAfter: applyFrom, proposalMailKind: short ? 'short' : null } });
  const rows = byStep(await stepRows(link.id));
  if (PROPOSAL_STEPS.some((step) => RUNNING.includes(rows.get(step)?.status ?? ''))) {
    // A step runs now: Run all goes on after it.
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: true } });
    return { view: await view(link, actor.id), task: null, done: Promise.resolve() };
  }
  const next = nextToRun(rows, await contextOf(link));
  const extra = next ? null : await extraNeed(link);
  if (extra) {
    // Every step is done: only the CV (or the short email and its two files) is left (the page hands a window's task to betaU).
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: true } });
    if (extra.running) return { view: await view(link, actor.id), task: null, done: Promise.resolve() };
    try {
      const started = await startExtra(link, extra.step, {}, false);
      return { view: await view(link, actor.id), ...started };
    } catch (error) {
      await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: false, proposalApplyAfter: null } });
      throw error;
    }
  }
  if (!next && applyFrom) {
    // Nothing to run: the email goes out now (the AI's HTML first, 2026-12-21).
    await applyNow(link.id, applyFrom);
    return { view: await view(link, actor.id), task: null, done: Promise.resolve() };
  }
  if (!next) throw new BadRequestError('Every step is done and up to date.');
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: true } });
  try {
    const started = await startStep(link, next, {}, false);
    return { view: await view(link, actor.id), ...started };
  } catch (error) {
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: false, proposalApplyAfter: null } });
    throw error;
  }
}

/** Stop: Run all ends, and the steps running now are stopped (their answers, if they come, change nothing). */
export async function stopProposal(actor: UpworkActor, id: string): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalRunAll: false, proposalApplyAfter: null } });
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

/**
 * The user's own edit: the next steps use it (and are out of date). Steps 2–4 may change their title too
 * (`subject`; left out: it stays). Card 1 typed or edited (2026-12-17): all of it is step 2's value, and Use
 * value turns on by itself.
 */
export async function saveStepText(actor: UpworkActor, id: string, step: ProposalStep, text: string, subject?: string | null): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  const rows = byStep(await stepRows(link.id));
  const row = rows.get(step);
  if (row && RUNNING.includes(row.status)) throw new ConflictError(`Step ${step} is running. Wait for it, or press Stop.`);
  const value = text.replace(/\r\n?/g, '\n');
  const title = step === 1 ? null : subject === undefined ? (row?.subject ?? null) : subject?.trim().slice(0, 200) || null;
  if ((row?.text ?? '') === value && (row?.subject ?? null) === title) return view(link, actor.id);
  const before = step > 1 ? rows.get(step - 1) : undefined;
  const data = {
    text: value.trim() ? value : null,
    subject: title,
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
  if (step === 1 && value.trim()) await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalUseLinks: true } });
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
      // A text kept before titles existed keeps the title there is now.
      subject: last.subject !== undefined ? last.subject : row.subject,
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
 * Step 1: ticks the solutions step 2 takes ideas from (none, one or two; none:
 * step 2 writes without reference work, 2026-12-12). It is a change of step 1
 * for the steps after it: step 2 made before is out of date.
 */
export async function savePicks(actor: UpworkActor, id: string, picks: number[]): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  const row = byStep(await stepRows(link.id)).get(1);
  if (row && RUNNING.includes(row.status)) throw new ConflictError('Step 1 is running. Wait for it, or press Stop.');
  const items = referenceItems(row?.text);
  if (!row || !items.length) throw new BadRequestError('Step 1 has no list of solutions to pick from.');
  if (picks.some((n) => !items.some((item) => item.n === n))) throw new BadRequestError('There is no such solution in step 1’s list.');
  const chosen = [...new Set(picks)].sort((a, b) => a - b);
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

// ------------------------------------------------------------------ step 5: the HTML email (the HTML Style tab's AI option)

/** The HTML email's row (step 5), runs that never ended failed first; null: never made. */
export async function htmlRowOf(link: LinkRow): Promise<StepRow | null> {
  const rows = await stepRows(link.id);
  const changed = await expireStale(link, rows);
  if (changed) return prisma.upworkProposalStep.findUnique({ where: { jobUserId_step: { jobUserId: link.id, step: HTML_STEP } } });
  return rows.find((row) => row.step === HTML_STEP) ?? null;
}

/**
 * Starts the HTML email's run (step 5, 2026-12-17) in betaU's window (a `proposal` task with step 5) or on a key,
 * with the question and what it is made from (`inputs`: another value later means "Out of date"), both from
 * `proposal-mail.ts`. Its AI is the "Proposal · HTML email" method. `auto` (Run all + Apply by HTML email,
 * 2026-12-21): no page hands the window's task to betaU, betaU takes it by itself.
 */
export const startHtmlRun = (link: LinkRow, question: string, inputs: Record<string, string>, given: StepInput, auto = false) =>
  startExtraRun(link, { step: HTML_STEP, method: 'proposalHtml', name: 'The HTML email' }, question, inputs, given, auto);

/** One run beside the four steps (the HTML email, the CV): marked running, then asked in betaU's window or on a key. */
async function startExtraRun(
  link: LinkRow,
  what: { step: number; method: Method; name: string },
  question: string,
  inputs: Record<string, string>,
  given: StepInput,
  auto = false,
): Promise<{ task: ProposalStarted['task']; done: Promise<void> }> {
  const row = await prisma.upworkProposalStep.findUnique({ where: { jobUserId_step: { jobUserId: link.id, step: what.step } } });
  if (row && RUNNING.includes(row.status)) throw new ConflictError(`${what.name} is being made. Wait for it, or press Stop on the Proposal tab.`);
  const route = await routeFor(link.userId, what.method, { site: given.site, via: given.via, keyId: given.keyId });
  if (!route) throw new BadRequestError(`No AI is set for “${METHOD_NAMES[what.method]}” on My profile.`);
  if (route.via === 'api' && !route.key) throw new BadRequestError(`No ${AI_NAMES[route.site]} API key to use. Save one on My profile → Keys, or use the window.`);
  const runId = randomUUID();
  const running = {
    status: route.via === 'api' ? 'working' : 'waiting',
    message: route.fellBack === 'cap' ? 'The key reached its monthly cap: asked in the window.' : route.fellBack === 'gone' ? 'The key is gone: asked in the window.' : null,
    taskId: runId,
    runBasedOn: null,
    runInputs: inputs as Prisma.InputJsonObject,
    startedAt: new Date(),
  };
  if (row) {
    const { count } = await prisma.upworkProposalStep.updateMany({ where: { id: row.id, status: { notIn: RUNNING } }, data: running });
    if (!count) throw new ConflictError(`${what.name} is being made.`);
  } else {
    try {
      await prisma.upworkProposalStep.create({ data: { jobUserId: link.id, step: what.step, ...running } });
    } catch {
      throw new ConflictError(`${what.name} is being made.`);
    }
  }
  if (route.via === 'tab') {
    await prisma.upworkAiTask.create({
      data: { id: runId, userId: link.userId, jobId: link.jobId, kind: 'proposal', step: what.step, site: route.site, level: route.level, auto, question },
    });
    return { task: { id: runId, site: route.site }, done: Promise.resolve() };
  }
  const done = runOnKey(link, what.step, route as Route & { key: NonNullable<Route['key']> }, runId, question).catch((error: unknown) =>
    logger.error({ err: error, jobUserId: link.id }, 'The HTML email or CV could not be saved'),
  );
  return { task: null, done };
}

// ------------------------------------------------------------------ step 6: the CV (2026-12-23, proposal-cv.ts)

const NO_TEMPLATE = 'Upload this bidder’s CV template first (CV → Template and facts), or untick CV.';

/** What the CV is made from now; another value later: "Out of date". `name`: the bidder on it. */
const cvInputs = (template: CvTemplate, job: LinkRow['job']): Inputs => ({
  template: template.sha256,
  facts: hashOf(template.facts),
  job: hashOf([job.title, job.description, job.skills]),
  name: template.bidder,
});

const CV_WHY: Record<string, string> = { template: 'the CV template changed', facts: 'the facts changed', job: 'the job changed', name: 'the bidder changed' };

function whyCvOld(row: StepRow | undefined, template: CvTemplate | null, job: LinkRow['job']): string[] {
  const saved = inputsOf(row?.inputs);
  if (!row?.text || !saved) return [];
  if (!template) return ['the bidder changed, and this one has no CV template'];
  const now = cvInputs(template, job);
  return Object.keys(CV_WHY).filter((key) => saved[key] !== now[key]).map((key) => CV_WHY[key]!);
}

/** The CV as made (null: none): all its files are built from. */
const cvBuildFrom = (row: StepRow | undefined | null): CvBuild | null => {
  const saved = inputsOf(row?.inputs);
  return row?.text ? cvBuildOf({ json: row.text, sha256: saved?.['template'], name: saved?.['name'] }) : null;
};

/** The bidder's contact details as they are now: a new phone number needs no new run. */
const withDetails = async (userId: string, build: CvBuild): Promise<CvBuild> => ({ ...build, details: cvDetailsOf(await bidderNamed(userId, build.name)) });

const cvRowOf = (jobUserId: string) => prisma.upworkProposalStep.findUnique({ where: { jobUserId_step: { jobUserId, step: CV_STEP } } });

/** Whether Run all must make the CV: ticked, and none, an old one or a failed one. */
async function cvNeed(link: LinkRow): Promise<'no' | 'yes' | 'running'> {
  const own = await prisma.upworkJobUser.findUnique({ where: { id: link.id }, select: { proposalCv: true, proposalBidderName: true } });
  if (!own?.proposalCv) return 'no';
  const row = await cvRowOf(link.id);
  if (row && RUNNING.includes(row.status)) return 'running';
  if (!row?.text || row.status === 'failed') return 'yes';
  return whyCvOld(row, await cvTemplateOf(link.userId, own.proposalBidderName), link.job).length ? 'yes' : 'no';
}

async function startCv(link: LinkRow, given: StepInput, auto: boolean): Promise<{ task: ProposalStarted['task']; done: Promise<void> }> {
  const own = await prisma.upworkJobUser.findUniqueOrThrow({ where: { id: link.id }, select: { proposalBidderName: true } });
  const template = await cvTemplateOf(link.userId, own.proposalBidderName);
  if (!template) throw new BadRequestError(NO_TEMPLATE);
  const question = await cvQuestion(template, link.job, cvDetailsOf(await bidderNamed(link.userId, own.proposalBidderName)));
  return startExtraRun(link, { step: CV_STEP, method: 'proposalCv', name: 'The CV' }, question, cvInputs(template, link.job), given, auto);
}

export async function generateCv(actor: UpworkActor, id: string, given: StepInput): Promise<ProposalStarted> {
  const link = await ownLink(actor, id);
  await expireStale(link, await stepRows(link.id));
  const started = await startCv(link, given, false);
  return { view: await view(link, actor.id), ...started };
}

/** The "CV" tick. */
export async function saveCvOn(actor: UpworkActor, id: string, on: boolean): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalCv: on } });
  return view(link, actor.id);
}

/** The job's bidder's template and facts, for every job they bid on. */
export async function saveCv(actor: UpworkActor, id: string, input: { file: { name: string; bytes: Buffer } | null; facts: string }): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  if (!link.proposalBidderName?.trim()) throw new BadRequestError('Choose the bidder first: a CV template belongs to a bidder.');
  await saveCvTemplate(link.userId, link.proposalBidderName, input);
  return view(link, actor.id);
}

/** The job's bidder's template, as uploaded. */
export async function cvTemplateFor(actor: UpworkActor, id: string): Promise<CvTemplate> {
  const link = await ownLink(actor, id);
  const template = await cvTemplateOf(link.userId, link.proposalBidderName);
  if (!template) throw new BadRequestError(NO_TEMPLATE);
  return template;
}

export async function downloadCv(actor: UpworkActor, id: string, format: CvFormat) {
  const link = await findOwned(actor, id);
  const build = cvBuildFrom(await cvRowOf(link.id));
  if (!build) throw new BadRequestError('The CV is not made yet.');
  return cvFile(await withDetails(link.userId, build), format);
}

/** The CV the job's email carries (null: none). Not ready: refused, saying why. `mailbox`: the address it goes from. */
export async function cvForEmail(link: LinkRow, mailbox: string | null = null): Promise<MailCv | null> {
  if (mailKindOf(link) === 'short') return bidCvForEmail(link, mailbox);
  if (!link.proposalCv) return null;
  const row = await cvRowOf(link.id);
  if (row && RUNNING.includes(row.status)) throw new BadRequestError('The CV is being made: wait for it, or untick CV.');
  const build = cvBuildFrom(row);
  if (!row || !build) throw new BadRequestError('The CV is not made yet: generate it, or untick CV.');
  const why = whyCvOld(row, await cvTemplateOf(link.userId, link.proposalBidderName), link.job);
  if (why.length) throw new BadRequestError(`The CV is out of date (${why.join(', ')}): generate it again, or untick CV.`);
  return withDetails(link.userId, build);
}

/** A mailbox signed in in the browser: betaU and betaM type the email there, and cannot attach a file. */
export async function refuseCvInBrowser(userId: string, mailboxId: string, short = false): Promise<void> {
  const box = await prisma.upworkMailbox.findFirst({ where: { id: mailboxId, userId }, select: { kind: true, address: true } });
  if (box?.kind === 'browser') {
    const instead = short ? 'send the full proposal' : 'untick CV';
    throw new BadRequestError(`${box.address} sends from your browser, which cannot attach ${short ? 'the resume and cover letter' : 'the CV'}. Add it with an app password (My profile → Mail), pick another mailbox, or ${instead}.`);
  }
}

// ------------------------------------------------------------------ steps 8 to 10: short email + CV, a resume and a cover letter (PLAN.md §18, bid-cv.ts)

const NO_FACTS = 'Write this bidder’s facts first (Run all → Short email + CV, or Facts on the job’s CV and short email tab): the resume comes only from them.';

export const mailKindOf = (link: { proposalMailKind: string | null }): 'full' | 'short' => (link.proposalMailKind === 'short' ? 'short' : 'full');
const isShortStep = (step: number): step is ShortStep => (SHORT_STEPS as readonly number[]).includes(step);

/** What all three are made from now; `letter` '' without a proposal, `facts` '' without facts. */
type ShortFrom = ShortSource & { prompts: Record<ShortStep, string> };

/** The last card's text (card 4 after Run all), without the screening answers. */
const lastLetter = (rows: StepRow[]): string => {
  const last = [...rows].reverse().find((row) => row.step >= 2 && row.step <= 4 && row.text?.trim());
  return last?.text ? splitProposal(last.text).letter.trim() : '';
};

async function shortSource(link: LinkRow, given?: StepRow[]): Promise<ShortFrom> {
  const own = await prisma.upworkJobUser.findUniqueOrThrow({ where: { id: link.id }, select: { proposalBidderName: true, proposalSendResume: true, proposalSendLetter: true } });
  const [rows, facts, resume, letter, mail] = await Promise.all([
    given ?? stepRows(link.id),
    cvFactsOf(link.userId, own.proposalBidderName),
    htmlPromptOf(link.userId, 'resume'),
    htmlPromptOf(link.userId, 'bidCv'),
    htmlPromptOf(link.userId, 'shortMail'),
  ]);
  return {
    letter: lastLetter(rows),
    facts: facts?.facts ?? '',
    bidder: own.proposalBidderName?.trim() ?? '',
    client: clientOf(link.job).name,
    job: { title: link.job.title, description: link.job.description, skills: link.job.skills },
    send: { resume: own.proposalSendResume, letter: own.proposalSendLetter },
    prompts: { [RESUME_STEP]: resume.text, [BID_CV_STEP]: letter.text, [SHORT_STEP]: mail.text },
  };
}

const shortInputs = (step: ShortStep, from: ShortFrom): Inputs => ({
  letter: hashOf(from.letter),
  facts: hashOf(from.facts),
  job: hashOf([from.job.title, from.job.description, from.job.skills]),
  name: from.bidder,
  prompt: hashOf(from.prompts[step]),
  // Both greet the client by name; a resume does not.
  ...(step === RESUME_STEP ? {} : { client: hashOf(from.client) }),
  // The email's own words on what is attached (2026-12-30): only it is affected by a changed tick.
  ...(step === SHORT_STEP ? { send: hashOf([from.send.resume, from.send.letter]) } : {}),
});

const SHORT_WHY: Record<string, string> = {
  letter: 'the proposal changed',
  facts: 'the facts changed',
  job: 'the job changed',
  name: 'the bidder changed',
  prompt: 'its prompt changed',
  client: 'the client’s name changed',
  send: 'what you send changed',
};

function whyShortOld(step: ShortStep, row: StepRow | undefined, from: ShortFrom | null): string[] {
  const saved = inputsOf(row?.inputs);
  if (!row?.text || !saved || !from) return [];
  const now = shortInputs(step, from);
  return Object.keys(now).filter((key) => saved[key] !== now[key]).map((key) => SHORT_WHY[key]!);
}

const SHORT_RUNS: Record<ShortStep, { method: Method; ask: (prompt: string, source: ShortSource) => string }> = {
  [RESUME_STEP]: { method: 'proposalResume', ask: resumeQuestion },
  [BID_CV_STEP]: { method: 'proposalBidCv', ask: bidCvQuestion },
  [SHORT_STEP]: { method: 'proposalShort', ask: shortMailQuestion },
};

async function startShort(link: LinkRow, step: ShortStep, given: StepInput, auto: boolean): Promise<{ task: ProposalStarted['task']; done: Promise<void> }> {
  const rows = await stepRows(link.id);
  if (rows.some((row) => row.step <= 4 && RUNNING.includes(row.status))) throw new ConflictError('A card is running: this is made from the finished proposal. Wait for it, or press Stop.');
  const from = await shortSource(link, rows);
  if (!from.letter) throw new BadRequestError('Write the proposal first: the resume, the cover letter and the short email are made from it.');
  if (!from.bidder) throw new BadRequestError('Choose the bidder first: the resume is theirs.');
  if (!from.facts) throw new BadRequestError(NO_FACTS);
  const { method, ask } = SHORT_RUNS[step];
  return startExtraRun(link, { step, method, name: `The ${SHORT_NAMES[step]}` }, ask(from.prompts[step], from), shortInputs(step, from), given, auto);
}

export async function generateShort(actor: UpworkActor, id: string, step: ShortStep, given: StepInput): Promise<ProposalStarted> {
  const link = await ownLink(actor, id);
  await expireStale(link, await stepRows(link.id));
  const started = await startShort(link, step, given, false);
  return { view: await view(link, actor.id), ...started };
}

/** "Apply sends": the full proposal, or the short email with the resume and the cover letter. */
export async function saveMailKind(actor: UpworkActor, id: string, kind: 'full' | 'short'): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalMailKind: kind === 'short' ? 'short' : null } });
  return view(link, actor.id);
}

/** Which of the resume and the cover letter the short email sends (2026-12-30): at least one, always. */
export async function saveShortFiles(actor: UpworkActor, id: string, input: { resume: boolean; letter: boolean }): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  if (!input.resume && !input.letter) throw new BadRequestError('Pick at least one: the resume, the cover letter, or both.');
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalSendResume: input.resume, proposalSendLetter: input.letter } });
  return view(link, actor.id);
}

/** The bidder's facts alone (the short email's resume needs no Word template); for every job they bid on. */
export async function saveFacts(actor: UpworkActor, id: string, facts: string): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  if (!link.proposalBidderName?.trim()) throw new BadRequestError('Choose the bidder first: the facts are theirs.');
  await saveCvFacts(link.userId, link.proposalBidderName, facts);
  return view(link, actor.id);
}

/** The user's own words: up to date with the proposal as it is now, so Run all leaves them until it changes. */
async function saveShortRow(link: LinkRow, step: ShortStep, text: string, subject: string | null): Promise<void> {
  const row = await prisma.upworkProposalStep.findUnique({ where: { jobUserId_step: { jobUserId: link.id, step } } });
  if (row && RUNNING.includes(row.status)) throw new ConflictError('It is being made. Wait for it, or press Stop.');
  const data = {
    text,
    subject,
    history: asJson(pushed(row)),
    version: (row?.version ?? 0) + 1,
    inputs: jsonOrNull(shortInputs(step, await shortSource(link))),
    status: 'done',
    message: null,
    via: 'hand',
    madeAt: new Date(),
  };
  if (row) await prisma.upworkProposalStep.update({ where: { id: row.id }, data });
  else await prisma.upworkProposalStep.create({ data: { jobUserId: link.id, step, ...data } });
}

export async function saveBidCv(actor: UpworkActor, id: string, input: unknown): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  const cv = bidCvOf(input);
  const problems = bidCvProblems(cv);
  if (problems.length) throw new BadRequestError(`The cover letter is not ready: ${problems.join('; ')}.`);
  await saveShortRow(link, BID_CV_STEP, JSON.stringify(cv), null);
  return view(link, actor.id);
}

export async function saveResume(actor: UpworkActor, id: string, input: unknown): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  const cv = resumeOf(input);
  const problems = resumeProblems(cv);
  if (problems.length) throw new BadRequestError(`The resume is not ready: ${problems.join('; ')}.`);
  await saveShortRow(link, RESUME_STEP, JSON.stringify(cv), null);
  return view(link, actor.id);
}

export async function saveShortMail(actor: UpworkActor, id: string, text: string, subject: string | null | undefined): Promise<ProposalView> {
  const link = await ownLink(actor, id);
  const title = subject?.replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  await saveShortRow(link, SHORT_STEP, text.replace(/\r\n?/g, '\n').trim(), title === applicationTitle(link.job.title) ? null : title);
  return view(link, actor.id);
}

/** The two PDFs' parts now: a new phone number needs no new run. The hourly rate is never on them (the user, 2026-12-29). */
async function bidCvBuild(link: LinkRow, { letter, resume, send }: { letter: string; resume: string | null; send: { resume: boolean; letter: boolean } }, mailbox: string | null): Promise<BidCvBuild> {
  const bidder = await bidderNamed(link.userId, link.proposalBidderName);
  return {
    kind: 'bid',
    json: letter,
    resume,
    name: link.proposalBidderName?.trim() ?? '',
    country: link.proposalBidderCountry,
    // Taken out on this job (empty): not on the PDFs either.
    contact: bidCvContact(bidder, link.proposalBidderWhatsapp ?? bidder?.whatsapp ?? null, mailbox),
    send,
  };
}

const shortRowOf = (jobUserId: string, step: ShortStep) => prisma.upworkProposalStep.findUnique({ where: { jobUserId_step: { jobUserId, step } } });

/** Preview and PDF of one of the two: as it would go from the bidder's mailbox (else the last one used). */
export async function downloadBidCv(actor: UpworkActor, id: string, which: BidFile) {
  const link = await findOwned(actor, id);
  const step = which === 'resume' ? RESUME_STEP : BID_CV_STEP;
  const text = (await shortRowOf(link.id, step))?.text;
  if (!text) throw new BadRequestError(`The ${SHORT_NAMES[step]} is not made yet.`);
  const own = (await bidderNamed(link.userId, link.proposalBidderName))?.profile?.mailboxes[0] ?? null;
  const last = own ? null : await prisma.upworkUserSettings.findUnique({ where: { userId: link.userId }, select: { lastMailboxId: true } });
  const box = last?.lastMailboxId ? await prisma.upworkMailbox.findFirst({ where: { id: last.lastMailboxId, userId: link.userId }, select: { address: true } }) : null;
  // A preview or a manual download: whatever is picked, not only what Apply would send.
  return bidCvFile(await bidCvBuild(link, which === 'resume' ? { letter: '', resume: text, send: { resume: true, letter: false } } : { letter: text, resume: null, send: { resume: false, letter: true } }, own ?? box?.address ?? null), which);
}

/** Why the short email cannot go yet (none: it can). A file missing, no email: it says "attached". */
export function shortProblems(proposal: Pick<ProposalView, 'resume' | 'bidCv' | 'shortMail' | 'shortFiles'>): string[] {
  const out: string[] = [];
  for (const [step, it] of [[RESUME_STEP, proposal.resume], [BID_CV_STEP, proposal.bidCv], [SHORT_STEP, proposal.shortMail]] as const) {
    if (step === RESUME_STEP && !proposal.shortFiles.resume) continue;
    if (step === BID_CV_STEP && !proposal.shortFiles.letter) continue;
    const what = SHORT_NAMES[step];
    if (RUNNING.includes(it.status)) out.push(`The ${what} is being made.`);
    else if (!it.made) out.push(`The ${what} is not made yet: Run all → Short email + CV, or Generate on its card.`);
    else if (it.outOfDate) out.push(`The ${what} is out of date (${it.staleWhy.join(', ')}): generate it again.`);
  }
  return out;
}

async function bidCvForEmail(link: LinkRow, mailbox: string | null): Promise<BidCvBuild> {
  const full = await view(link, link.userId);
  const problem = shortProblems(full)[0];
  if (problem) throw new BadRequestError(problem);
  const [letter, resume] = await Promise.all([shortRowOf(link.id, BID_CV_STEP), shortRowOf(link.id, RESUME_STEP)]);
  return bidCvBuild(link, { letter: letter?.text ?? '', resume: resume?.text ?? null, send: full.shortFiles }, mailbox);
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

/** betaU's answer: the text (step 5: the HTML, step 6: the CV's JSON), or (empty) asked once more by the caller. Ignored when the step moved on. */
export async function proposalTaskAnswer(task: TaskRow, answer: string, model: string | null): Promise<{ text: string | null; again?: string; failed?: string }> {
  const at = await stepOfTask(task);
  if (!at) return { text: proposalResult(answer) || null };
  const { text, again, failed } = await resultOf(at.jobUserId, at.step, answer);
  if (!text) return { text: null, ...(again ? { again } : {}), ...(failed ? { failed } : {}) };
  if (await endStep(at.jobUserId, at.step, task.id, { text, site: task.site, via: 'tab', model })) {
    await reportWorks(task.userId, task.site);
    if (at.step === HTML_STEP) {
      await afterHtml(at.jobUserId).catch((error: unknown) => logger.error({ err: error, jobUserId: at.jobUserId }, 'Run all’s email could not go'));
    } else {
      await continueRunAll(at.jobUserId, { wait: false }).catch((error: unknown) => logger.error({ err: error, jobUserId: at.jobUserId }, 'Run all could not go on'));
    }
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

