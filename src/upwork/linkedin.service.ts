/**
 * Find LinkedIn: the AI the user prefers (Upwork → My profile) searches the web
 * for the job's client — the person who posted it, or the owner, CEO or
 * co-founder of their company — and suggests up to 5 people, each "strong" or
 * "possible" with a reason (`questions.ts`). It tries whenever the job tells
 * anything at all; with a first name and a city alone it usually finds nobody.
 *
 * With the user's API key for that AI, romva asks it here. Without one, betaU
 * asks it in a new window of the user's own browser (`ai-tasks.ts`). A key
 * that fails is reported with "Use a new tab instead": it never switches by
 * itself. People found for another job of the same client in the last 90 days
 * are used again at no cost. The job is shared: its users see the same people.
 */
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { AI_KEY_SERVICE, AI_NAMES, AiError, AiKeyError, askWithWebSearch, type AiSite } from '../ai/web-search/index.js';
import { clientKey } from './client-key.js';
import { factsOf, searchEnded, type Started } from './contact.service.js';
import { addPeople, byText, isRunning, peopleJson, peopleOf, searchView, withJobLock, type SearchStatus } from './people.js';
import { FIX_QUESTION, hasAnything, linkedinQuestion, parseLinkedinAnswer, type FoundProfile } from './questions.js';
import { afterUse, keyProblem } from './service-keys.js';
import { keyToUse } from '../keys/key-access.js';
import { upworkChoices } from './upwork-settings.js';

const REUSE_MS = 90 * 86_400_000;

type JobRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkJob.findUnique>>>;

export const linkedinView = (job: Pick<JobRow, 'linkedinStatus' | 'linkedinMessage' | 'linkedinAt' | 'linkedinBy'>) =>
  searchView({ status: job.linkedinStatus, message: job.linkedinMessage, at: job.linkedinAt, by: job.linkedinBy });

export interface LinkedinTarget {
  jobId: string;
  at: string;
}

/** Marks Find LinkedIn started, unless one runs already. */
export async function claimLinkedin(jobId: string, by: string): Promise<LinkedinTarget | null> {
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
  if (isRunning({ status: job.linkedinStatus, message: job.linkedinMessage, at: job.linkedinAt, by: job.linkedinBy })) return null;
  const at = new Date();
  const { count } = await prisma.upworkJob.updateMany({
    where: { id: jobId, linkedinStatus: job.linkedinStatus, linkedinAt: job.linkedinAt },
    data: { linkedinStatus: 'finding', linkedinMessage: null, linkedinAt: at, linkedinBy: by },
  });
  return count === 1 ? { jobId, at: at.toISOString() } : null;
}

/** Ends Find LinkedIn, when it is still this search's turn. */
export async function endLinkedin(target: LinkedinTarget, outcome: { status: SearchStatus; message: string | null; by: string }) {
  const { count } = await prisma.upworkJob.updateMany({
    where: { id: target.jobId, linkedinStatus: 'finding', linkedinAt: new Date(target.at) },
    data: { linkedinStatus: outcome.status, linkedinMessage: outcome.message, linkedinBy: outcome.by, linkedinAt: new Date() },
  });
  return count === 1;
}

/** The people an AI found, added to the job's (under its lock). Returns where it stands. */
export async function applyPeople(target: LinkedinTarget, found: FoundProfile[] | null, site: AiSite, by: string): Promise<SearchStatus> {
  if (!found) {
    await endLinkedin(target, { status: 'failed', message: `${AI_NAMES[site]}’s answer was not the JSON asked for. Try again.`, by });
    return 'failed';
  }
  return withJobLock(target.jobId, async (tx, job) => {
    if (job.linkedinStatus !== 'finding' || job.linkedinAt?.toISOString() !== target.at) return 'failed';
    const people = addPeople(peopleOf(job.people), found, AI_NAMES[site]);
    const status: SearchStatus = found.length > 0 ? 'found' : people.length > 0 ? 'found' : 'not_found';
    await tx.upworkJob.update({
      where: { id: target.jobId },
      data: {
        people: peopleJson(people),
        linkedinStatus: status,
        linkedinMessage: found.length > 0 ? null : 'No strong match was found.',
        linkedinBy: by,
        linkedinAt: new Date(),
        clientKey: job.clientKey || clientKey(job),
      },
    });
    return found.length > 0 ? 'found' : 'not_found';
  });
}

/** People found for another job of this client: copied, at no cost. True: nothing more to do. */
async function reuse(job: JobRow): Promise<boolean> {
  const key = job.clientKey || clientKey(job);
  if (!key) return false;
  const other = await prisma.upworkJob.findFirst({
    where: {
      clientKey: key,
      linkedinStatus: 'found',
      linkedinAt: { gt: new Date(Date.now() - REUSE_MS) },
      id: { not: job.id },
    },
    orderBy: { linkedinAt: 'desc' },
    select: { people: true, linkedinBy: true },
  });
  const people = peopleOf(other?.people);
  if (people.length === 0) return false;
  return withJobLock(job.id, async (tx, row) => {
    // Another user's search runs: it is waited for.
    if (isRunning({ status: row.linkedinStatus, message: row.linkedinMessage, at: row.linkedinAt, by: row.linkedinBy })) return true;
    await tx.upworkJob.update({
      where: { id: job.id },
      data: {
        people: peopleJson(people.map((person) => ({ ...person, right: false }))),
        linkedinStatus: 'found',
        linkedinMessage: 'Found for another job of this client.',
        linkedinBy: other?.linkedinBy ?? null,
        linkedinAt: new Date(),
        clientKey: key,
      },
    });
    return true;
  });
}

