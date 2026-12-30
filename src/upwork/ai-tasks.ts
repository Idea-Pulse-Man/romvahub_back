/**
 * A question for an AI in the user's own browser, when they have no API key for
 * it: betaU opens the AI in a new window, asks, and hands the answer in here.
 *
 * The website gives betaU only the task's id. betaU reads the question here
 * with its own Upwork token, which must be the same user's — a web page cannot
 * make betaU ask anything else, and the answer reaches romva even when the page
 * that started it was closed. An answer that is not the JSON asked for is asked
 * for once more (`again`: the whole question again, for a new chat). Tasks are
 * removed 7 days after they were made.
 *
 * The quick find (`auto`, after a save) is not handed to betaU by a page: betaU
 * asks for the next waiting task (`nextTask`) after each save and every minute,
 * and asks them one at a time. They wait as "queued" (2 hours at most). Its
 * level (light / deep) tells betaU which model to pick in the AI's window.
 *
 * A proposal step (`kind: 'proposal'`, `step` 1–4) is a task too: its answer is
 * plain text, asked for once more only when it is empty (`proposal.service.ts`
 * keeps the step). Its `webSearch` tells betaU to switch the AI's search off.
 */
import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { AI_NAMES, type AiSite, type SearchLevel } from '../ai/web-search/index.js';
import { applyDetails, claimContact, endContact, factsOf, personFacts, reachable, savedContact, searchEnded, startingContact, type Started } from './contact.service.js';
import { stepMethod, windowChoice, type Method, type ProposalStep } from './methods.js';
import { applyPeople, claimLinkedin, endLinkedin } from './linkedin.service.js';
import { byText, parseBy, peopleJson, peopleOf, withJobLock, type SearchStatus } from './people.js';
import { problemOfReason, reportProblem, reportWorks } from './problems.js';
import { AGAIN_QUESTION } from './proposal-text.js';
import { baseFacts, contactQuestion, isBaseQuestion, linkedinQuestion, parseContactAnswer, parseLinkedinAnswer, retryQuestion, type QuickFindContext } from './questions.js';

const KEEP_DAYS = 7;

type TaskRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkAiTask.findUnique>>>;
/** A task for a job (all but the mail AI runs of PLAN.md §4, which have no job: `mail-ai.ts`). */
type JobTask = TaskRow & { jobId: string };
const forJob = (task: TaskRow): task is JobTask => task.jobId !== null;

const targetOf = (task: JobTask) => ({ jobId: task.jobId, personId: task.personId, at: task.createdAt.toISOString(), userId: task.userId });

/** The method a task runs for (its AI's models on My profile → AI per method). */
export function methodOfTask(task: Pick<TaskRow, 'kind' | 'level' | 'step'>): Method {
  // Step 5 is the HTML email of the HTML Style tab's AI option (2026-12-17).
  if (task.kind === 'proposal' && task.step === 5) return 'proposalHtml';
  // Step 6 is the CV (2026-12-23).
  if (task.kind === 'proposal' && task.step === 6) return 'proposalCv';
  // Step 7 is a job's Reply tab (2026-12-28).
  if (task.kind === 'proposal' && task.step === 7) return 'replyChat';
  // Steps 8, 9 and 10 are the short email's cover letter, the email and its resume (PLAN.md §18, 2026-12-29).
  if (task.kind === 'proposal' && task.step === 8) return 'proposalBidCv';
  if (task.kind === 'proposal' && task.step === 9) return 'proposalShort';
  if (task.kind === 'proposal' && task.step === 10) return 'proposalResume';
  if (task.kind === 'proposal') return stepMethod((task.step ?? 1) as ProposalStep);
  if (task.kind === 'contact') return 'contactAi';
  return task.level === 'light' ? 'quickFind' : 'findPeople';
}

const proposalService = () => import('./proposal.service.js');
const mailAi = () => import('./mail-ai.js');

