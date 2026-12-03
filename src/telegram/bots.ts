/**
 * The Telegram bots alerts are sent from (`telegram_bots`): each Remote
 * Profile's own and each Upwork user's own, plus romva's (TELEGRAM_BOT_TOKEN,
 * moved here once, staying with the Profiles connected to it). A token is
 * encrypted and never sent back (its last 4 characters are). The Super Admin
 * may give one bot to several Profiles or users (`super-admin.ts`).
 *
 * One reader per enabled bot reads its messages (getUpdates, no webhook): a
 * person's Start with a link's code, /stop. Two readers of one bot break each
 * other (409), so a bot is saved once (its Telegram id is unique). A bot that
 * another program uses (a webhook, or another reader) is left alone and says
 * so: romva never removes another program's webhook.
 */
import { randomBytes } from 'node:crypto';
import { decryptSecret, encryptSecret } from '../crypto/secret-box.js';
import { BadRequestError, ConflictError, ServiceUnavailableError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import * as telegram from './telegram.js';
import { TelegramError, botIdOf, envBotToken, getMe, getUpdates, type TelegramUpdate } from './telegram.js';

export type BotRow = NonNullable<Awaited<ReturnType<typeof prisma.telegramBot.findUnique>>>;

/** The bot's token, or null when it cannot be read (the server's encryption key changed). */
export const tokenOf = (bot: Pick<BotRow, 'tokenEncrypted'> | null | undefined): string | null => decryptSecret(bot?.tokenEncrypted);

/** How long Connect's link works. */
export const LINK_MS = 10 * 60_000;

/** The bot's @name, for the t.me link: as saved, else asked once and kept. */
export async function botUsername(bot: BotRow): Promise<string> {
  if (bot.username) return bot.username;
  const token = tokenOf(bot);
  if (!token) throw new ServiceUnavailableError('This bot’s token cannot be read. Save it again.');
  const me = await telegram.getMe(token);
  if (!me.username) throw new ServiceUnavailableError('Telegram did not say the bot’s name.');
  await prisma.telegramBot.update({ where: { id: bot.id }, data: { username: me.username } });
  return me.username;
}

/** A one-time Start code: "p…" for a Profile, "u…" for an Upwork user (Telegram allows A–Z, a–z, 0–9, _ and -). */
export const linkCode = (kind: 'p' | 'u') => `${kind}${randomBytes(15).toString('base64url')}`;

/** What a page shows of a bot. */
export function botView(bot: BotRow | null | undefined, owner?: { userId?: string; profileId?: string }) {
  if (!bot) return { saved: false, ready: false, username: null, last4: null, problem: null, enabled: false, own: false };
  const readable = Boolean(tokenOf(bot));
  return {
    saved: true,
    ready: bot.enabled && readable,
    username: bot.username,
    last4: bot.last4,
    problem: readable ? bot.problem : 'Its token cannot be read any more (the server’s encryption key changed). Save it again.',
    enabled: bot.enabled,
    own: Boolean(owner && ((owner.userId && bot.ownerUserId === owner.userId) || (owner.profileId && bot.ownerProfileId === owner.profileId))),
  };
}

/** Asks Telegram whose the token is. A wrong one is refused with Telegram's reason. */
export async function checkToken(token: string): Promise<{ botId: string; username: string | null }> {
  const clean = token.trim();
  const botId = botIdOf(clean);
  if (!botId) throw new BadRequestError('This is not a bot token. It looks like 123456789:AA… (from @BotFather).');
  try {
    const me = await getMe(clean);
    return { botId: String(me.id || botId), username: me.username ?? null };
  } catch (error) {
    if (error instanceof TelegramError && (error.status === 401 || error.status === 404)) {
      throw new BadRequestError('Telegram refused this token. Copy it again from @BotFather.');
    }
    throw new ServiceUnavailableError('Telegram could not be reached. Try again in a minute.');
  }
}

/** Everyone connected through this bot: their chats belong to it. */
export async function disconnectAll(botRowId: string) {
  await prisma.profile.updateMany({ where: { telegramBotId: botRowId }, data: { telegramChatId: null, telegramName: null, telegramLinkCode: null } });
  await prisma.upworkUserSettings.updateMany({ where: { telegramBotId: botRowId }, data: { telegramChatId: null, telegramName: null, telegramLinkCode: null } });
}

export interface BotOwner {
  userId?: string;
  profileId?: string;
}

/**
 * Saves a Profile's or a user's own bot, or replaces its token. The same bot
 * (a new token for it): everyone stays connected. Another bot: they press
 * Start again. A bot someone else saved is refused.
 */
export async function saveOwnBot(owner: BotOwner, currentBotRowId: string | null, token: string): Promise<BotRow> {
  const clean = token.trim();
  const { botId, username } = await checkToken(clean);
  const existing = await prisma.telegramBot.findUnique({ where: { botId } });
  const current = currentBotRowId ? await prisma.telegramBot.findUnique({ where: { id: currentBotRowId } }) : null;
  const mine = (bot: BotRow | null) =>
    Boolean(bot && ((owner.userId && bot.ownerUserId === owner.userId) || (owner.profileId && bot.ownerProfileId === owner.profileId)));
  if (existing && existing.id !== current?.id && !mine(existing)) {
    throw new ConflictError('This bot is used by another Profile or user already. Make a new one with @BotFather (/newbot).');
  }
  const data = { tokenEncrypted: encryptSecret(clean), last4: clean.slice(-4), username, problem: null, enabled: true };
  let bot: BotRow;
  if (existing) {
    bot = await prisma.telegramBot.update({ where: { id: existing.id }, data });
  } else if (current && mine(current)) {
    // Another bot in place of this one: its people press Start again.
    await disconnectAll(current.id);
    bot = await prisma.telegramBot.update({ where: { id: current.id }, data: { ...data, botId } });
  } else {
    bot = await prisma.telegramBot.create({
      data: { ...data, botId, ownerUserId: owner.userId ?? null, ownerProfileId: owner.profileId ?? null },
    });
  }
  await syncReaders();
  return bot;
}

/** Removes a Profile's or a user's own bot (with everyone's chats through it). A bot that is not theirs is only let go. */
export async function removeOwnBot(owner: BotOwner, currentBotRowId: string | null): Promise<void> {
  if (!currentBotRowId) return;
  const bot = await prisma.telegramBot.findUnique({ where: { id: currentBotRowId } });
  if (!bot) return;
  const mine = (owner.userId && bot.ownerUserId === owner.userId) || (owner.profileId && bot.ownerProfileId === owner.profileId);
  if (mine) {
    await disconnectAll(bot.id);
    await prisma.telegramBot.delete({ where: { id: bot.id } });
    await syncReaders();
  }
}

/** The Super Admin: a new token for any bot. The same bot keeps its people connected; another bot needs Start again. */
export async function replaceToken(botRowId: string, token: string): Promise<BotRow> {
  const clean = token.trim();
  const { botId, username } = await checkToken(clean);
  const bot = await prisma.telegramBot.findUniqueOrThrow({ where: { id: botRowId } });
  const other = await prisma.telegramBot.findUnique({ where: { botId } });
  if (other && other.id !== bot.id) throw new ConflictError('This bot is saved already. Remove that one first, or use it.');
  if (botId !== bot.botId) await disconnectAll(bot.id);
  const row = await prisma.telegramBot.update({
    where: { id: bot.id },
    data: { botId, username, tokenEncrypted: encryptSecret(clean), last4: clean.slice(-4), problem: null },
  });
  await syncReaders();
  return row;
}

/** The Super Admin: a bot removed; everyone who used it has no bot now. */
export async function deleteBot(botRowId: string): Promise<void> {
  await disconnectAll(botRowId);
  await prisma.telegramBot.delete({ where: { id: botRowId } });
  await syncReaders();
}

export async function setProblem(botRowId: string, problem: string | null) {
  await prisma.telegramBot.updateMany({ where: { id: botRowId }, data: { problem } }).catch(() => undefined);
}

// ------------------------------------------------------------------ romva's bot, from the .env

/**
 * TELEGRAM_BOT_TOKEN, moved into `telegram_bots` once: it stays with the
 * Profiles connected to it now (owned by that Profile when there is only one).
 * After that the variable is not read again, even when the bot is removed.
 */
export async function importEnvBot(): Promise<BotRow | null> {
  const token = envBotToken();
  if (!token) return null;
  const settings = await prisma.serverSettings.findUnique({ where: { id: 1 }, select: { telegramEnvImportedAt: true } });
  if (settings?.telegramEnvImportedAt) return null;
  const botId = botIdOf(token);
  if (!botId) {
    logger.warn('Telegram: TELEGRAM_BOT_TOKEN does not look like a bot token; not moved');
    return null;
  }
  const connected = await prisma.profile.findMany({ where: { telegramChatId: { not: null }, telegramBotId: null }, select: { id: true } });
  let bot = await prisma.telegramBot.findUnique({ where: { botId } });
  bot ??= await prisma.telegramBot.create({
    data: {
      botId,
      tokenEncrypted: encryptSecret(token),
      last4: token.slice(-4),
      ownerProfileId: connected.length === 1 ? connected[0]!.id : null,
    },
  });
  await prisma.profile.updateMany({ where: { id: { in: connected.map((p) => p.id) } }, data: { telegramBotId: bot.id } });
  await prisma.serverSettings.upsert({
    where: { id: 1 },
    create: { id: 1, telegramEnvImportedAt: new Date() },
    update: { telegramEnvImportedAt: new Date() },
  });
  logger.info({ profiles: connected.length }, 'Telegram: TELEGRAM_BOT_TOKEN moved into the database (Super Admin → Telegram bots)');
  return bot;
}

// ------------------------------------------------------------------ the readers

export interface ReadingBot {
  id: string;
  token: string;
}

type Handler = (bot: ReadingBot, update: TelegramUpdate) => Promise<void>;

const readers = new Map<string, { token: string; stop: () => void }>();
let handler: Handler | null = null;

/** Starts reading every enabled bot's messages (the server's start; not in tests or the desktop app's own server). */
export async function startBotReaders(handle: Handler): Promise<void> {
  handler = handle;
  await syncReaders();
}

/** One reader per enabled bot whose token can be read: started, stopped, or restarted with a new token. */
export async function syncReaders(): Promise<void> {
  if (!handler) return;
  const bots = await prisma.telegramBot.findMany({ where: { enabled: true } });
  const wanted = new Map<string, string>();
  for (const bot of bots) {
    const token = tokenOf(bot);
    if (token) wanted.set(bot.id, token);
  }
  for (const [id, reader] of readers) {
    if (wanted.get(id) !== reader.token) {
      reader.stop();
      readers.delete(id);
    }
  }
  for (const [id, token] of wanted) {
    if (!readers.has(id)) readers.set(id, read({ id, token }));
  }
}

function read(bot: ReadingBot): { token: string; stop: () => void } {
  let stopped = false;
  /** Stopped for good (until the token is saved again, or the next check tries it). */
  const forget = () => {
    if (readers.get(bot.id)?.token === bot.token) readers.delete(bot.id);
  };
  void (async () => {
    let offset = 0;
    let failures = 0;
    let conflicts = 0;
    let problem = false;
    for (;;) {
      if (stopped) return;
      try {
        const updates = await getUpdates(bot.token, offset, 50);
        if (stopped) return;
        failures = 0;
        conflicts = 0;
        if (problem) {
          await setProblem(bot.id, null);
          problem = false;
        }
        for (const update of updates) {
          offset = Math.max(offset, update.update_id + 1);
          await handler?.(bot, update).catch((error: unknown) =>
            logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Telegram: a bot message failed'),
          );
        }
      } catch (error) {
        if (stopped) return;
        const why = error instanceof Error ? error.message : String(error);
        if (error instanceof TelegramError && error.status === 401) {
          await setProblem(bot.id, 'Telegram refused this bot’s token. Copy a new one from @BotFather and save it.');
          forget();
          return;
        }
        if (error instanceof TelegramError && error.status === 409) {
          if (/webhook/i.test(why)) {
            await setProblem(bot.id, 'This bot is used by another program (a webhook is set). Make a new one with @BotFather (/newbot).');
            forget();
            return;
          }
          // Another reader: for a moment after a restart that is the old one; for long, another program.
          conflicts += 1;
          if (conflicts >= 3) {
            await setProblem(bot.id, 'Another program reads this bot’s messages. Make a new one with @BotFather (/newbot).');
            problem = true;
          }
        }
        failures += 1;
        if (failures === 1 || failures % 30 === 0) logger.warn({ bot: bot.id, why, failures }, 'Telegram: reading a bot’s messages failed');
        await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, 5_000 * failures)));
      }
    }
  })();
  return {
    token: bot.token,
    stop: () => {
      stopped = true;
    },
  };
}
