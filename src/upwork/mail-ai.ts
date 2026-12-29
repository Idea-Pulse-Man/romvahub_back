/**
 * Mail AI runs that are no proposal step (PLAN.md §4, 2026-12-19): a brand style, one block of the edit tools,
 * Compose's words, and Compose's designs. They run on the "Proposal · HTML email" method's AI: in betaU's window
 * (a `proposal` task with step 5 and no job, so betaU needs no change) or on a key, here in the background.
 *
 * The page starts one, gets its id, and reads it until it is done or failed (`getMailAi`).
 */
import { randomUUID } from 'node:crypto';
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { AI_KEY_SERVICE, AI_NAMES, AiError, AiKeyError, askWithWebSearch, type AiSite, type Turn } from '../ai/web-search/index.js';
import { METHOD_NAMES, onRouteKeys, routeFor, type Route, type RouteInput } from './methods.js';
import { problemOfAiError, reportProblem, reportWorks } from './problems.js';
import { AGAIN_QUESTION, htmlDesigns, htmlResult, proposalResult } from './proposal-text.js';
import { afterUse } from './service-keys.js';

export const MAIL_AI_PURPOSES = ['brand', 'block', 'compose', 'design', 'reply'] as const;
export type MailAiPurpose = (typeof MAIL_AI_PURPOSES)[number];

/** A betaU task with no job is a mail AI run; it is asked like the HTML email (step 5). */
export const MAIL_AI_STEP = 5;
/** The Reply tab's runs, asked on their own method, "Reply chat" (2026-12-28). */
export const REPLY_CHAT_STEP = 7;

/** The answer's result for its purpose ('' or null: nothing usable). */
export function mailAiResult(purpose: string, answer: string): string | null {
  if (purpose === 'brand') {
    const text = String(answer ?? '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      const value = JSON.parse(text.slice(start, end + 1)) as unknown;
      return value && typeof value === 'object' ? JSON.stringify(value) : null;
    } catch {
      return null;
    }
  }
  if (purpose === 'block') {
    const text = proposalResult(answer).replace(/^```(?:html)?\s*|```\s*$/gi, '').trim();
    return /<[a-z]/i.test(text) ? text : null;
  }
  if (purpose === 'design') {
    const designs = htmlDesigns(answer);
    return designs.length ? JSON.stringify(designs) : htmlResult(answer) ? JSON.stringify([htmlResult(answer)]) : null;
  }
  const text = proposalResult(answer);
  return text.trim() ? text : null;
}

export interface MailAiView {
  id: string;
  purpose: string;
  status: string;
  result: string | null;
  message: string | null;
  site: string;
  via: string;
  model: string | null;
  /** A window run while it waits: the page hands it to betaU. */
  task: { id: string; site: string } | null;
}

type Row = NonNullable<Awaited<ReturnType<typeof prisma.upworkMailAi.findUnique>>>;

const viewOf = (row: Row): MailAiView => ({
  id: row.id,
  purpose: row.purpose,
  status: row.status,
  result: row.result,
  message: row.message,
  site: row.site,
  via: row.via,
  model: row.model,
  task: row.via === 'tab' && (row.status === 'waiting' || row.status === 'working') ? { id: row.id, site: row.site } : null,
});

export async function getMailAi(userId: string, id: string): Promise<MailAiView> {
  const row = await prisma.upworkMailAi.findUnique({ where: { id } });
  if (!row || row.userId !== userId) throw new NotFoundError('No such AI run.');
  // A window run nobody took in 15 minutes: given up.
  if (row.status === 'waiting' && Date.now() - row.createdAt.getTime() > 15 * 60_000) {
    await end(row.id, { failed: 'betaU did not take it in time. Is Chrome with betaU open?' });
    await prisma.upworkAiTask.updateMany({ where: { id: row.id, status: 'waiting' }, data: { status: 'failed', message: 'Not taken in time.', finishedAt: new Date() } });
    return viewOf((await prisma.upworkMailAi.findUnique({ where: { id } }))!);
  }
  return viewOf(row);
}

