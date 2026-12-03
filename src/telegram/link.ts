/**
 * A Profile's Telegram (Edit Profile → Telegram): the Profile's own bot (from
 * @BotFather), and the one person its alerts go to. Connect gives a one-time
 * t.me link to that bot; the person presses Start, the bot's reader sees it
 * (`bots.ts`) and that chat becomes the Profile's. Connecting again replaces
 * it; /stop in the bot, or Disconnect, ends it. A Profile without a bot gets
 * no alerts. Upwork users connect the same way (`upwork-alerts.ts`).
 */
import type { Actor } from '../auth/actor.js';
import { env } from '../env.js';
import { ServiceUnavailableError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { assertProfileAccess } from '../profiles/profile-prompts.service.js';
import { deliver, offSwitches, remoteAllowed, switchesOf, type AlertSwitches } from './alerts.js';
import {
  LINK_MS,
  botUsername,
  botView,
  importEnvBot,
  linkCode,
  removeOwnBot,
  saveOwnBot,
  startBotReaders,
  syncReaders,
  tokenOf,
  type ReadingBot,
} from './bots.js';
import * as telegram from './telegram.js';
import { connectUpworkChat, stopUpworkChats } from './upwork-alerts.js';

export interface ProfileTelegramView {
  bot: ReturnType<typeof botView>;
  connected: boolean;
  /** The person's name in Telegram (@name, else first and last name). */
  name: string | null;
  alerts: AlertSwitches;
  /** Alerts the Super Admin turned off for everybody. */
  off: Array<keyof AlertSwitches>;
}

const select = { telegramChatId: true, telegramName: true, telegramAlerts: true, telegramBotId: true, telegramBot: true } as const;

export async function profileTelegram(actor: Actor, profileId: string): Promise<ProfileTelegramView> {
  await assertProfileAccess(actor, profileId);
  const row = await prisma.profile.findUnique({ where: { id: profileId }, select });
  const connected = Boolean(row?.telegramChatId && row.telegramBot);
  return {
    bot: botView(row?.telegramBot, { profileId }),
    connected,
    name: connected ? (row?.telegramName ?? null) : null,
    alerts: switchesOf(row?.telegramAlerts),
    off: offSwitches(await remoteAllowed()),
  };
}

/** The Profile's own bot, or a new token for it. */
export async function saveProfileBot(actor: Actor, profileId: string, token: string): Promise<ProfileTelegramView> {
  await assertProfileAccess(actor, profileId);
  const row = await prisma.profile.findUniqueOrThrow({ where: { id: profileId }, select: { telegramBotId: true } });
  const bot = await saveOwnBot({ profileId }, row.telegramBotId, token);
  if (bot.id !== row.telegramBotId) {
    await prisma.profile.update({
      where: { id: profileId },
      data: { telegramBotId: bot.id, telegramChatId: null, telegramName: null, telegramLinkCode: null, telegramLinkUntil: null },
    });
  }
  return profileTelegram(actor, profileId);
}

/** No bot for this Profile any more (its own is removed; one the Super Admin gave is only let go). */
export async function removeProfileBot(actor: Actor, profileId: string): Promise<ProfileTelegramView> {
  await assertProfileAccess(actor, profileId);
  const row = await prisma.profile.findUniqueOrThrow({ where: { id: profileId }, select: { telegramBotId: true } });
  await removeOwnBot({ profileId }, row.telegramBotId);
  await prisma.profile.update({
    where: { id: profileId },
    data: { telegramBotId: null, telegramChatId: null, telegramName: null, telegramLinkCode: null, telegramLinkUntil: null },
  });
  await prisma.telegramAlert.deleteMany({ where: { profileId } });
  return profileTelegram(actor, profileId);
}

/** Connect: the bot's link with a fresh one-time code (the last one stops working). */
export async function connectLink(actor: Actor, profileId: string): Promise<{ url: string; until: string }> {
  await assertProfileAccess(actor, profileId);
  const row = await prisma.profile.findUniqueOrThrow({ where: { id: profileId }, select: { telegramBot: true } });
  if (!row.telegramBot?.enabled || !tokenOf(row.telegramBot)) {
    throw new ServiceUnavailableError('This Profile has no Telegram bot yet. Add its own bot (from @BotFather) first.');
  }
  const username = await botUsername(row.telegramBot);
  const code = linkCode('p');
  const until = new Date(Date.now() + LINK_MS);
  await prisma.profile.update({ where: { id: profileId }, data: { telegramLinkCode: code, telegramLinkUntil: until } });
  return { url: `https://t.me/${username}?start=${code}`, until: until.toISOString() };
}

export async function disconnect(actor: Actor, profileId: string): Promise<void> {
  await assertProfileAccess(actor, profileId);
  await prisma.profile.update({
    where: { id: profileId },
    data: { telegramChatId: null, telegramName: null, telegramLinkCode: null, telegramLinkUntil: null },
  });
  await prisma.telegramAlert.deleteMany({ where: { profileId } });
}

export async function saveSwitches(actor: Actor, profileId: string, input: Partial<AlertSwitches>): Promise<AlertSwitches> {
  await assertProfileAccess(actor, profileId);
  const row = await prisma.profile.findUnique({ where: { id: profileId }, select: { telegramAlerts: true } });
  const alerts = switchesOf({ ...switchesOf(row?.telegramAlerts), ...input });
  await prisma.profile.update({ where: { id: profileId }, data: { telegramAlerts: alerts } });
  return alerts;
}

/** Send test: a line like the real ones, to see it arrive. */
export async function sendTest(actor: Actor, profileId: string): Promise<void> {
  await assertProfileAccess(actor, profileId);
  const row = await prisma.profile.findUnique({
    where: { id: profileId },
    select: { telegramChatId: true, telegramAlerts: true, telegramBot: true, firstName: true, lastName: true },
  });
  const token = tokenOf(row?.telegramBot);
  if (!row?.telegramChatId || !token) throw new ServiceUnavailableError('This Profile has no Telegram connected.');
  const name = `${row.firstName} ${row.lastName}`.trim() || 'this Profile';
  await deliver({ profileId, chatId: row.telegramChatId, token, switches: switchesOf(row.telegramAlerts) }, `test alert · ${name}`);
}

// ---------------------------------------------------------------------------- the bots' messages

type TelegramFrom = NonNullable<NonNullable<telegram.TelegramUpdate['message']>['from']>;

export function personName(from: TelegramFrom | undefined): string | null {
  if (!from) return null;
  if (from.username) return `@${from.username}`;
  const name = `${from.first_name ?? ''} ${from.last_name ?? ''}`.trim();
  return name || null;
}

/** One message to a bot: Start with a code, /stop, or anything else (how to connect). */
export async function handleUpdate(bot: ReadingBot, update: telegram.TelegramUpdate): Promise<void> {
  const message = update.message;
  if (!message?.chat || typeof message.text !== 'string') return;
  const chatId = String(message.chat.id);
  const reply = (text: string) =>
    telegram.sendMessage(bot.token, chatId, text).catch((error: unknown) =>
      logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Telegram: could not answer in the bot'),
    );
  if (message.chat.type !== 'private') {
    await reply('romva.space alerts go to one person: open this bot in a private chat.');
    return;
  }
  const text = message.text.trim();

  const start = /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{1,64}))?\s*$/i.exec(text);
  if (start) {
    const code = start[1];
    if (code?.startsWith('u')) {
      const user = await connectUpworkChat(bot.id, code, chatId, personName(message.from));
      await reply(
        user
          ? `Connected: Upwork alerts for ${user} come here, like "new jobs: 3 · React developer… · Dec 3 15:42 EST". Send /stop to end them.`
          : 'This link is old or was used already. On romva.space open Upwork → My profile → Telegram and press Connect Telegram again.',
      );
      return;
    }
    const profile = code
      ? await prisma.profile.findFirst({
          where: { telegramLinkCode: code, telegramLinkUntil: { gt: new Date() }, telegramBotId: bot.id },
          select: { id: true, firstName: true, lastName: true },
        })
      : null;
    if (!profile) {
      await reply('This link is old or was used already. On romva.space open Edit Profile → Telegram and press Connect Telegram again.');
      return;
    }
    await prisma.profile.update({
      where: { id: profile.id },
      data: { telegramChatId: chatId, telegramName: personName(message.from), telegramLinkCode: null, telegramLinkUntil: null },
    });
    const name = `${profile.firstName} ${profile.lastName}`.trim() || 'the Profile';
    logger.info({ profileId: profile.id }, 'Telegram: Profile connected');
    await reply(`Connected: alerts for ${name} come here, like "signout chatgpt · Dec 1 15:42 EST". Send /stop to end them.`);
    return;
  }

  if (/^\/stop(?:@\w+)?\b/i.test(text)) {
    const profiles = await prisma.profile.findMany({ where: { telegramChatId: chatId, telegramBotId: bot.id }, select: { id: true } });
    await prisma.profile.updateMany({ where: { id: { in: profiles.map((p) => p.id) } }, data: { telegramChatId: null, telegramName: null } });
    await prisma.telegramAlert.deleteMany({ where: { profileId: { in: profiles.map((p) => p.id) } } });
    const users = await stopUpworkChats(bot.id, chatId);
    await reply(profiles.length + users > 0 ? 'Stopped: no more alerts here. Connect again on romva.space.' : 'No alerts come here.');
    return;
  }

  await reply('This bot only sends romva.space alerts. Connect it on romva.space: Edit Profile → Telegram, or Upwork → My profile → Telegram.');
}

/**
 * Reads the bots' messages for as long as the server runs: first romva's bot
 * is moved from TELEGRAM_BOT_TOKEN into the database (once). Off in tests and
 * in the desktop app's own local server (the VPS does it: a bot is read by one
 * server only).
 */
export function startTelegramBot(): void {
  if (env.NODE_ENV === 'test' || process.env.ROMVA_SPACE_DESKTOP === '1') return;
  void (async () => {
    await importEnvBot().catch((err: unknown) => logger.error({ err }, 'Telegram: TELEGRAM_BOT_TOKEN could not be moved'));
    await startBotReaders(handleUpdate).catch((err: unknown) => logger.error({ err }, 'Telegram: the bots’ readers did not start'));
    // A reader that stopped (a token refused, another program's webhook) is tried again now and then.
    setInterval(() => void syncReaders().catch(() => undefined), 15 * 60_000).unref();
  })();
}
