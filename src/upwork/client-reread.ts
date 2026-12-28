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
import { newerRules, titledHistory } from './client-read.js';
import { wrongCompany } from './contact-text.js';
import { readClient, RULES_VERSION } from './client-rules.js';
import { backfillReviews } from './client-reviews.js';
import { companyReread, linkJob } from './clients.js';
import { notAName } from './not-a-name.js';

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
    const history = titledHistory(row);
    const read = readClient({
      title: row.title,
      description: row.description,
      // What the job has is kept as it is; the rules read the company from the description.
      history,
      reviewsText: row.clientReviewText,
      freelancerReviews: row.freelancerReviewText,
    });
    const { data } = newerRules(row, read);
    // What an AI filled in stays known as an AI's (`uncheckedOf`).
    const byAi = (row.rulesFacts as { byAi?: unknown } | null)?.byAi;
    const written = await prisma.upworkJob.update({
      where: { id: row.id },
      data: { ...data, ...(history !== row.clientHistory ? { clientHistory: history } : {}), rulesVersion: RULES_VERSION, rulesFacts: { ...read, ...(byAi ? { byAi } : {}) } as unknown as Prisma.InputJsonObject },
    });
    if (Object.keys(data).length === 0) continue;
    if (data.clientCompany) await companyReread(written, row.clientCompany).catch(() => undefined);
    await linkJob(written).catch(() => undefined);
  }
  return rows.length;
}

/**
 * Once at each start (2026-12-22, Salim's "Unity"): a job whose saved company is none by today's rules gets the
 * one its own texts name (title, description, reviews), else the one its client has from another job. Only
 * romva's own data: no AI, nothing asked of Upwork. Nothing better known: the job stays as it is (the wrong
 * company is never shown). How many got one.
 */
export async function healCompanies(): Promise<number> {
  let cursor: string | null = null;
  let healed = 0;
  for (;;) {
    const page: { id: string; title: string; clientCompany: string | null }[] = await prisma.upworkJob.findMany({
      where: { clientCompany: { not: null } },
      select: { id: true, title: true, clientCompany: true },
      orderBy: { id: 'asc' },
      take: 500,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const { id, title, clientCompany } of page) {
      if (!wrongCompany(clientCompany, title)) continue;
      try {
        const row = await prisma.upworkJob.findUnique({ where: { id } });
        if (!row || row.clientCompany !== clientCompany) continue;
        const read = readClient({
          title: row.title,
          description: row.description,
          history: row.clientHistory,
          reviewsText: row.clientReviewText,
          freelancerReviews: row.freelancerReviewText,
        });
        if (read.clientCompany) {
          // Only while it is as it was read: one typed meanwhile wins. Kept as the rules' own answer, for newer rules.
          await prisma.upworkJob.updateMany({
            where: { id, clientCompany },
            data: { clientCompany: read.clientCompany, rulesFacts: { ...((row.rulesFacts ?? {}) as Prisma.InputJsonObject), clientCompany: read.clientCompany } },
          });
        }
        const linked = await linkJob((await prisma.upworkJob.findUnique({ where: { id } })) ?? row);
        if (!wrongCompany(linked.clientCompany, linked.title)) healed += 1;
      } catch (err) {
        logger.warn({ err, jobId: id }, 'Upwork: a wrong company was not read again');
      }
    }
    if (page.length < 500) return healed;
    cursor = page[page.length - 1]!.id;
  }
}

const sameList = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Once at each start (2026-12-23, the client "Training"): an ordinary word kept as a client's name is taken off
 * the client records and their jobs. A job left with no name gets the one its own texts say. How many were mended.
 */
export async function healNames(): Promise<number> {
  let healed = 0;
  const clients = await prisma.upworkClient.findMany({ where: { OR: [{ name: { not: null } }, { names: { isEmpty: false } }] }, select: { id: true, name: true, names: true } });
  for (const { id, name, names } of clients) {
    if (!notAName(name) && !names.some(notAName)) continue;
    const good = names.filter((one) => !notAName(one));
    await prisma.upworkClient.update({ where: { id }, data: { names: good, ...(notAName(name) ? { name: good[0] ?? null } : {}) } });
  }
  const jobs = await prisma.upworkJob.findMany({ where: { OR: [{ clientName: { not: null } }, { clientNames: { isEmpty: false } }] }, select: { id: true, clientName: true, clientNames: true } });
  for (const { id, clientName, clientNames } of jobs) {
    if (!notAName(clientName) && !clientNames.some(notAName)) continue;
    try {
      const row = await prisma.upworkJob.findUniqueOrThrow({ where: { id } });
      let good = row.clientNames.filter((one) => !notAName(one));
      if (!good.length && (!row.clientName || notAName(row.clientName))) {
        good = readClient({
          title: row.title,
          description: row.description,
          history: row.clientHistory,
          reviewsText: row.clientReviewText,
          freelancerReviews: row.freelancerReviewText,
        }).clientNames;
      }
      const data = { clientNames: good, clientName: notAName(row.clientName) ? (good[0] ?? null) : row.clientName };
      // The rules' own answer stays theirs, for newer rules.
      const facts = (row.rulesFacts ?? null) as Prisma.InputJsonObject | null;
      const byRules = facts && sameList(facts['clientNames'], row.clientNames);
      const written = await prisma.upworkJob.update({ where: { id }, data: { ...data, ...(byRules ? { rulesFacts: { ...facts, ...data } } : {}) } });
      if (data.clientName !== row.clientName) await linkJob(written);
      healed += 1;
    } catch (err) {
      logger.warn({ err, jobId: id }, 'Upwork: a wrong name was not taken off');
    }
  }
  return healed;
}

/** In the background from the server's start: a batch every 10 seconds while there are jobs to read. */
export function startClientReread(): void {
  let running = false;
  let idleUntil = 0;
  let toHeal = true;
  const tick = async () => {
    if (running || Date.now() < idleUntil) return;
    running = true;
    try {
      const count = await rereadJobs();
      if (count < BATCH) {
        if (toHeal) {
          toHeal = false;
          const healed = await healCompanies();
          if (healed) logger.info({ healed }, 'Upwork: wrong companies replaced from the jobs’ own texts');
          const names = await healNames();
          if (names) logger.info({ names }, 'Upwork: ordinary words taken off the clients’ names');
          const reviewed = await backfillReviews();
          if (reviewed) logger.info({ reviewed }, 'Upwork: clients whose reviews were taken from their saved jobs');
        }
        idleUntil = Date.now() + IDLE_MS;
      }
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