/** Starts a search in a new tab: the search is marked started and its question kept for betaU. */
export async function startTabSearch(
  userId: string,
  jobId: string,
  input: { kind: 'linkedin' | 'contact'; site: AiSite; personId: string | null; level?: SearchLevel; auto?: boolean; context?: QuickFindContext | null; notes?: string | null; base?: boolean },
): Promise<Started> {
  const id = randomUUID();
  const by = byText(input.site, input.auto ? 'queued' : 'tab-wait', id);
  let at: string;
  let question: string;
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
  if (input.kind === 'linkedin') {
    const target = await claimLinkedin(jobId, by);
    if (!target) return { task: null, done: Promise.resolve() };
    at = target.at;
    const facts = factsOf(job, input.context ?? null);
    question = linkedinQuestion(input.base ? baseFacts(facts) : { ...facts, notes: input.notes ?? null, fresh: input.level !== 'light' && !input.auto });
  } else {
    const claimed = await claimContact(jobId, input.personId, by);
    if (!claimed) return { task: null, done: Promise.resolve() };
    at = claimed.target.at;
    question = contactQuestion(factsOf(job), claimed.person ? personFacts(claimed.person, job) : null);
  }
  await prisma.upworkAiTask.create({
    data: {
      id,
      userId,
      jobId,
      kind: input.kind,
      personId: input.personId,
      site: input.site,
      level: input.level ?? 'deep',
      auto: input.auto === true,
      question,
      createdAt: new Date(at),
    },
  });
  return { task: { id, site: input.site }, done: Promise.resolve() };
}

async function ownTask(userId: string, id: string): Promise<TaskRow> {
  const task = await prisma.upworkAiTask.findUnique({ where: { id } });
  // Another user's task is "not found": betaU signed in as someone else asks nothing for this one.
  if (!task || task.userId !== userId) throw new NotFoundError('No such AI search for this account.');
  return task;
}

/** The search's "how" moves on (waiting for betaU → betaU asks), with a message for the page. */
async function moveOn(task: JobTask, from: string, to: string, message: string) {
  if (task.kind === 'proposal') {
    await (await proposalService()).proposalTaskTaken(task);
    return;
  }
  if (task.kind === 'linkedin') {
    await prisma.upworkJob.updateMany({ where: { id: task.jobId, linkedinStatus: 'finding', linkedinBy: from }, data: { linkedinBy: to, linkedinMessage: message } });
    return;
  }
  if (!task.personId) {
    await prisma.upworkJob.updateMany({ where: { id: task.jobId, contactStatus: 'finding', contactBy: from }, data: { contactBy: to, contactMessage: message } });
    return;
  }
  await withJobLock(task.jobId, async (tx, job) => {
    const people = peopleOf(job.people);
    const person = people.find((p) => p.id === task.personId);
    if (!person || person.contact.status !== 'finding' || person.contact.by !== from) return;
    person.contact = { ...person.contact, by: to, message };
    await tx.upworkJob.update({ where: { id: task.jobId }, data: { people: peopleJson(people) } });
  });
}

/** betaU takes the task: its AI, and the question to type. */
/** `peek`: only which AI the search is for, the search left waiting (betaU checks that AI's window is free first). */
export async function taskForBetaU(userId: string, id: string, { peek = false } = {}) {
  const task = await ownTask(userId, id);
  if (task.status === 'done' || task.status === 'failed') throw new ConflictError('This search has ended.');
  if (peek) return { id: task.id, site: task.site as AiSite, auto: task.auto, status: task.status };
  if (task.status === 'waiting') {
    await prisma.upworkAiTask.update({ where: { id }, data: { status: 'working', startedAt: new Date() } });
    if (!forJob(task)) await (await mailAi()).mailAiTaken(task);
    else await moveOn(
      task,
      byText(task.site, task.auto ? 'queued' : 'tab-wait', task.id),
      byText(task.site, 'tab', task.id),
      `Asking ${AI_NAMES[task.site as AiSite] ?? task.site} in a new window…`,
    );
  }
  const level: SearchLevel = task.level === 'light' ? 'light' : 'deep';
  const { window, webSearch } = await windowChoice(task.userId, methodOfTask(task), task.site as AiSite);
  return {
    id: task.id,
    site: task.site as AiSite,
    kind: task.kind,
    /** `proposal`: the step (1–4). */
    step: task.step,
    question: task.question,
    attempt: task.attempt,
    level,
    auto: task.auto,
    /** What betaU picks in the AI's page (betaU 1.5.2+): the user's choice for this method (My profile → AI per method). */
    choice: window,
    /** False: the AI's web search off (betaU 1.8.3+: proposal steps 2–4, and step 1 unless switched on). */
    webSearch,
  };
}

/** A quick find waits for betaU this long; then it is given up (the job shows "not asked"). */
const QUEUE_MS = 2 * 60 * 60_000;

