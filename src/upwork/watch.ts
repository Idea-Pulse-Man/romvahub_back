/**
 * betaU's watch, as romva sees it: betaU says every minute that it is watching
 * (POST /api/upwork/watch), and once when it stops. A stop the user pressed
 * says nothing; any other stop (the watched tab was closed, signed out of
 * Upwork) is a "betaU stopped" alert for the token's user. No word for 15
 * minutes while watching (Chrome closed, the computer asleep) is one too.
 * A token romva refuses is "betaU signed out" (`upwork-tokens.ts`).
 */
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import type { WatchBeatInput } from './upwork.schemas.js';

const SILENT_MS = 15 * 60_000;
const CHECK_EVERY_MS = 5 * 60_000;

/** Telegram's "betaU stopped"; set by `telegram/upwork-alerts.ts`. */
export const watchHooks: { stopped?: (event: { userId: string; reason: string }) => Promise<void> } = {};

async function stopped(userId: string, reason: string) {
  if (!watchHooks.stopped) return;
  await watchHooks.stopped({ userId, reason }).catch((error: unknown) =>
    logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Upwork: a betaU alert was not sent'),
  );
}

export async function watchBeat(user: { id: string; tokenId: string }, input: WatchBeatInput): Promise<void> {
  const now = new Date();
  if (input.watching) {
    const token = await prisma.upworkToken.findUnique({ where: { id: user.tokenId }, select: { watchingSince: true } });
    await prisma.upworkToken.update({
      where: { id: user.tokenId },
      data: { watchingSince: token?.watchingSince ?? now, watchSeenAt: now, watchAlertAt: null },
    });
    return;
  }
  const { count } = await prisma.upworkToken.updateMany({
    where: { id: user.tokenId, watchingSince: { not: null } },
    data: { watchingSince: null, watchSeenAt: now },
  });
  if (count === 1 && !input.byUser) await stopped(user.id, input.reason?.trim() || 'the watch stopped');
}

/** Watches with no word for 15 minutes: one alert each, and no longer counted as watching. */
export async function checkSilentWatches(now = new Date()): Promise<number> {
  const silent = await prisma.upworkToken.findMany({
    where: { watchingSince: { not: null }, watchSeenAt: { lt: new Date(now.getTime() - SILENT_MS) }, watchAlertAt: null },
    select: { id: true, userId: true },
  });
  for (const token of silent) {
    const { count } = await prisma.upworkToken.updateMany({
      where: { id: token.id, watchAlertAt: null },
      data: { watchAlertAt: now, watchingSince: null },
    });
    if (count === 1) await stopped(token.userId, 'no word from betaU for 15 minutes (is its Chrome closed?)');
  }
  return silent.length;
}

export function startWatchCheck(): void {
  const timer = setInterval(() => {
    void checkSilentWatches().catch((err: unknown) => logger.error({ err }, 'Upwork: the betaU watch check failed'));
  }, CHECK_EVERY_MS);
  timer.unref();
}
