/**
 * Old jobs read again by romva's rules (PLAN.md §3 B, 2026-12-18): a job read by an older version of the
 * rules (or by betaU's own, before romva had them: `rulesVersion` null) is read again from the texts it
 * keeps, a few at a time in the background, and gets what the rules find now: only what it lacks, or a value
 * older rules wrote (`newerRules`), never what a user picked or an AI found. Its client record follows
 * (`linkJob`). Fixing a rule is then one update.bat for every job, old ones too.
 */
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import type { Prisma } from '../generated/prisma/client.js';
import { newerRules } from './client-read.js';
import { readClient, RULES_VERSION } from './client-rules.js';
import { companyReread, linkJob } from './clients.js';

const BATCH = 25;
const EVERY_MS = 10_000;
/** When nothing is left, a look now and then (a restart with new rules starts at once anyway). */
const IDLE_MS = 30 * 60_000;

/** Reads up to `limit` jobs again; how many were read. */
export async function rereadJobs(limit = BATCH): Promise<number> {
  const rows = await prisma.upworkJob.findMany({
    where: { OR: [{ rulesVersion: null }, { rulesVersion: { lt: RULES_VERSION } }] },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true,
      title: true,
      description: true,
      clientName: true,
      clientNames: true,
      clientCompany: true,
      clientHistory: true,
      clientReviewText: true,
      freelancerReviewText: true,
      rulesVersion: true,
      rulesFacts: true,
    },
  });
  for (const row of rows) {
    const read = readClient({
      title: row.title,
      description: row.description,
      // What the job has is kept as it is; the rules read the company from the description.
      history: row.clientHistory,
      reviewsText: row.clientReviewText,
      freelancerReviews: row.freelancerReviewText,
    });
    const { data } = newerRules(row, read);
    const written = await prisma.upworkJob.update({
      where: { id: row.id },
      data: { ...data, rulesVersion: RULES_VERSION, rulesFacts: read as unknown as Prisma.InputJsonObject },
    });
    if (Object.keys(data).length === 0) continue;
    if (data.clientCompany) await companyReread(written, row.clientCompany).catch(() => undefined);
    await linkJob(written).catch(() => undefined);
  }
  return rows.length;
}

/** In the background from the server's start: a batch every 10 seconds while there are jobs to read. */
export function startClientReread(): void {
  let running = false;
  let idleUntil = 0;
  const tick = async () => {
    if (running || Date.now() < idleUntil) return;
    running = true;
    try {
      const count = await rereadJobs();
      if (count < BATCH) idleUntil = Date.now() + IDLE_MS;
    } catch (err) {
      logger.warn({ err }, 'Upwork: old jobs were not read again by the rules');
      idleUntil = Date.now() + 60_000;
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), EVERY_MS);
  timer.unref();
}
