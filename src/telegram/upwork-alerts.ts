/**
 * Upwork alerts: one short line to an Upwork user's own Telegram (Upwork → My
 * profile → Telegram), from their own bot, with the time (Eastern):
 *
 *   new jobs: 3 · React developer for… · Dec 3 15:42 EST   a betaU watch saved new jobs (one line every 5 minutes at most)
 *   contact found: React developer for… · …                Find contact info ended (to the user who started it)
 *   linkedin not found: React developer for… · …           Find LinkedIn ended
 *   credits low hunter: 4 left · …                         10% or less of the plan left, or none: once until they are back
 *   betaU stopped: the watched tab was closed · …          betaU's watch stopped by itself, or went quiet for 15 minutes
 *   betaU signed out: its token expired · …                romva refused betaU's token
 *   signout gemini · …                                     an AI's window is signed out (also: limited, verify human)
 *   key failed hunter · …                                  a key was refused (also: no credits, limited)
 *   restricted by admin · …                                an admin turned Restrict on (always sent; "restriction removed by admin" when off)
 *
 * Each user chooses which; all are on at first. The Super Admin can turn one
 * off for everybody. No links, codes or contact details are ever in a line.
 * These are per user; Remote alerts are per Profile (`alerts.ts`).
 */
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { ServiceUnavailableError } from '../http/errors.js';
import { searchHooks } from '../upwork/contact.service.js';
import { problemHooks } from '../upwork/problems.js';
import { CONTACT_SERVICES, isLow, keyHooks } from '../upwork/service-keys.js';
import { tokenHooks } from '../upwork/upwork-tokens.js';
import { pageHooks } from '../upwork/page-check.js';
import { jobHooks } from '../upwork/upwork.service.js';
import { watchHooks } from '../upwork/watch.js';
import { userHooks } from '../admin/users.service.js';
import { easternTime, offSwitches } from './alerts.js';
import { LINK_MS, botUsername, botView, linkCode, removeOwnBot, saveOwnBot, tokenOf } from './bots.js';
import { TelegramError, sendMessage } from './telegram.js';

export const UPWORK_ALERT_DEFAULTS = {
  /** A betaU watch saved new jobs. */
  newJobs: true,
  /** Find LinkedIn or Find contact info ended: found, or not found. */
  found: true,
  /** A contact service's credits are low or gone. */
  credits: true,
  /** betaU stopped watching by itself, or was signed out. */
  betaU: true,
  /** An AI platform or an API key could not be used: signed out, limited, refused, no credits. */
  problems: true,
};
export type UpworkSwitches = typeof UPWORK_ALERT_DEFAULTS;
export type UpworkSwitch = keyof UpworkSwitches;

export function upworkSwitchesOf(saved: unknown): UpworkSwitches {
  const stored = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>;
  const switches = { ...UPWORK_ALERT_DEFAULTS };
  for (const key of Object.keys(UPWORK_ALERT_DEFAULTS) as UpworkSwitch[]) {
    if (typeof stored[key] === 'boolean') switches[key] = stored[key] as boolean;
  }
  return switches;
}

/** The Super Admin's switches for Upwork: what is turned off for everybody. */
export async function upworkAllowed(): Promise<UpworkSwitches> {
  const row = await prisma.serverSettings.findUnique({ where: { id: 1 }, select: { telegramUpworkAlerts: true } });
  const stored = (row?.telegramUpworkAlerts && typeof row.telegramUpworkAlerts === 'object' ? row.telegramUpworkAlerts : {}) as Record<string, unknown>;
  return Object.fromEntries(Object.keys(UPWORK_ALERT_DEFAULTS).map((key) => [key, stored[key] !== false])) as UpworkSwitches;
}

const short = (text: string, max = 60) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

// ------------------------------------------------------------------ the user's Telegram (My profile)

const select = { telegramChatId: true, telegramName: true, telegramAlerts: true, telegramBotId: true, telegramBot: true } as const;

export async function upworkTelegram(userId: string) {
  const row = await prisma.upworkUserSettings.findUnique({ where: { userId }, select });
  const connected = Boolean(row?.telegramChatId && row.telegramBot);
  return {
    bot: botView(row?.telegramBot, { userId }),
    connected,
    name: connected ? (row?.telegramName ?? null) : null,
    alerts: upworkSwitchesOf(row?.telegramAlerts),
    off: offSwitches(await upworkAllowed()),
  };
}

async function settings(userId: string) {
  return prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId }, update: {}, select: { telegramBotId: true } });
}

export async function saveUpworkBot(userId: string, token: string) {
  const row = await settings(userId);
  const bot = await saveOwnBot({ userId }, row.telegramBotId, token);
  if (bot.id !== row.telegramBotId) {
    await prisma.upworkUserSettings.update({
      where: { userId },
      data: { telegramBotId: bot.id, telegramChatId: null, telegramName: null, telegramLinkCode: null, telegramLinkUntil: null },
    });
  }
  return upworkTelegram(userId);
}

