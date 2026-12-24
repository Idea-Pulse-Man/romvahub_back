/**
 * The reviews of a client's past jobs, kept one by one on the client (2026-12-24, the user: "implement get and save
 * review", both sides "marked apart"): `UpworkClientReview`, `side` = who wrote it (`reviews.ts`).
 *
 * Every save of a job of theirs adds the ones not known yet, so they stay when Upwork shows them no more or their
 * jobs are deleted. Two client records made one take each other's. Used by the job page's two copy buttons, and for
 * the client analysis (PLAN.md §16); never for finding who the client is or their contact.
 */
import { prisma } from '../prisma.js';
import { logger } from '../logger.js';
import type { Prisma } from '../generated/prisma/client.js';
import { squash } from './contact-text.js';
import { pastJobsOfTexts, reviewsText, reviewsToCopy, sideOf, type PastJob, type ReviewSide, type ReviewTexts } from './reviews.js';

const SIDES: ReviewSide[] = ['freelancer', 'client'];
const TEXTS = { clientHistory: true, clientReviewText: true, freelancerReviewText: true } as const;

/** The same review read twice (from the page, where its end may be cut, and from Upwork's data) has one key. */
const keyOf = (side: ReviewSide, one: { title: string; freelancer: string; text: string }) =>
  [side, squash(one.title).slice(0, 80), squash(one.freelancer), squash(one.text).slice(0, 40)].join('/');

/** "Mar 2025 - Apr 2025" → April 2025; "… - Present" → now; one month: that one. For the order, newest first. */
function endOf(dates: string | null): Date | null {
  if (!dates) return null;
  if (/(?:Present|Now)$/i.test(dates)) return new Date();
  const last = /([A-Z][a-z]{2}) (\d{4})$/.exec(dates.trim());
  const at = last ? new Date(`${last[1]} 1, ${last[2]} UTC`) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

type NewReview = Omit<Prisma.UpworkClientReviewCreateManyInput, 'clientId'>;

const rowsOf = (jobs: PastJob[]): NewReview[] =>
  SIDES.flatMap((side) => sideOf(side, jobs).map((one) => ({ ...one, side, key: keyOf(side, one), endedAt: endOf(one.dates) })));

/** Adds the reviews the client has not yet; one known gets the words, stars or dates it lacked. */
async function add(clientId: string, jobs: PastJob[]): Promise<void> {
  // The first of two alike stays.
  const rows = [...new Map(rowsOf(jobs).reverse().map((row) => [row.key, row])).values()].reverse();
  if (rows.length === 0) return;
  const had = new Map(
    (await prisma.upworkClientReview.findMany({ where: { clientId, key: { in: rows.map((row) => row.key) } } })).map((row) => [row.key, row]),
  );
  const fresh = rows.filter((row) => !had.has(row.key));
  if (fresh.length > 0) await prisma.upworkClientReview.createMany({ data: fresh.map((row) => ({ ...row, clientId })), skipDuplicates: true });
  for (const row of rows) {
    const known = had.get(row.key);
    if (!known) continue;
    const data: Prisma.UpworkClientReviewUpdateInput = {};
    if ((row.text ?? '').length > known.text.length) data.text = row.text;
    if (row.rating && known.rating === null) data.rating = row.rating;
    if (row.dates && row.dates !== known.dates) Object.assign(data, { dates: row.dates, endedAt: row.endedAt });
    if (Object.keys(data).length > 0) await prisma.upworkClientReview.update({ where: { id: known.id }, data });
  }
}

/**
 * The past jobs betaU read, onto their client. A client with no reviews yet also gets those in the kept texts of
 * their jobs. Never throws: a job's own save never fails for it.
 */
export async function keepReviews(clientId: string | null, jobs: PastJob[] = []): Promise<void> {
  if (!clientId) return;
  try {
    if ((await prisma.upworkClientReview.count({ where: { clientId } })) === 0) {
      const texts = await prisma.upworkJob.findMany({ where: { clientId }, select: TEXTS, orderBy: { createdAt: 'desc' } });
      // Read last, so what betaU sent now (with its stars) is the one kept of two alike.
      await add(clientId, [...jobs, ...texts.flatMap(pastJobsOfTexts)]);
    } else await add(clientId, jobs);
  } catch (err) {
    logger.warn({ err, clientId }, 'Upwork: the client’s reviews were not kept');
  }
}

/** A job that got its client after it was saved (or another one): the reviews in its kept texts go to them. */
export async function keepReviewsOfJob(jobId: string): Promise<void> {
  const job = await prisma.upworkJob.findUnique({ where: { id: jobId }, select: { ...TEXTS, clientId: true } });
  if (job) await keepReviews(job.clientId, pastJobsOfTexts(job));
}

/** Two client records made one: `from`'s reviews that `into` lacks move over (the rest go with `from`). */
export async function moveReviews(tx: Prisma.TransactionClient, from: string, into: string): Promise<void> {
  const known = await tx.upworkClientReview.findMany({ where: { clientId: into }, select: { key: true } });
  await tx.upworkClientReview.updateMany({ where: { clientId: from, key: { notIn: known.map((row) => row.key) } }, data: { clientId: into } });
}

/** The two copy buttons of a job: each side's reviews with words, newest first. */
export async function copyTexts(job: ReviewTexts & { clientId: string | null }) {
  const kept = job.clientId
    ? await prisma.upworkClientReview.findMany({
        where: { clientId: job.clientId, text: { not: '' } },
        orderBy: [{ endedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
      })
    : [];
  const of = (side: ReviewSide) => reviewsText(side, kept.filter((row) => row.side === side));
  return {
    /** Freelancer → client. */
    reviewText: of('freelancer') ?? reviewsToCopy(job),
    /** Client → freelancer. */
    clientsReviewText: of('client') ?? reviewsText('client', sideOf('client', pastJobsOfTexts(job))),
  };
}

/** Once after each start: the clients with no reviews yet get those in their jobs' kept texts (jobs saved before 12-24). */
export async function backfillReviews(): Promise<number> {
  const clients = await prisma.upworkClient.findMany({
    where: { reviews: { none: {} }, jobs: { some: { OR: [{ clientHistory: { not: null } }, { clientReviewText: { not: null } }, { freelancerReviewText: { not: null } }] } } },
    select: { id: true },
  });
  for (const { id } of clients) await keepReviews(id);
  return clients.length > 0 ? prisma.upworkClient.count({ where: { id: { in: clients.map((one) => one.id) }, reviews: { some: {} } } }) : 0;
}
