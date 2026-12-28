/**
 * betaU's logs on romva (2026-12-22, the user: "save all logs on betaU watch … top admin can download").
 *
 * betaU 3.1.0+ sends every line of its log once a minute (POST /betau-logs, with its token): what a watch did, the
 * AI windows, the saves and every error. A line is kept once (`install` + `n`: betaU sends a batch again when it did
 * not hear back) and for 30 days. Only the Super Admin sees them: a text file, by user and browser, oldest first.
 * A download marks its lines (2026-12-23), so "Download new" never gives a line twice; they stay for "Download all".
 */
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import type { BetaULogsInput } from './upwork.schemas.js';

export const KEEP_LOG_DAYS = 30;
const DAY_MS = 86_400_000;
const CLEAN_EVERY_MS = 6 * 60 * 60_000;
/** The lines read at a time for a download. */
const PAGE = 2_000;

/** One line, whatever was in it: no line breaks (a line stays one line) and no NUL (PostgreSQL refuses it). */
// eslint-disable-next-line no-control-regex
const oneLine = (text: string, max: number) => text.replace(/[\s\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim().slice(0, max);

export async function saveLogs(user: { id: string; tokenId: string }, version: string | null, input: BetaULogsInput): Promise<number> {
  const { count } = await prisma.upworkBetauLog.createMany({
    data: input.entries.map((entry) => ({
      userId: user.id,
      tokenId: user.tokenId,
      install: input.install,
      n: entry.n,
      version,
      at: new Date(entry.at),
      kind: oneLine(entry.kind, 20) || 'info',
      text: oneLine(entry.text, 4_000),
      url: entry.url ? oneLine(entry.url, 1_000) : null,
    })),
    skipDuplicates: true,
  });
  return count;
}

const nameOf = (user: { email: string; profile: { firstName: string | null; lastName: string | null } | null }) =>
  [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.email;

const userSelect = { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } as const;

/** For the Super Admin's card: who has lines, how many, how many not downloaded yet, and the newest one's time. */
export async function logUsers() {
  const [groups, fresh] = await Promise.all([
    prisma.upworkBetauLog.groupBy({ by: ['userId'], _count: { _all: true }, _max: { at: true } }),
    prisma.upworkBetauLog.groupBy({ by: ['userId'], where: { downloadedAt: null }, _count: { _all: true } }),
  ]);
  const newLines = new Map(fresh.map((g) => [g.userId, g._count._all]));
  const users = await prisma.user.findMany({ where: { id: { in: groups.map((g) => g.userId) } }, select: userSelect });
  const byId = new Map(users.map((user) => [user.id, user]));
  return {
    keepDays: KEEP_LOG_DAYS,
    users: groups
      .flatMap((g) => {
        const user = byId.get(g.userId);
        return user ? [{ id: user.id, email: user.email, name: nameOf(user), lines: g._count._all, new: newLines.get(g.userId) ?? 0, lastAt: g._max.at?.toISOString() ?? null }] : [];
      })
      .sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? '')),
  };
}

const stamp = (at: Date) => at.toISOString().replace('T', ' ').slice(0, 19);

/**
 * The file, a piece at a time (a month of every user can be large): each user's browsers, oldest line first.
 * `onlyNew`: every line not downloaded before, whatever its day; else the last `days`. Its lines are marked at the
 * very end, before the file closes: a download that stopped halfway marks nothing.
 */
export async function* logFile(filter: { userId?: string; days: number; onlyNew?: boolean }, now = new Date()): AsyncGenerator<string> {
  const since = new Date(now.getTime() - filter.days * DAY_MS);
  const where = {
    ...(filter.onlyNew ? { downloadedAt: null } : { at: { gte: since } }),
    ...(filter.userId ? { userId: filter.userId } : {}),
  };
  const given: string[] = [];
  const browsers = await prisma.upworkBetauLog.groupBy({ by: ['userId', 'install'], where, _count: { _all: true }, _max: { at: true } });
  const [users, tokens] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: browsers.map((b) => b.userId) } }, select: userSelect }),
    prisma.upworkToken.findMany({ where: { userId: { in: browsers.map((b) => b.userId) } }, select: { id: true, label: true } }),
  ]);
  const byId = new Map(users.map((user) => [user.id, user]));
  const labels = new Map(tokens.map((token) => [token.id, token.label]));
  const email = (id: string) => byId.get(id)?.email ?? id;
  browsers.sort((a, b) => email(a.userId).localeCompare(email(b.userId)) || a.install.localeCompare(b.install));

  const which = filter.onlyNew ? 'only lines not downloaded before' : `the last ${filter.days} day${filter.days === 1 ? '' : 's'}`;
  yield `betaU logs · made ${stamp(now)} UTC · ${which} · every time is UTC\n`;
  yield 'time | kind | betaU version | what happened | page\n';
  if (!browsers.length) yield filter.onlyNew ? '\nNo new lines.\n' : '\nNo lines in this time.\n';
  for (const { userId, install, _count } of browsers) {
    yield `\n===== ${email(userId)} · browser ${install.slice(0, 8)} · ${_count._all} lines =====\n`;
    let after: string | undefined;
    let token: string | null | undefined;
    for (;;) {
      const rows = await prisma.upworkBetauLog.findMany({
        where: { ...where, userId, install },
        orderBy: [{ at: 'asc' }, { n: 'asc' }],
        take: PAGE,
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
      });
      let text = '';
      for (const row of rows) {
        given.push(row.id);
        // Its token's name ("Office PC") says which computer it is.
        if (row.tokenId !== token) {
          token = row.tokenId;
          text += `--- token: ${(token && labels.get(token)) || 'removed'}\n`;
        }
        text += `${stamp(row.at)} | ${row.kind} | ${row.version ?? '?'} | ${row.text}${row.url ? ` | ${row.url}` : ''}\n`;
      }
      if (text) yield text;
      if (rows.length < PAGE) break;
      after = rows.at(-1)?.id;
    }
  }
  for (let i = 0; i < given.length; i += PAGE) {
    await prisma.upworkBetauLog.updateMany({ where: { id: { in: given.slice(i, i + PAGE) } }, data: { downloadedAt: now } });
  }
}

/** Lines older than 30 days are deleted. */
export async function cleanLogs(now = new Date()): Promise<number> {
  const { count } = await prisma.upworkBetauLog.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - KEEP_LOG_DAYS * DAY_MS) } } });
  return count;
}

export function startBetaULogCleanup(): void {
  const clean = () => void cleanLogs().catch((err: unknown) => logger.error({ err }, 'Upwork: old betaU logs were not removed'));
  clean();
  setInterval(clean, CLEAN_EVERY_MS).unref();
}
