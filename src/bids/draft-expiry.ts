import { prisma } from '../prisma.js';
import { logger } from '../logger.js';
import { CLEANUP_DEFAULTS } from '../settings/cleanup-days.js';

/**
 * Expire stale Drafts once a day.
 *
 * At the start of each day (US Eastern, the same calendar `bidDate` uses), a
 * Draft whose posting went up more than its owner's days ago is marked
 * Expired: a job left that long has usually had its applicants, and applying
 * late is wasted work. Each user sets those days on Preferences
 * (`draftExpireDays`, default 5, or never). Only Drafts are touched; anything
 * already applied to, skipped or closed keeps its status, and a Draft with no
 * known posting time is left alone.
 *
 * The check runs once at startup, then every few minutes looks at whether the
 * Eastern date has changed since the last run. That survives DST shifts, a
 * server that slept through midnight, and a restart mid-day, and running it
 * twice is harmless.
 */

const TIME_ZONE = 'America/New_York';
const CHECK_EVERY_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function easternDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Mark every Draft posted more than its owner's days before `now` as Expired. Returns how many. */
export async function expireStaleDrafts(now: Date = new Date()): Promise<number> {
  const expire = async (days: number, owner: object) => {
    const { count } = await prisma.bid.updateMany({
      where: { status: 'DRAFT', postedAt: { lt: new Date(now.getTime() - days * DAY_MS) }, user: owner },
      data: { status: 'EXPIRED' },
    });
    return count;
  };
  // Users with no settings row have the default; the others, one run per number of days set.
  let total = await expire(CLEANUP_DEFAULTS.draftExpireDays, { settings: { is: null } });
  const groups = await prisma.settings.groupBy({ by: ['draftExpireDays'], where: { draftExpireDays: { not: null } } });
  for (const { draftExpireDays: days } of groups) {
    if (days !== null) total += await expire(days, { settings: { is: { draftExpireDays: days } } });
  }
  return total;
}

export function startDraftExpiry(): void {
  let lastRunDate: string | null = null;
  let running = false;

  const tick = async () => {
    const now = new Date();
    const today = easternDate(now);
    if (running || today === lastRunDate) return;
    running = true;
    try {
      const count = await expireStaleDrafts(now);
      lastRunDate = today;
      logger.info({ count, date: today }, 'Expired Drafts posted more than their owner\'s days ago');
    } catch (err) {
      // Left unset so the next check tries again.
      logger.error({ err }, 'Could not expire stale Drafts');
    } finally {
      running = false;
    }
  };

  void tick();
  const timer = setInterval(() => void tick(), CHECK_EVERY_MS);
  timer.unref();
}