export async function removeUpworkBot(userId: string) {
  const row = await settings(userId);
  await removeOwnBot({ userId }, row.telegramBotId);
  await prisma.upworkUserSettings.update({
    where: { userId },
    data: { telegramBotId: null, telegramChatId: null, telegramName: null, telegramLinkCode: null, telegramLinkUntil: null },
  });
  return upworkTelegram(userId);
}

export async function connectUpwork(userId: string): Promise<{ url: string; until: string }> {
  const row = await prisma.upworkUserSettings.findUnique({ where: { userId }, select: { telegramBot: true } });
  if (!row?.telegramBot?.enabled || !tokenOf(row.telegramBot)) {
    throw new ServiceUnavailableError('Add your own Telegram bot (from @BotFather) first.');
  }
  const username = await botUsername(row.telegramBot);
  const code = linkCode('u');
  const until = new Date(Date.now() + LINK_MS);
  await prisma.upworkUserSettings.update({ where: { userId }, data: { telegramLinkCode: code, telegramLinkUntil: until } });
  return { url: `https://t.me/${username}?start=${code}`, until: until.toISOString() };
}

export async function disconnectUpwork(userId: string): Promise<void> {
  await prisma.upworkUserSettings.updateMany({
    where: { userId },
    data: { telegramChatId: null, telegramName: null, telegramLinkCode: null, telegramLinkUntil: null },
  });
}

export async function saveUpworkSwitches(userId: string, input: Partial<UpworkSwitches>): Promise<UpworkSwitches> {
  const row = await prisma.upworkUserSettings.findUnique({ where: { userId }, select: { telegramAlerts: true } });
  const alerts = upworkSwitchesOf({ ...upworkSwitchesOf(row?.telegramAlerts), ...input });
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, telegramAlerts: alerts }, update: { telegramAlerts: alerts } });
  return alerts;
}

/** The bot's Start with an Upwork user's code: that chat becomes theirs. Returns their name, or null for an old code. */
export async function connectUpworkChat(botRowId: string, code: string, chatId: string, name: string | null): Promise<string | null> {
  const row = await prisma.upworkUserSettings.findFirst({
    where: { telegramLinkCode: code, telegramLinkUntil: { gt: new Date() }, telegramBotId: botRowId },
    select: { userId: true, user: { select: { email: true, profile: { select: { firstName: true, lastName: true } } } } },
  });
  if (!row) return null;
  await prisma.upworkUserSettings.update({
    where: { userId: row.userId },
    data: { telegramChatId: chatId, telegramName: name, telegramLinkCode: null, telegramLinkUntil: null },
  });
  logger.info({ userId: row.userId }, 'Telegram: Upwork user connected');
  return [row.user.profile?.firstName, row.user.profile?.lastName].filter(Boolean).join(' ') || row.user.email;
}

/** /stop in a bot: the Upwork users whose alerts went to that chat. */
export async function stopUpworkChats(botRowId: string, chatId: string): Promise<number> {
  const { count } = await prisma.upworkUserSettings.updateMany({
    where: { telegramChatId: chatId, telegramBotId: botRowId },
    data: { telegramChatId: null, telegramName: null },
  });
  return count;
}

// ------------------------------------------------------------------ sending

async function recipient(userId: string) {
  const row = await prisma.upworkUserSettings.findUnique({ where: { userId }, select: { telegramChatId: true, telegramAlerts: true, telegramBot: true } });
  if (!row?.telegramChatId || !row.telegramBot?.enabled) return null;
  const token = tokenOf(row.telegramBot);
  if (!token) return null;
  const own = upworkSwitchesOf(row.telegramAlerts);
  const allowed = await upworkAllowed();
  const switches = Object.fromEntries((Object.keys(own) as UpworkSwitch[]).map((key) => [key, own[key] && allowed[key]])) as UpworkSwitches;
  return { chatId: row.telegramChatId, token, switches };
}

/** One line to the user, when their Telegram is connected and that alert is on. A chat that blocked the bot is disconnected. */
export async function sendUpwork(userId: string, alert: UpworkSwitch | null, line: string): Promise<boolean> {
  const to = await recipient(userId);
  if (!to || (alert && !to.switches[alert])) return false;
  try {
    await sendMessage(to.token, to.chatId, `${line} · ${easternTime()}`);
    return true;
  } catch (error) {
    if (error instanceof TelegramError && (error.status === 403 || /chat not found/i.test(error.message))) {
      await prisma.upworkUserSettings.updateMany({ where: { userId, telegramChatId: to.chatId }, data: { telegramChatId: null, telegramName: null } });
    }
    logger.warn({ userId, why: error instanceof Error ? error.message : String(error) }, 'Telegram: an Upwork alert was not sent');
    return false;
  }
}

/** Send test. */
export async function testUpwork(userId: string): Promise<void> {
  if (!(await sendUpwork(userId, null, 'test alert · Upwork'))) throw new ServiceUnavailableError('Your Telegram is not connected, or the bot could not send.');
}

// ------------------------------------------------------------------ the alerts