/** The next search waiting for this user's betaU (oldest first): its id, else null. Old quick finds are given up. */
/** `busy`: the AIs betaU has a window open for (betaU 1.6.1 asks different AIs side by side): their searches wait. */
export async function nextTask(userId: string, busy: AiSite[] = []): Promise<{ id: string; site: AiSite; auto: boolean } | null> {
  const old = await prisma.upworkAiTask.findMany({
    where: { userId, status: 'waiting', auto: true, createdAt: { lt: new Date(Date.now() - QUEUE_MS) } },
    take: 50,
  });
  for (const task of old) await giveUp(task, 'betaU did not take the quick find in time.');
  const task = await prisma.upworkAiTask.findFirst({
    where: { userId, status: 'waiting', ...(busy.length ? { site: { notIn: busy } } : {}) },
    orderBy: [{ auto: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, site: true, auto: true },
  });
  return task ? { id: task.id, site: task.site as AiSite, auto: task.auto } : null;
}

async function giveUp(task: TaskRow, message: string) {
  if (!forJob(task)) {
    await (await mailAi()).mailAiFailed(task, message);
    await close(task, 'failed', message);
    return;
  }
  if (task.kind === 'proposal') {
    await (await proposalService()).proposalTaskFailed(task, message);
    await close(task, 'failed', message);
    return;
  }
  const by = byText(task.site, task.auto ? 'queued' : 'tab-wait', task.id);
  const target = targetOf(task);
  if (task.kind === 'linkedin') await endLinkedin({ jobId: target.jobId, at: target.at }, { status: 'failed', message, by }, task.userId);
  else await endContact(target, { status: 'failed', message, by });
  await close(task, 'failed', message);
}

async function close(task: TaskRow, status: 'done' | 'failed', message: string | null) {
  await prisma.upworkAiTask.update({ where: { id: task.id }, data: { status, message, finishedAt: new Date() } });
}

/** betaU's answer. Not the JSON asked for: asked once more (`again`), then the search failed. */
export async function answerTask(userId: string, id: string, answer: string): Promise<{ done: true; status: SearchStatus } | { again: true; question: string }> {
  const task = await ownTask(userId, id);
  if (task.status === 'done' || task.status === 'failed') throw new ConflictError('This search has ended.');
  const site = task.site as AiSite;
  if (task.kind === 'proposal' || !forJob(task)) {
    const model = (await windowChoice(userId, methodOfTask(task), site)).window.model ?? null;
    const read: { text: string | null; again?: string; failed?: string } = forJob(task)
      ? await (await proposalService()).proposalTaskAnswer(task, answer, model)
      : await (await mailAi()).mailAiAnswer(task, answer, model);
    const { text } = read;
    if (!text && task.attempt < 2) {
      await prisma.upworkAiTask.update({ where: { id }, data: { attempt: 2 } });
      return { again: true, question: [task.question, read.again ?? AGAIN_QUESTION].join('\n\n') };
    }
    if (!text) {
      const message = read.failed ?? `${AI_NAMES[site] ?? site} gave no ${forJob(task) ? 'proposal text' : 'usable answer'}. Try again.`;
      if (forJob(task)) await (await proposalService()).proposalTaskFailed(task, message);
      else await (await mailAi()).mailAiFailed(task, message);
      await close(task, 'failed', message);
      return { done: true, status: 'failed' };
    }
    await close(task, 'done', null);
    return { done: true, status: 'found' };
  }
  const by = byText(site, 'tab', task.id);
  const target = targetOf(task);
  let status: SearchStatus;
  if (task.kind === 'linkedin') {
    const found = parseLinkedinAnswer(answer);
    if (!found && task.attempt < 2) {
      await prisma.upworkAiTask.update({ where: { id }, data: { attempt: 2 } });
      return { again: true, question: retryQuestion(task.question) };
    }
    status = await applyPeople({ jobId: target.jobId, at: target.at }, found, site, by, userId, { base: isBaseQuestion(task.question) });
  } else {
    const details = parseContactAnswer(answer);
    if (!details && task.attempt < 2) {
      await prisma.upworkAiTask.update({ where: { id }, data: { attempt: 2 } });
      return { again: true, question: retryQuestion(task.question) };
    }
    const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: task.jobId } });
    const shared = task.personId
      ? (peopleOf(job.people).find((p) => p.id === task.personId)?.contact.info ?? null)
      : savedContact(job.contact);
    // What the user sees (a restricted user: only their own finds) is what the answer is added to.
    const { contact: before, restricted } = await startingContact(task.userId, task.jobId, shared);
    status = await applyDetails({ ...target, seen: before, restricted }, before, details, site, by);
  }
  await close(task, status === 'failed' ? 'failed' : 'done', null);
  await reportWorks(userId, site);
  if (!task.auto) await searchEnded(userId, task.jobId, task.kind === 'linkedin' ? 'linkedin' : 'contact', status);
  return { done: true, status };
}

