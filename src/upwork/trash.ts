import { logger } from '../logger.js';
import { purgeOldTasks } from './ai-tasks.js';
import { purgeOldMailTasks } from './upwork-mail-tasks.js';
import { purgeOldMailAi } from './mail-ai.js';
import { TRASH_DAYS, purgeExpired } from './upwork.service.js';

const CHECK_EVERY_MS = 60 * 60_000;

/**
 * Every hour: the users' Upwork jobs that have been in the Trash for TRASH_DAYS
 * are removed for good, with the jobs nobody has any more, the questions for
 * an AI in a new tab made more than 7 days ago, and the emails betaU sent from
 * the browser more than 30 days ago (phase 3). Postgres reuses their room
 * at once (Storage → "Compact Upwork jobs" gives it back to the database).
 */
export function startUpworkTrash(): void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const count = await purgeExpired();
      if (count > 0) logger.info({ count, days: TRASH_DAYS }, 'Upwork jobs removed from the Trash for good');
      await purgeOldTasks();
      await purgeOldMailTasks();
      await purgeOldMailAi();
    } catch (err) {
      logger.error({ err }, 'Could not empty the Upwork Trash');
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), CHECK_EVERY_MS);
  timer.unref();
}
