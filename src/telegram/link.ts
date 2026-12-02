/**
 * A Profile's Telegram person (Edit Profile → Telegram): Connect gives a
 * one-time t.me link to romva.space's bot; the person presses Start, the bot
 * reads it here (getUpdates, no webhook — it keeps working while the domain
 * does not) and that chat becomes the Profile's. One person per Profile:
 * connecting again replaces it; /stop in the bot, or Disconnect, ends it.
 */
import { randomBytes } from 'node:crypto';
import type { Actor } from '../auth/actor.js';
import { env } from '../env.js';
import { ServiceUnavailableError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { assertProfileAccess } from '../profiles/profile-prompts.service.js';
import { deliver, switchesOf, type AlertSwitches } from './alerts.js';
import * as telegram from './telegram.js';

/** How long Connect's link works. */
const LINK_MS = 10 * 60_000;

export interface ProfileTelegramView {
  /** The server has a bot (TELEGRAM_BOT_TOKEN), and Telegram knows it: its @name. */
  bot: { ready: boolean; username: string | null; problem: string | null };
  connected: boolean;
  /** The person's name in Telegram (@name, else first and last name). */
  name: string | null;
  alerts: AlertSwitches;
}

async function botState(): Promise<ProfileTelegramView['bot']> {
  if (!telegram.botToken()) return { ready: false, username: null, problem: 'TELEGRAM_BOT_TOKEN is not set on the server.' };
  try {
    return { ready: true, username: await telegram.botUsername(), problem: null };
  } catch (error) {
    return { ready: false, username: null, problem: error instanceof Error ? error.message : String(error) };
  }
}

export async function profileTelegram(actor: Actor, profileId: string): Promise<ProfileTelegramView> {
  await assertProfileAccess(actor, profileId);
  const row = await prisma.profile.findUnique({
    where: { id: profileId },
    select: { telegramChatId: true, telegramName: true, telegramAlerts: true },
  });
  return {
    bot: await botState(),
    connected: Boolean(row?.telegramChatId),
    name: row?.telegramChatId ? (row.telegramName ?? null) : null,
    alerts: switchesOf(row?.telegramAlerts),
  };
}

/** Connect: the bot's link with a fresh one-time code (the last one stops working). */
export async function connectLink(actor: Actor, profileId: string): Promise<{ url: string; until: string }> {
  await assertProfileAccess(actor, profileId);
  const bot = await botState();
  if (!bot.ready || !bot.username) throw new ServiceUnavailableError(`No Telegram bot: ${bot.problem ?? 'not set up'}`);
  // Telegram's start code: up to 64 characters of A–Z, a–z, 0–9, _ and -.
  const code = randomBytes(15).toString('base64url');
  const until = new Date(Date.now() + LINK_MS);
  await prisma.profile.update({ where: { id: profileId }, data: { telegramLinkCode: code, telegramLinkUntil: until } });
  return { url: `https://t.me/${bot.username}?start=${code}`, until: until.toISOString() };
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
    select: { telegramChatId: true, telegramAlerts: true, firstName: true, lastName: true },
  });
  if (!row?.telegramChatId) throw new ServiceUnavailableError('This Profile has no Telegram connected.');
  const name = `${row.firstName} ${row.lastName}`.trim() || 'this Profile';
  await deliver({ profileId, chatId: row.telegramChatId, switches: switchesOf(row.telegramAlerts) }, `test alert · ${name}`);
}

// ---------------------------------------------------------------------------- the bot's messages

const reply = (chatId: string, text: string) =>
  telegram.sendMessage(chatId, text).catch((error) => logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Telegram: could not answer in the bot'));

type TelegramFrom = NonNullable<NonNullable<telegram.TelegramUpdate['message']>['from']>;

function personName(from: TelegramFrom | undefined): string | null {
  if (!from) return null;
  if (from.username) return `@${from.username}`;
  const name = `${from.first_name ?? ''} ${from.last_name ?? ''}`.trim();
  return name || null;
}

/** One message to the bot: Start with a Profile's code, /stop, or anything else (how to connect). */
export async function handleUpdate(update: telegram.TelegramUpdate): Promise<void> {
  const message = update.message;
  if (!message?.chat || typeof message.text !== 'string') return;
  const chatId = String(message.chat.id);
  if (message.chat.type !== 'private') {
    await reply(chatId, 'romva.space alerts go to one person: open this bot in a private chat.');
    return;
  }
  const text = message.text.trim();

  const start = /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{1,64}))?\s*$/i.exec(text);
  if (start) {
    const code = start[1];
    const profile = code
      ? await prisma.profile.findFirst({
          where: { telegramLinkCode: code, telegramLinkUntil: { gt: new Date() } },
          select: { id: true, firstName: true, lastName: true },
        })
      : null;
    if (!profile) {
      await reply(chatId, 'This link is old or was used already. On romva.space open Edit Profile → Telegram and press Connect Telegram again.');
      return;
    }
    await prisma.profile.update({
      where: { id: profile.id },
      data: { telegramChatId: chatId, telegramName: personName(message.from), telegramLinkCode: null, telegramLinkUntil: null },
    });
    const name = `${profile.firstName} ${profile.lastName}`.trim() || 'the Profile';
    logger.info({ profileId: profile.id }, 'Telegram: Profile connected');
    await reply(chatId, `Connected: alerts for ${name} come here, like "signout chatgpt · Dec 1 15:42 EST". Send /stop to end them.`);
    return;
  }

  if (/^\/stop(?:@\w+)?\b/i.test(text)) {
    const profiles = await prisma.profile.findMany({ where: { telegramChatId: chatId }, select: { id: true } });
    await prisma.profile.updateMany({ where: { telegramChatId: chatId }, data: { telegramChatId: null, telegramName: null } });
    await prisma.telegramAlert.deleteMany({ where: { profileId: { in: profiles.map((p) => p.id) } } });
    await reply(chatId, profiles.length ? 'Stopped: no more alerts here. Connect again on romva.space (Edit Profile → Telegram).' : 'No Profile sends alerts here.');
    return;
  }

  await reply(chatId, 'This bot only sends romva.space alerts. Connect it on romva.space: Edit Profile → Telegram → Connect Telegram.');
}

/**
 * Reads the bot's messages for as long as the server runs (long polling). Off
 * in tests, without a token, and in the desktop app's own local server (the
 * VPS does it: a bot is read by one server only).
 */
export function startTelegramBot(): void {
  if (env.NODE_ENV === 'test' || process.env.ROMVA_SPACE_DESKTOP === '1' || !telegram.botToken()) return;
  void (async () => {
    let offset = 0;
    let failures = 0;
    logger.info('Telegram: reading the bot\'s messages');
    for (;;) {
      try {
        const updates = await telegram.getUpdates(offset, 50);
        failures = 0;
        for (const update of updates) {
          offset = Math.max(offset, update.update_id + 1);
          await handleUpdate(update).catch((error) =>
            logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Telegram: a bot message failed'),
          );
        }
      } catch (error) {
        failures += 1;
        const why = error instanceof Error ? error.message : String(error);
        if (error instanceof telegram.TelegramError && error.status === 409 && /webhook/i.test(why)) {
          await telegram.deleteWebhook().catch(() => undefined);
        }
        // Logged the first time and then now and then, not every minute for a wrong token.
        if (failures === 1 || failures % 30 === 0) logger.warn({ why, failures }, 'Telegram: reading the bot\'s messages failed');
        await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, 5_000 * failures)));
      }
    }
  })();
}
