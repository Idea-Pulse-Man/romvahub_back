import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { env } from '../src/env.js';
import { prisma } from '../src/prisma.js';
import { searchEnded } from '../src/upwork/contact.service.js';
import { refreshKey } from '../src/upwork/service-keys.js';
import { checkSilentWatches } from '../src/upwork/watch.js';
import { reportProblem, reportWorks } from '../src/upwork/problems.js';
import { importEnvBot } from '../src/telegram/bots.js';
import { handleUpdate } from '../src/telegram/link.js';
import { flushNewJobs } from '../src/telegram/upwork-alerts.js';
import { createAdmin, createUser, request, type TestUser } from './helpers.js';

const sent: Array<{ chat_id: string; text: string; token: string }> = [];
/** Telegram's answer to getMe for each token; sendMessage to chat "blocked" is refused (403). */
const tokenA = '111111111:AAfirst-bot-token-for-the-tests-xyzw';
const tokenB = '222222222:AAsecond-bot-token-for-the-tests-abcd';
const tokenA2 = '111111111:AAfirst-bot-token-replaced-now-qrst';

beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const text = String(url);
      const bot = /\/bot([^/]+)\/(\w+)$/.exec(text);
      if (!bot) {
        // Not Telegram: a key's account (the credits test).
        const path = new URL(text).pathname;
        if (path === '/v2/account') return new Response(JSON.stringify({ data: { requests: { searches: { used: 48, available: 50, remaining: 2 } } } }), { status: 200 });
        return new Response('{}', { status: 200 });
      }
      const [, token = '', method] = bot;
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (method === 'sendMessage') {
        if (body.chat_id === 'blocked') {
          return new Response(JSON.stringify({ ok: false, description: 'Forbidden: bot was blocked by the user' }), { status: 403 });
        }
        sent.push({ ...body, token });
      }
      const result = method === 'getMe' ? { id: Number(token.split(':')[0]), username: `bot_${token.split(':')[0]}` } : true;
      return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  (env as { TELEGRAM_BOT_TOKEN?: string }).TELEGRAM_BOT_TOKEN = undefined;
});

async function superAdmin(): Promise<TestUser> {
  const admin = await createAdmin();
  await prisma.user.update({ where: { id: admin.id }, data: { superAdmin: true } });
  return admin;
}

async function upworkUser(): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  return user;
}

describe('the bot from TELEGRAM_BOT_TOKEN', () => {
  it('moves once into the database, staying with the Profile connected to it', async () => {
    const user = await createUser();
    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: user.id } });
    await prisma.profile.update({ where: { id: profile.id }, data: { telegramChatId: '555', telegramName: '@jonathan' } });
    (env as { TELEGRAM_BOT_TOKEN?: string }).TELEGRAM_BOT_TOKEN = tokenA;

    const bot = await importEnvBot();
    expect(bot).toMatchObject({ botId: '111111111', ownerProfileId: profile.id, last4: tokenA.slice(-4) });
    expect(bot?.tokenEncrypted).not.toContain(tokenA);
    const after = await user.agent.get(`/api/telegram/profiles/${profile.id}`).expect(200);
    expect(after.body).toMatchObject({ connected: true, name: '@jonathan', bot: { saved: true, own: true } });

    // Once: removed by the Super Admin, it does not come back.
    await prisma.telegramBot.deleteMany({});
    expect(await importEnvBot()).toBeNull();
    expect(await prisma.telegramBot.count()).toBe(0);
  });
});

describe('own bots', () => {
  it('is saved once; a new token for the same bot keeps the chat, another bot needs Start again', async () => {
    const a = await createUser();
    const b = await createUser();
    const pa = await prisma.profile.findUniqueOrThrow({ where: { userId: a.id } });
    const pb = await prisma.profile.findUniqueOrThrow({ where: { userId: b.id } });
    await a.agent.put(`/api/telegram/profiles/${pa.id}/bot`).send({ token: tokenA }).expect(200);
    await b.agent.put(`/api/telegram/profiles/${pb.id}/bot`).send({ token: tokenA }).expect(409);

    await prisma.profile.update({ where: { id: pa.id }, data: { telegramChatId: '555' } });
    const same = await a.agent.put(`/api/telegram/profiles/${pa.id}/bot`).send({ token: tokenA2 }).expect(200);
    expect(same.body).toMatchObject({ connected: true, bot: { last4: tokenA2.slice(-4) } });
    const other = await a.agent.put(`/api/telegram/profiles/${pa.id}/bot`).send({ token: tokenB }).expect(200);
    expect(other.body).toMatchObject({ connected: false, bot: { username: 'bot_222222222' } });
    expect(await prisma.telegramBot.count()).toBe(1);

    const removed = await a.agent.delete(`/api/telegram/profiles/${pa.id}/bot`).expect(200);
    expect(removed.body.bot.saved).toBe(false);
    expect(await prisma.telegramBot.count()).toBe(0);
  });
});