export interface StartLinkedinInput {
  ai?: AiSite | null;
  via?: 'api' | 'tab' | null;
  /** Search again, though people were found for another job of this client. */
  again?: boolean;
  /** The key to use this one time (`keys/key-access.ts`); left out: the user's choice. */
  keyId?: string | null;
}

/** Starts Find LinkedIn for the job (`jobId`: the shared job) by `userId`. Returns at once. */
export async function startLinkedin(userId: string, jobId: string, input: StartLinkedinInput): Promise<Started> {
  const ai = input.ai ?? (await upworkChoices(userId)).preferredAi;
  if (!ai) throw new BadRequestError('Choose an AI for Find LinkedIn first.');
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
  const facts = factsOf(job);
  const key = await keyToUse(userId, 'upwork', AI_KEY_SERVICE[ai], input.keyId);
  const via = input.via ?? (key ? 'api' : 'tab');

  if (!hasAnything(facts)) {
    await prisma.upworkJob.update({
      where: { id: jobId },
      data: { linkedinStatus: 'need_info', linkedinMessage: 'The job tells nothing about its client to look for.', linkedinAt: new Date() },
    });
    return { task: null, done: Promise.resolve() };
  }

  // Found for another job of this client: free. Only on the first search: "Search again" asks anew.
  if (!input.again && peopleOf(job.people).length === 0 && (await reuse(job))) return { task: null, done: Promise.resolve() };

  if (via === 'tab') {
    const { startTabSearch } = await import('./ai-tasks.js');
    return startTabSearch(userId, jobId, { kind: 'linkedin', site: ai, personId: null });
  }

  const target = await claimLinkedin(jobId, byText(ai, 'api'));
  if (!target) return { task: null, done: Promise.resolve() };
  const question = linkedinQuestion(facts);
  const done = (async () => {
    if (!key) {
      await endLinkedin(target, { status: 'failed', message: `No ${AI_NAMES[ai]} API key on My profile.`, by: byText(ai, 'key') });
      return;
    }
    try {
      let answer = await askWithWebSearch(ai, key.key, [{ role: 'user', text: question }]);
      let found = parseLinkedinAnswer(answer);
      if (!found) {
        answer = await askWithWebSearch(ai, key.key, [
          { role: 'user', text: question },
          { role: 'assistant', text: answer },
          { role: 'user', text: FIX_QUESTION },
        ]);
        found = parseLinkedinAnswer(answer);
      }
      afterUse(key, AI_KEY_SERVICE[ai], userId);
      const status = await applyPeople(target, found, ai, byText(ai, 'api'));
      await searchEnded(userId, jobId, 'linkedin', status);
    } catch (error) {
      const keyFailed = error instanceof AiKeyError;
      if (keyFailed) await keyProblem(key, error.message);
      if (!keyFailed && !(error instanceof AiError)) logger.error({ err: error, jobId }, 'Find LinkedIn failed');
      const message = error instanceof AiKeyError || error instanceof AiError ? error.message : 'The search failed. Try again.';
      await endLinkedin(target, { status: 'failed', message, by: byText(ai, keyFailed ? 'key' : 'api') });
    }
  })().catch((error: unknown) => logger.error({ err: error, jobId }, 'Find LinkedIn could not be saved'));
  return { task: null, done };
}

// ------------------------------------------------------------------ the people

/** "Right person": one person of the job (marking another unmarks the first). */
export async function markPerson(jobId: string, personId: string, right: boolean): Promise<void> {
  await withJobLock(jobId, async (tx, job) => {
    const people = peopleOf(job.people);
    if (!people.some((p) => p.id === personId)) throw new NotFoundError('No such person on this job.');
    for (const person of people) person.right = person.id === personId ? right : right ? false : person.right;
    await tx.upworkJob.update({ where: { id: jobId }, data: { people: peopleJson(people) } });
  });
}

export async function removePerson(jobId: string, personId: string): Promise<void> {
  await withJobLock(jobId, async (tx, job) => {
    const people = peopleOf(job.people);
    if (!people.some((p) => p.id === personId)) throw new NotFoundError('No such person on this job.');
    const left = people.filter((p) => p.id !== personId);
    await tx.upworkJob.update({
      where: { id: jobId },
      data: {
        people: peopleJson(left),
        ...(left.length === 0 && job.linkedinStatus === 'found' ? { linkedinStatus: 'not_found', linkedinMessage: 'Everyone suggested was removed.' } : {}),
      },
    });
  });
}
