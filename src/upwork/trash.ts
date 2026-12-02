import { logger } from '../logger.js';
import { TRASH_DAYS, purgeExpired } from './upwork.service.js';

const CHECK_EVERY_MS = 60 * 60_000;

/**
 * Every hour: the Upwork jobs that have been in the Trash for TRASH_DAYS are
 * removed for good. Postgres reuses their room at once (Storage → "Compact
 * Upwork jobs" gives it back to the database).
 */
export function startUpworkTrash(): void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const count = await purgeExpired();
      if (count > 0) logger.info({ count, days: TRASH_DAYS }, 'Upwork jobs removed from the Trash for good');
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