describe('Super Admin → Telegram bots', () => {
  it('lists every bot without its token, gives any bot to anyone, and turns alerts off for everybody', async () => {
    const admin = await superAdmin();
    const user = await createUser();
    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: user.id } });
    await user.agent.put(`/api/telegram/profiles/${profile.id}/bot`).send({ token: tokenA }).expect(200);
    await user.agent.get('/api/telegram/bots').expect(403);

    const list = await admin.agent.get('/api/telegram/bots').expect(200);
    expect(JSON.stringify(list.body)).not.toContain(tokenA);
    const bot = list.body.bots[0];
    expect(bot).toMatchObject({ username: 'bot_111111111', last4: tokenA.slice(-4), owner: { kind: 'profile' }, usedBy: [{ kind: 'profile', id: profile.id }] });

    // Another Profile, given this bot.
    const other = await createUser();
    const otherProfile = await prisma.profile.findUniqueOrThrow({ where: { userId: other.id } });
    const given = await admin.agent.put('/api/telegram/assign').send({ kind: 'profile', id: otherProfile.id, botId: bot.id }).expect(200);
    expect(given.body.bots[0].usedBy).toHaveLength(2);

    const tested = await admin.agent.post(`/api/telegram/bots/${bot.id}/test`).expect(200);
    expect(tested.body).toEqual({ username: 'bot_111111111' });
    const off = await admin.agent.patch(`/api/telegram/bots/${bot.id}`).send({ enabled: false }).expect(200);
    expect(off.body.bots[0]).toMatchObject({ enabled: false, ready: false });

    const switches = await admin.agent.put('/api/telegram/switches').send({ remote: { dryRun: false }, upwork: { newJobs: false } }).expect(200);
    expect(switches.body.remote.dryRun).toBe(false);
    expect(switches.body.upwork).toMatchObject({ newJobs: false, found: true });
    const seen = await user.agent.get(`/api/telegram/profiles/${profile.id}`).expect(200);
    expect(seen.body.off).toEqual(['dryRun']);

    await admin.agent.delete(`/api/telegram/bots/${bot.id}`).expect(200);
    expect((await prisma.profile.findUniqueOrThrow({ where: { id: otherProfile.id } })).telegramBotId).toBeNull();
  });
});