/** Starts a run: in betaU's window (the page hands `task` to betaU) or on a key (`done` ends with it). */
export async function startMailAi(
  userId: string,
  purpose: MailAiPurpose,
  question: string,
  given: RouteInput = {},
  method: 'proposalHtml' | 'replyChat' = 'proposalHtml',
): Promise<MailAiView & { done: Promise<void> }> {
  const route = await routeFor(userId, method, { site: given.site, via: given.via, keyId: given.keyId });
  if (!route) throw new BadRequestError(`No AI is set for "${METHOD_NAMES[method]}" on My profile → AI per method.`);
  if (route.via === 'api' && !route.key) throw new BadRequestError(`No ${AI_NAMES[route.site]} API key to use. Save one on My profile → Keys, or use the window.`);
  const id = randomUUID();
  const row = await prisma.upworkMailAi.create({
    data: { id, userId, purpose, status: route.via === 'tab' ? 'waiting' : 'working', site: route.site, via: route.via },
  });
  if (route.via === 'tab') {
    await prisma.upworkAiTask.create({
      data: { id, userId, jobId: null, kind: 'proposal', step: method === 'replyChat' ? REPLY_CHAT_STEP : MAIL_AI_STEP, site: route.site, level: route.level, auto: false, question },
    });
    return { ...viewOf(row), done: Promise.resolve() };
  }
  const done = runOnKey(userId, row, route as Route & { key: NonNullable<Route['key']> }, question).catch((error: unknown) =>
    logger.error({ err: error, id }, 'A mail AI run could not be saved'),
  );
  return { ...viewOf(row), done };
}

async function runOnKey(userId: string, row: Row, route: Route & { key: NonNullable<Route['key']> }, question: string): Promise<void> {
  const { site, level, api } = route;
  try {
    const result = await onRouteKeys(route, userId, async (key) => {
      const first: Turn[] = [{ role: 'user', text: question }];
      let answer = await askWithWebSearch(site, key.key, first, level, api, { webSearch: false });
      let value = mailAiResult(row.purpose, answer);
      if (!value) {
        const again: Turn[] = [...first, { role: 'assistant', text: answer }, { role: 'user', text: AGAIN_QUESTION }];
        answer = await askWithWebSearch(site, key.key, again, level, api, { webSearch: false });
        value = mailAiResult(row.purpose, answer);
      }
      return value;
    });
    afterUse(route.key, AI_KEY_SERVICE[site], userId);
    await reportWorks(userId, site);
    await end(row.id, result ? { result, model: api.model } : { failed: `${AI_NAMES[site]} gave no usable answer. Try again.` });
  } catch (error) {
    const problem = problemOfAiError(error);
    if (problem) await reportProblem(userId, problem, site);
    if (!(error instanceof AiError)) logger.error({ err: error, id: row.id }, 'A mail AI run failed');
    const message =
      error instanceof AiKeyError ? `${error.message} Use the window from the ▾ menu.` : error instanceof AiError ? error.message : 'The AI could not be asked. Try again.';
    await end(row.id, { failed: message });
  }
}

async function end(id: string, outcome: { result: string; model: string | null } | { failed: string }): Promise<void> {
  const { count } = await prisma.upworkMailAi.updateMany({
    where: { id, status: { in: ['waiting', 'working'] } },
    data: 'failed' in outcome ? { status: 'failed', message: outcome.failed } : { status: 'done', result: outcome.result, model: outcome.model, message: null },
  });
  // An answer of a job's Reply tab is kept in its chat (this row goes after 7 days).
  if (count) await (await import('./reply-chat.js')).replyRunEnded(id, 'failed' in outcome ? { failed: outcome.failed } : { result: outcome.result });
}

// ------------------------------------------------------------------ betaU's window (ai-tasks.ts)

type TaskRow = { id: string; userId: string; site: string };

export async function mailAiTaken(task: TaskRow): Promise<void> {
  await prisma.upworkMailAi.updateMany({ where: { id: task.id, status: 'waiting' }, data: { status: 'working' } });
}

/** betaU's answer: the result, or null (asked once more by the caller). */
export async function mailAiAnswer(task: TaskRow, answer: string, model: string | null): Promise<{ text: string | null }> {
  const row = await prisma.upworkMailAi.findUnique({ where: { id: task.id } });
  if (!row) return { text: null };
  const result = mailAiResult(row.purpose, answer);
  if (!result) return { text: null };
  await end(row.id, { result, model });
  await reportWorks(task.userId, task.site as AiSite);
  return { text: result };
}

export async function mailAiFailed(task: TaskRow, message: string): Promise<void> {
  await end(task.id, { failed: message });
}

/** Runs older than 7 days are removed with their tasks. */
export async function purgeOldMailAi(now = new Date()): Promise<number> {
  const { count } = await prisma.upworkMailAi.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 7 * 86_400_000) } } });
  return count;
}
