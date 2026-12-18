/**
 * "Upwork changed its page?" (PLAN.md §3 D, 2026-12-18): Upwork changes its pages without warning, and
 * betaU then reads a job without, say, its client's country. After watch saves (every 5 minutes at most),
 * romva looks at the last 20 jobs betaU watches saved, every user's: a part that is usually there (80% or
 * more of the last 7 days' watch saves, 50 of them at least) and is missing from all 20 is said to the Super
 * Admin on Telegram, once a day per part, and said again only after it came back and went missing again.
 * Nothing changes in betaU.
 */
import { prisma } from '../prisma.js';
import { logger } from '../logger.js';
import type { Prisma } from '../generated/prisma/client.js';

type Where = Prisma.UpworkJobWhereInput;

/** The parts checked: what a watch's job has when betaU read the page well. */
const PARTS: Array<{ name: string; has: Where }> = [
  { name: 'title', has: { title: { not: '' } } },
  { name: 'description', has: { description: { not: '' } } },
  { name: 'pay', has: { payType: { not: null } } },
  { name: 'client country', has: { clientCountry: { not: null } } },
  { name: 'About the client', has: { clientAbout: { not: null } } },
  { name: 'reviews', has: { OR: [{ clientReviewText: { not: null } }, { clientHistory: { not: null } }] } },
];

const LAST = 20;
const USUAL = 0.8;
const MIN_WEEK = 50;
const CHECK_EVERY_MS = 5 * 60_000;
const ALERT_EVERY_MS = 24 * 60 * 60_000;

/** Telegram's line to the Super Admin(s); set by `telegram/upwork-alerts.ts`. */
export const pageHooks: { alert?: (line: string) => Promise<void> } = {};

/** Parts said missing, and when: said again a day later, or once back and missing again. */
const said = new Map<string, number>();
let lastCheck = 0;

/** After a watch saved jobs: the check, every 5 minutes at most. */
export function afterWatchSave(): void {
  if (Date.now() - lastCheck < CHECK_EVERY_MS) return;
  lastCheck = Date.now();
  void checkPage().catch((err: unknown) => logger.warn({ err }, 'Upwork: the page check failed'));
}

/** The parts missing from the last 20 watch saves though usually there; each is said (once a day). */
export async function checkPage(now = new Date()): Promise<string[]> {
  const last = await prisma.upworkJobUser.findMany({
    where: { source: 'watch' },
    orderBy: { createdAt: 'desc' },
    take: LAST,
    select: { id: true, jobId: true, job: { select: { betaUVersion: true } } },
  });
  if (last.length < LAST) return [];
  const ids = last.map((row) => row.jobId);
  // What is usual: the week's watch saves before these 20.
  const week: Prisma.UpworkJobUserWhereInput = {
    source: 'watch',
    createdAt: { gte: new Date(now.getTime() - 7 * 24 * 60 * 60_000) },
    id: { notIn: last.map((row) => row.id) },
  };
  const total = await prisma.upworkJobUser.count({ where: week });
  if (total < MIN_WEEK) return [];
  const missing: string[] = [];
  for (const part of PARTS) {
    const recent = await prisma.upworkJob.count({ where: { id: { in: ids }, ...part.has } });
    if (recent > 0) {
      said.delete(part.name);
      continue;
    }
    const usual = await prisma.upworkJobUser.count({ where: { ...week, job: part.has } });
    if (usual / total < USUAL) continue;
    missing.push(part.name);
    const at = said.get(part.name);
    if (at && now.getTime() - at < ALERT_EVERY_MS) continue;
    said.set(part.name, now.getTime());
    const version = last[0]?.job.betaUVersion;
    await pageHooks.alert?.(`Upwork changed its page? ${part.name} is empty in the last ${LAST} jobs${version ? ` (betaU ${version})` : ''}`);
  }
  return missing;
}