/** New jobs from a watch: counted, and sent by `flushNewJobs` (one line every 5 minutes at most). */
jobHooks.watchSaved = async (userId, titles) => {
  const to = await recipient(userId);
  if (!to?.switches.newJobs || titles.length === 0) return;
  const row = await prisma.upworkUserSettings.findUnique({ where: { userId }, select: { newJobsPending: true } });
  await prisma.upworkUserSettings.update({
    where: { userId },
    data: { newJobsPending: { increment: titles.length }, ...(row?.newJobsPending ? {} : { newJobsTitle: short(titles[0]!) }) },
  });
};

const NEW_JOBS_GAP_MS = 5 * 60_000;

export async function flushNewJobs(now = new Date()): Promise<number> {
  const due = await prisma.upworkUserSettings.findMany({
    where: { newJobsPending: { gt: 0 }, OR: [{ newJobsSentAt: null }, { newJobsSentAt: { lt: new Date(now.getTime() - NEW_JOBS_GAP_MS) } }] },
    select: { userId: true, newJobsPending: true, newJobsTitle: true },
  });
  let sent = 0;
  for (const row of due) {
    const { count } = await prisma.upworkUserSettings.updateMany({
      where: { userId: row.userId, newJobsPending: row.newJobsPending },
      data: { newJobsPending: 0, newJobsTitle: null, newJobsSentAt: now },
    });
    if (count !== 1) continue;
    const line = `new jobs: ${row.newJobsPending}${row.newJobsTitle ? ` · ${row.newJobsTitle}` : ''}`;
    if (await sendUpwork(row.userId, 'newJobs', line)) sent += 1;
  }
  return sent;
}

searchHooks.ended = async ({ userId, kind, status, title }) => {
  await sendUpwork(userId, 'found', `${kind} ${status === 'found' ? 'found' : 'not found'}: ${short(title)}`);
};

keyHooks.creditsRead = async (row) => {
  if (!(CONTACT_SERVICES as readonly string[]).includes(row.service)) return;
  const low = isLow(row);
  if (low && !row.lowSentAt) {
    const line = (row.remaining ?? 0) <= 0 ? `credits finished ${row.service}` : `credits low ${row.service}: ${Math.floor(row.remaining ?? 0)} left`;
    if (await sendUpwork(row.userId, 'credits', line)) {
      await prisma.userServiceKey.update({ where: { id: row.id }, data: { lowSentAt: new Date() } });
    }
  } else if (!low && row.lowSentAt) {
    await prisma.userServiceKey.update({ where: { id: row.id }, data: { lowSentAt: null } });
  }
};

watchHooks.stopped = async ({ userId, reason }) => {
  await sendUpwork(userId, 'betaU', `betaU stopped: ${short(reason, 100)}`);
};

tokenHooks.signedOut = async ({ userId, reason }) => {
  await sendUpwork(userId, 'betaU', `betaU signed out: ${short(reason, 100)}`);
};

/** PLAN.md §3 D: "Upwork changed its page?" to every active Super Admin (their Upwork Telegram, the betaU alerts). */
pageHooks.alert = async (line) => {
  const admins = await prisma.user.findMany({ where: { superAdmin: true, status: 'ACTIVE' }, select: { id: true } });
  for (const admin of admins) await sendUpwork(admin.id, 'betaU', line);
};

/** A problem with an AI or a key: sent once (`problemsSent`), until it works again. */
problemHooks.failed = async (userId, problem, name) => {
  const key = `${problem}:${name}`;
  const row = await prisma.upworkUserSettings.findUnique({ where: { userId }, select: { problemsSent: true } });
  const sent = (row?.problemsSent && typeof row.problemsSent === 'object' && !Array.isArray(row.problemsSent) ? row.problemsSent : {}) as Record<string, string>;
  if (sent[key]) return;
  if (!(await sendUpwork(userId, 'problems', `${problem} ${name}`))) return;
  await prisma.upworkUserSettings.update({ where: { userId }, data: { problemsSent: { ...sent, [key]: new Date().toISOString() } } });
};

problemHooks.works = async (userId, name) => {
  const row = await prisma.upworkUserSettings.findUnique({ where: { userId }, select: { problemsSent: true } });
  const sent = (row?.problemsSent && typeof row.problemsSent === 'object' && !Array.isArray(row.problemsSent) ? row.problemsSent : {}) as Record<string, string>;
  const left = Object.fromEntries(Object.entries(sent).filter(([key]) => !key.endsWith(`:${name}`)));
  if (Object.keys(left).length === Object.keys(sent).length) return;
  await prisma.upworkUserSettings.update({ where: { userId }, data: { problemsSent: left } });
};

/** The admin turned the user's Restrict on or off: always sent (no switch), when their Telegram is connected. */
userHooks.restrictChanged = async (userId, restricted) => {
  await sendUpwork(userId, null, restricted ? 'restricted by admin' : 'restriction removed by admin');
};

export function startUpworkAlerts(): void {
  const timer = setInterval(() => {
    void flushNewJobs().catch((err: unknown) => logger.error({ err }, 'Telegram: new jobs could not be sent'));
  }, 60_000);
  timer.unref();
}