/** The words a stopped search shows. */
export const STOPPED = 'Stopped.';

/**
 * The user stops a running search: Find people (`linkedin`), or the job's or
 * one person's contact info (`contact`). It ends at once; what was found
 * before stays ("found" when there is some, else "failed: Stopped."). A
 * search in betaU's window is closed, so its answer is refused when it comes
 * (and a waiting one is never handed out); one on an API key runs on, but
 * what it brings is not taken. False: nothing was running.
 */
export async function stopSearch(jobId: string, kind: 'linkedin' | 'contact', personId: string | null): Promise<boolean> {
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
  const person = personId ? peopleOf(job.people).find((p) => p.id === personId) : null;
  if (personId && !person) throw new NotFoundError('No such person on this job.');
  const now =
    kind === 'linkedin'
      ? { status: job.linkedinStatus, at: job.linkedinAt?.toISOString() ?? null, by: job.linkedinBy }
      : person
        ? { status: person.contact.status, at: person.contact.at, by: person.contact.by }
        : { status: job.contactStatus, at: job.contactAt?.toISOString() ?? null, by: job.contactBy };
  if (now.status !== 'finding' || !now.at) return false;

  const taskId = parseBy(now.by)?.taskId;
  if (taskId) {
    const task = await prisma.upworkAiTask.findUnique({ where: { id: taskId } });
    if (task && task.status !== 'done' && task.status !== 'failed') await close(task, 'failed', STOPPED);
  }
  const by = now.by ?? 'stopped';
  if (kind === 'linkedin') {
    const found = peopleOf(job.people).some((p) => p.foundBy !== 'Job page');
    return endLinkedin({ jobId, at: now.at }, { status: found ? 'found' : 'failed', message: STOPPED, by });
  }
  const before = person ? person.contact.info : savedContact(job.contact);
  return endContact({ jobId, personId, at: now.at }, { status: reachable(before) ? 'found' : 'failed', message: STOPPED, by });
}

/** One line for the page, without links or codes. */
const shortReason = (reason: string) =>
  reason
    .replace(/\s+/g, ' ')
    .replace(/https?:\/\/\S+/gi, '(link)')
    .trim()
    .slice(0, 300) || 'The AI’s window did not answer.';

/** betaU could not ask (the AI is signed out, did not load…), or the website gave the task up (no betaU). */
export async function failTask(userId: string, id: string, reason: string): Promise<void> {
  const task = await ownTask(userId, id);
  if (task.status === 'done' || task.status === 'failed') return;
  const message = shortReason(reason);
  // Signed out, a "verify you are human" check, or a limit: the user's Telegram (once until it works again).
  const problem = problemOfReason(reason);
  if (problem === 'signout' || problem === 'verify human' || problem === 'limited') await reportProblem(userId, problem, task.site);
  if (!forJob(task)) {
    await (await mailAi()).mailAiFailed(task, message);
    await close(task, 'failed', message);
    return;
  }
  if (task.kind === 'proposal') {
    await (await proposalService()).proposalTaskFailed(task, message);
    await close(task, 'failed', message);
    return;
  }
  const by = byText(task.site, task.status === 'waiting' ? (task.auto ? 'queued' : 'tab-wait') : 'tab', task.id);
  const target = targetOf(task);
  if (task.kind === 'linkedin') await endLinkedin({ jobId: target.jobId, at: target.at }, { status: 'failed', message, by }, task.userId);
  else await endContact(target, { status: 'failed', message, by });
  await close(task, 'failed', message);
}

/** Tasks made more than 7 days ago: removed. */
export async function purgeOldTasks(now = new Date()): Promise<number> {
  const { count } = await prisma.upworkAiTask.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - KEEP_DAYS * 86_400_000) } } });
  return count;
}
