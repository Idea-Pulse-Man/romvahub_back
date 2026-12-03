/**
 * Super Admin → Telegram bots: every bot (its @name, last 4 characters, whose
 * it is, who uses it, on or off, its last problem); test it, replace its
 * token, remove it, turn it on or off; give any bot to any Profile or Upwork
 * user; and the alerts turned off for everybody, Remote and Upwork. The Super
 * Admin manages the bots but gets no copies of other people's alerts.
 */
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { ALERT_DEFAULTS, remoteAllowed, type AlertSwitches } from './alerts.js';
import { botView, deleteBot, replaceToken, syncReaders, tokenOf } from './bots.js';
import { TelegramError, getMe } from './telegram.js';
import { UPWORK_ALERT_DEFAULTS, upworkAllowed, type UpworkSwitches } from './upwork-alerts.js';

const personName = (first: string | null | undefined, last: string | null | undefined, fallback: string) =>
  [first, last].filter(Boolean).join(' ') || fallback;

export async function botsOverview() {
  const [bots, profiles, users] = await Promise.all([
    prisma.telegramBot.findMany({
      orderBy: { createdAt: 'asc' },
      include: {
        ownerUser: { select: { email: true, profile: { select: { firstName: true, lastName: true } } } },
        ownerProfile: { select: { firstName: true, lastName: true } },
      },
    }),
    prisma.profile.findMany({
      where: { OR: [{ userId: null }, { user: { remoteAccess: true }, firstName: { not: '' } }, { telegramBotId: { not: null } }] },
      select: { id: true, firstName: true, lastName: true, telegramBotId: true, telegramChatId: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    }),
    prisma.user.findMany({
      where: { OR: [{ upworkRole: { not: 'NONE' } }, { superAdmin: true }, { upworkSettings: { telegramBotId: { not: null } } }] },
      select: {
        id: true,
        email: true,
        profile: { select: { firstName: true, lastName: true } },
        upworkSettings: { select: { telegramBotId: true, telegramChatId: true } },
      },
      orderBy: { email: 'asc' },
    }),
  ]);
  const profileList = profiles.map((p) => ({
    id: p.id,
    name: personName(p.firstName, p.lastName, 'Profile'),
    botId: p.telegramBotId,
    connected: Boolean(p.telegramBotId && p.telegramChatId),
  }));
  const userList = users.map((u) => ({
    id: u.id,
    name: personName(u.profile?.firstName, u.profile?.lastName, u.email),
    botId: u.upworkSettings?.telegramBotId ?? null,
    connected: Boolean(u.upworkSettings?.telegramBotId && u.upworkSettings.telegramChatId),
  }));
  return {
    bots: bots.map((bot) => ({
      id: bot.id,
      ...botView(bot),
      owner: bot.ownerProfile
        ? { kind: 'profile' as const, name: personName(bot.ownerProfile.firstName, bot.ownerProfile.lastName, 'Profile') }
        : bot.ownerUser
          ? { kind: 'user' as const, name: personName(bot.ownerUser.profile?.firstName, bot.ownerUser.profile?.lastName, bot.ownerUser.email) }
          : { kind: 'romva' as const, name: 'romva' },
      usedBy: [
        ...profileList.filter((p) => p.botId === bot.id).map((p) => ({ kind: 'profile' as const, id: p.id, name: p.name, connected: p.connected })),
        ...userList.filter((u) => u.botId === bot.id).map((u) => ({ kind: 'user' as const, id: u.id, name: u.name, connected: u.connected })),
      ],
      createdAt: bot.createdAt.toISOString(),
    })),
    profiles: profileList,
    upworkUsers: userList,
    switches: { remote: await remoteAllowed(), upwork: await upworkAllowed() },
  };
}

async function bot(id: string) {
  const row = await prisma.telegramBot.findUnique({ where: { id } });
  if (!row) throw new NotFoundError('No such bot.');
  return row;
}

/** Test: Telegram says whose the bot is; its name and problem are kept. */
export async function testBot(id: string): Promise<{ username: string | null }> {
  const row = await bot(id);
  const token = tokenOf(row);
  if (!token) throw new BadRequestError('Its token cannot be read any more. Replace it.');
  try {
    const me = await getMe(token);
    await prisma.telegramBot.update({ where: { id }, data: { username: me.username ?? row.username, problem: null } });
    await syncReaders();
    return { username: me.username ?? null };
  } catch (error) {
    const why =
      error instanceof TelegramError && error.status === 401
        ? 'Telegram refused this bot’s token. Replace it with a new one from @BotFather.'
        : 'Telegram could not be reached. Try again.';
    await prisma.telegramBot.update({ where: { id }, data: { problem: why } });
    throw new BadRequestError(why);
  }
}

export async function replaceBotToken(id: string, token: string) {
  await bot(id);
  await replaceToken(id, token);
}

export async function removeBot(id: string) {
  await bot(id);
  await deleteBot(id);
}

export async function setBotEnabled(id: string, enabled: boolean) {
  await bot(id);
  await prisma.telegramBot.update({ where: { id }, data: { enabled } });
  await syncReaders();
}

/** Any bot for any Profile or Upwork user (null: none). Another bot than before: they press Start again. */
export async function assignBot(input: { kind: 'profile' | 'user'; id: string; botId: string | null }) {
  if (input.botId) await bot(input.botId);
  if (input.kind === 'profile') {
    const row = await prisma.profile.findUnique({ where: { id: input.id }, select: { telegramBotId: true } });
    if (!row) throw new NotFoundError('No such Profile.');
    if (row.telegramBotId === input.botId) return;
    await prisma.profile.update({
      where: { id: input.id },
      data: { telegramBotId: input.botId, telegramChatId: null, telegramName: null, telegramLinkCode: null },
    });
    return;
  }
  const user = await prisma.user.findUnique({ where: { id: input.id }, select: { id: true } });
  if (!user) throw new NotFoundError('No such user.');
  const row = await prisma.upworkUserSettings.findUnique({ where: { userId: input.id }, select: { telegramBotId: true } });
  if (row?.telegramBotId === input.botId) return;
  const data = { telegramBotId: input.botId, telegramChatId: null, telegramName: null, telegramLinkCode: null };
  await prisma.upworkUserSettings.upsert({ where: { userId: input.id }, create: { userId: input.id, ...data }, update: data });
}

/** Only what is turned off is kept: an alert added later is on for everybody. */
const offOnly = (switches: Record<string, boolean>, known: Record<string, boolean>) =>
  Object.fromEntries(Object.keys(known).filter((key) => switches[key] === false).map((key) => [key, false]));

export async function saveGlobalSwitches(input: { remote?: Partial<AlertSwitches>; upwork?: Partial<UpworkSwitches> }) {
  const current = { remote: await remoteAllowed(), upwork: await upworkAllowed() };
  const remote = { ...current.remote, ...(input.remote ?? {}) };
  const upwork = { ...current.upwork, ...(input.upwork ?? {}) };
  const data = { telegramRemoteAlerts: offOnly(remote, ALERT_DEFAULTS), telegramUpworkAlerts: offOnly(upwork, UPWORK_ALERT_DEFAULTS) };
  await prisma.serverSettings.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
  return { remote: await remoteAllowed(), upwork: await upworkAllowed() };
}
