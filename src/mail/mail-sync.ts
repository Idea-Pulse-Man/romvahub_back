import { env } from '../env.js';
import { logger } from '../logger.js';
import { syncAll } from './mail.service.js';

/** How often every connected Outlook is read. betaR's code requests read at once, on top of this. */
const EVERY_MS = 2 * 60 * 1000;

/**
 * Read the connected mailboxes every couple of minutes. Off in tests, with
 * MAIL_SYNC=false, and in the desktop app's own local server (the VPS does it,
 * once, for everyone).
 */
export function startMailSync(): void {
  if (env.NODE_ENV === 'test' || !env.MAIL_SYNC || process.env.ROMVA_SPACE_DESKTOP === '1') return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await syncAll();
    } catch (error) {
      logger.error({ err: error }, 'Mail: reading the mailboxes failed');
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 20_000).unref();
  setInterval(() => void tick(), EVERY_MS).unref();
}