describe('Upwork alerts', () => {
  async function connected(): Promise<{ user: TestUser; botId: string }> {
    const user = await upworkUser();
    const saved = await user.agent.put('/api/upwork/me/telegram/bot').send({ token: tokenB }).expect(200);
    expect(saved.body).toMatchObject({ bot: { saved: true, own: true }, connected: false, alerts: { newJobs: true, found: true, credits: true, betaU: true } });
    const link = await user.agent.post('/api/upwork/me/telegram/connect').expect(200);
    const code = /\?start=(u[A-Za-z0-9_-]+)$/.exec(link.body.url)?.[1];
    expect(code).toBeTruthy();
    const botId = (await prisma.telegramBot.findFirstOrThrow({ where: { botId: '222222222' } })).id;
    await handleUpdate({ id: botId, token: tokenB }, { update_id: 1, message: { text: `/start ${code}`, chat: { id: 900, type: 'private' }, from: { username: 'bidder' } } });
    expect((await user.agent.get('/api/upwork/me/telegram').expect(200)).body).toMatchObject({ connected: true, name: '@bidder' });
    sent.length = 0;
    return { user, botId };
  }

  it('sends found, new jobs (at most every 5 minutes), credits once, and betaU stopping, each to its own user', async () => {
    const { user } = await connected();
    const job = (id: string) => ({ upworkId: `~03${id.padStart(16, '0')}`, url: 'https://www.upwork.com/jobs/~03', title: `Shopify store ${id}`, source: 'watch' });

    await user.agent.post('/api/upwork/jobs').send({ jobs: [job('1'), job('2')] }).expect(200);
    expect(await flushNewJobs()).toBe(1);
    expect(sent.at(-1)?.text).toMatch(/^new jobs: 2 · Shopify store 1 · [A-Z][a-z]{2} \d{1,2} \d\d:\d\d E[SD]T$/);
    expect(sent.at(-1)?.token).toBe(tokenB);
    await user.agent.post('/api/upwork/jobs').send({ jobs: [job('3')] }).expect(200);
    expect(await flushNewJobs()).toBe(0);
    expect(await flushNewJobs(new Date(Date.now() + 6 * 60_000))).toBe(1);

    const row = await prisma.upworkJobUser.findFirstOrThrow({ where: { userId: user.id } });
    await searchEnded(user.id, row.jobId, 'contact', 'found');
    expect(sent.at(-1)?.text).toMatch(/^contact found: Shopify store \d · /);

    await prisma.userServiceKey.create({ data: { userId: user.id, service: 'hunter', keyEncrypted: encryptSecret('hunter-key-1'), last4: 'ey-1' } });
    await refreshKey(user.id, 'hunter');
    await refreshKey(user.id, 'hunter');
    expect(sent.filter((m) => m.text.startsWith('credits low hunter: 2 left'))).toHaveLength(1);

    const admin = await createAdmin();
    await prisma.user.update({ where: { id: admin.id }, data: { upworkRole: 'ADMIN' } });
    await admin.agent.post('/api/auth/login').send({ email: admin.email, password: admin.password }).expect(200);
    const { body } = await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201);
    await request().post('/api/upwork/watch').set({ Authorization: `Bearer ${body.token}` }).send({ watching: true }).expect(204);
    await prisma.upworkToken.update({ where: { id: body.item.id }, data: { watchSeenAt: new Date(Date.now() - 20 * 60_000) } });
    await checkSilentWatches();
    expect(sent.at(-1)?.text).toMatch(/^betaU stopped: no word from betaU for 15 minutes/);
  });

  it('sends an AI’s or a key’s problem once, and again only after it worked in between', async () => {
    const { user } = await connected();
    await reportProblem(user.id, 'signout', 'gemini');
    await reportProblem(user.id, 'signout', 'gemini');
    expect(sent.map((m) => m.text)).toEqual([expect.stringMatching(/^signout gemini · [A-Z][a-z]{2} \d{1,2} \d\d:\d\d E[SD]T$/)]);
    await reportProblem(user.id, 'no credits', 'prospeo');
    expect(sent.at(-1)?.text).toMatch(/^no credits prospeo · /);

    // Gemini works again: its next problem is new; Prospeo's is still known.
    await reportWorks(user.id, 'gemini');
    await reportProblem(user.id, 'signout', 'gemini');
    await reportProblem(user.id, 'no credits', 'prospeo');
    expect(sent.map((m) => m.text.split(' · ')[0])).toEqual(['signout gemini', 'no credits prospeo', 'signout gemini']);

    // Switched off: nothing.
    await user.agent.put('/api/upwork/me/telegram/alerts').send({ problems: false }).expect(200);
    await reportProblem(user.id, 'limited', 'chatgpt');
    expect(sent).toHaveLength(3);
  });

  it('sends nothing the user or the Super Admin switched off; a blocked chat is let go', async () => {
    const { user } = await connected();
    await user.agent.put('/api/upwork/me/telegram/alerts').send({ found: false }).expect(200);
    const job = await prisma.upworkJob.create({ data: { upworkId: '~04x', url: 'https://www.upwork.com/jobs/~04x', title: 'A job' } });
    const link = await prisma.upworkJobUser.create({ data: { userId: user.id, jobId: job.id } });
    await searchEnded(user.id, link.jobId, 'linkedin', 'found');
    expect(sent).toHaveLength(0);

    await user.agent.put('/api/upwork/me/telegram/alerts').send({ found: true }).expect(200);
    await prisma.serverSettings.create({ data: { id: 1, telegramUpworkAlerts: { found: false } } });
    await searchEnded(user.id, link.jobId, 'linkedin', 'found');
    expect(sent).toHaveLength(0);
    expect((await user.agent.get('/api/upwork/me/telegram').expect(200)).body.off).toEqual(['found']);

    await user.agent.post('/api/upwork/me/telegram/test').expect(200);
    expect(sent.at(-1)?.text).toMatch(/^test alert · Upwork · /);
    await prisma.upworkUserSettings.update({ where: { userId: user.id }, data: { telegramChatId: 'blocked' } });
    await user.agent.post('/api/upwork/me/telegram/test').expect(503);
    expect((await user.agent.get('/api/upwork/me/telegram').expect(200)).body.connected).toBe(false);
  });
});
