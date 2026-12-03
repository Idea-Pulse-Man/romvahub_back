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
 */
import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { AI_NAMES, type AiSite } from '../ai/web-search/index.js';
import { applyDetails, claimContact, endContact, factsOf, personFacts, savedContact, searchEnded, type Started } from './contact.service.js';
import { applyPeople, claimLinkedin, endLinkedin } from './linkedin.service.js';
import { byText, peopleJson, peopleOf, withJobLock, type SearchStatus } from './people.js';
import { contactQuestion, linkedinQuestion, parseContactAnswer, parseLinkedinAnswer, retryQuestion } from './questions.js';

const KEEP_DAYS = 7;

type TaskRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkAiTask.findUnique>>>;

const targetOf = (task: TaskRow) => ({ jobId: task.jobId, personId: task.personId, at: task.createdAt.toISOString() });

/** Starts a search in a new tab: the search is marked started and its question kept for betaU. */
export async function startTabSearch(
  userId: string,
  jobId: string,
  input: { kind: 'linkedin' | 'contact'; site: AiSite; personId: string | null },
): Promise<Started> {
  const id = randomUUID();
  const by = byText(input.site, 'tab-wait', id);
  let at: string;
  let question: string;
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
  if (input.kind === 'linkedin') {
    const target = await claimLinkedin(jobId, by);
    if (!target) return { task: null, done: Promise.resolve() };
    at = target.at;
    question = linkedinQuestion(factsOf(job));
  } else {
    const claimed = await claimContact(jobId, input.personId, by);
    if (!claimed) return { task: null, done: Promise.resolve() };
    at = claimed.target.at;
    question = contactQuestion(factsOf(job), claimed.person ? personFacts(claimed.person, job) : null);
  }
  await prisma.upworkAiTask.create({
    data: { id, userId, jobId, kind: input.kind, personId: input.personId, site: input.site, question, createdAt: new Date(at) },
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
async function moveOn(task: TaskRow, from: string, to: string, message: string) {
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
export async function taskForBetaU(userId: string, id: string) {
  const task = await ownTask(userId, id);
  if (task.status === 'done' || task.status === 'failed') throw new ConflictError('This search has ended.');
  if (task.status === 'waiting') {
    await prisma.upworkAiTask.update({ where: { id }, data: { status: 'working', startedAt: new Date() } });
    await moveOn(task, byText(task.site, 'tab-wait', task.id), byText(task.site, 'tab', task.id), `Asking ${AI_NAMES[task.site as AiSite] ?? task.site} in a new window…`);
  }
  return { id: task.id, site: task.site as AiSite, kind: task.kind, question: task.question, attempt: task.attempt };
}

async function close(task: TaskRow, status: 'done' | 'failed', message: string | null) {
  await prisma.upworkAiTask.update({ where: { id: task.id }, data: { status, message, finishedAt: new Date() } });
}

/** betaU's answer. Not the JSON asked for: asked once more (`again`), then the search failed. */
export async function answerTask(userId: string, id: string, answer: string): Promise<{ done: true; status: SearchStatus } | { again: true; question: string }> {
  const task = await ownTask(userId, id);
  if (task.status === 'done' || task.status === 'failed') throw new ConflictError('This search has ended.');
  const site = task.site as AiSite;
  const by = byText(site, 'tab', task.id);
  const target = targetOf(task);
  let status: SearchStatus;
  if (task.kind === 'linkedin') {
    const found = parseLinkedinAnswer(answer);
    if (!found && task.attempt < 2) {
      await prisma.upworkAiTask.update({ where: { id }, data: { attempt: 2 } });
      return { again: true, question: retryQuestion(task.question) };
    }
    status = await applyPeople({ jobId: target.jobId, at: target.at }, found, site, by);
  } else {
    const details = parseContactAnswer(answer);
    if (!details && task.attempt < 2) {
      await prisma.upworkAiTask.update({ where: { id }, data: { attempt: 2 } });
      return { again: true, question: retryQuestion(task.question) };
    }
    const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: task.jobId } });
    const before = task.personId
      ? (peopleOf(job.people).find((p) => p.id === task.personId)?.contact.info ?? null)
      : savedContact(job.contact);
    status = await applyDetails(target, before, details, site, by);
  }
  await close(task, status === 'failed' ? 'failed' : 'done', null);
  await searchEnded(userId, task.jobId, task.kind === 'linkedin' ? 'linkedin' : 'contact', status);
  return { done: true, status };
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
  const by = byText(task.site, 'tab', task.id);
  const target = targetOf(task);
  if (task.kind === 'linkedin') await endLinkedin({ jobId: target.jobId, at: target.at }, { status: 'failed', message, by });
  else await endContact(target, { status: 'failed', message, by });
  await close(task, 'failed', message);
}

/** Tasks made more than 7 days ago: removed. */
export async function purgeOldTasks(now = new Date()): Promise<number> {
  const { count } = await prisma.upworkAiTask.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - KEEP_DAYS * 86_400_000) } } });
  return count;
}
