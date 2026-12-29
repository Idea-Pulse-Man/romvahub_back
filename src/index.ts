import { createApp } from './app.js';
import { env } from './env.js';
import { logger } from './logger.js';
import { prisma } from './prisma.js';
import { startAutoMakeWatcher } from './local/auto-make-watcher.js';
import { startDraftExpiry } from './bids/draft-expiry.js';
import { startResumeFolderCleanup } from './resume/store/cleanup.js';
import { startJobCheckBackfill } from './bids/job-check-backfill.js';
import { startMailSync } from './mail/mail-sync.js';
import { startTelegramBot } from './telegram/link.js';
import { startUpworkTrash } from './upwork/trash.js';
import { startClientReread } from './upwork/client-reread.js';
import { startWatchCheck } from './upwork/watch.js';
import { startBetaULogCleanup } from './upwork/betau-logs.js';
import { startWorkLogCleanup } from './upwork/work-log.js';
import { startUpworkAlerts } from './telegram/upwork-alerts.js';
import { startQuickFind } from './upwork/linkedin.service.js';
import { startClientRelink } from './upwork/clients.js';
import { startMailQueue } from './upwork/mail-compose.js';
import { startAutoFollow } from './upwork/auto-follow.js';
import { startInboxReader } from './upwork/mail-imap.js';
import { clearStuckApplies } from './upwork/proposal.service.js';

const app = createApp();

const server = app.listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, env: env.NODE_ENV },
    `RemoteOps API listening on http://localhost:${env.PORT} (docs at /docs)`,
  );
  // Resumes for applications filed elsewhere (the scraper posts to the
  // deployed API, which cannot drive Chrome). Off unless CHATGPT_AUTO_MAKE=true.
  startAutoMakeWatcher();
  // Each morning (Eastern): Drafts posted more than their owner's days ago (default 5) become Expired.
  startDraftExpiry();
  // Each night: the Resume folder's Word and PDF copies follow the status rules.
  startResumeFolderCleanup();
  // Once: the job check (apply platform, recruiter) for applications not yet checked.
  startJobCheckBackfill();
  // Every couple of minutes: the Profiles' Outlook (codes for betaR, replies to applications).
  startMailSync();
  // Telegram alerts: the bot's messages (a Profile's person pressing Start). Off without TELEGRAM_BOT_TOKEN.
  startTelegramBot();
  // Every hour: Upwork jobs in the Trash for 10 days are removed for good.
  startUpworkTrash();
  // betaU watches with no word for 15 minutes: "betaU stopped" (Telegram).
  startWatchCheck();
  // betaU's log lines older than 30 days are deleted.
  startBetaULogCleanup();
  // The users' work log: steps older than 90 days are deleted.
  startWorkLogCleanup();
  // Every minute: "new jobs" from the betaU watches, one line every 5 minutes at most.
  startUpworkAlerts();
  // Each job a user saves: the people known without AI, then a quick (light) AI search.
  startQuickFind();
  // A minute after start: the last 30 days' Upwork jobs linked to their clients again (same person, same post).
  startClientRelink();
  // Every 10 seconds while some are left: jobs read by older client rules read again by romva's (PLAN.md §3 B).
  startClientReread();
  // Every 15 seconds: Compose emails queued one by one, within each mailbox's daily limit (PLAN.md §4 phase 2).
  startMailQueue();
  // Every minute: auto follow-ups whose time came (PLAN.md §9); every 5 minutes: app-password Inboxes read by IMAP.
  startAutoFollow();
  startInboxReader();
  // An email "Run all + Apply by email" was sending when the server stopped: no longer waited for.
  void clearStuckApplies().catch((error: unknown) => logger.warn({ err: error }, 'Stuck Run all emails not cleared'));
});

/**
 * Stop accepting connections, let in-flight requests finish, then close the
 * database pool. Without this an orchestrator's SIGTERM kills requests midway.
 */
async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Shutting down');

  const timeout = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit.');
    process.exit(1);
  }, 10_000);
  timeout.unref();

  server.close(async (error) => {
    if (error) logger.error({ err: error }, 'Error while closing the HTTP server');
    await prisma.$disconnect();
    process.exit(error ? 1 : 0);
  });
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

// Run by the desktop app: it holds this process's stdin open for as long as it
// is running. When the app quits — or crashes — the pipe closes, and the server
// shuts down cleanly rather than being left running with nothing in front of it.
// (Windows has no SIGTERM to send a child, so this is the graceful path there.)
if (process.env.ROMVA_SPACE_DESKTOP === '1') {
  process.stdin.resume();
  process.stdin.on('end', () => void shutdown('desktop app closed'));
}

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  process.exit(1);
});
