import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '../src/auth/actor.js';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { failTask } from '../src/maker/engine.js';
import { prisma } from '../src/prisma.js';
import { aiWorks, classifyAiProblem, easternTime, needYouResume, settled, shortReason } from '../src/telegram/alerts.js';
import { handleUpdate } from '../src/telegram/link.js';
import { createBid, createUser } from './helpers.js';

/** What went to Telegram: sendMessage's bodies, with the bot's token. */
const sent: Array<{ chat_id: string; text: string; token: string }> = [];
const TIME = /· [A-Z][a-z]{2} \d{1,2} \d\d:\d\d E[SD]T$/;
const TOKEN = '123456789:AAtest-token-for-the-profiles-own-bot';

beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const [, token = '', method] = /\/bot([^/]+)\/(\w+)$/.exec(String(url)) ?? [];
      if (method === 'sendMessage') sent.push({ ...JSON.parse(String(init?.body ?? '{}')), token });
      const result = method === 'getMe' ? { id: Number(token.split(':')[0]), username: 'romva_test_bot' } : true;
      return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

let bots = 0;
/** The Profile's own bot (each its own Telegram id). */
async function giveBot(profileId: string) {
  bots += 1;
  const bot = await prisma.telegramBot.create({
    data: { botId: String(100000 + bots), username: 'romva_test_bot', tokenEncrypted: encryptSecret(TOKEN), last4: TOKEN.slice(-4), ownerProfileId: profileId },
  });
  await prisma.profile.update({ where: { id: profileId }, data: { telegramBotId: bot.id } });
  return { id: bot.id, token: TOKEN };
}

describe('Telegram alerts: the words', () => {
  it('writes the time in Eastern, EST in winter and EDT in summer', () => {
    expect(easternTime(new Date(Date.UTC(2026, 11, 1, 20, 42)))).toBe('Dec 1 15:42 EST');
    expect(easternTime(new Date(Date.UTC(2026, 6, 4, 13, 5)))).toBe('Jul 4 09:05 EDT');
  });

  it('tells sign-outs, limits, busy, human checks and pages apart', () => {
    expect(classifyAiProblem('ChatGPT is not signed in. Sign in in this Chrome window.')).toEqual({ kind: 'signout', site: 'chatgpt' });
    expect(classifyAiProblem("Claude is not signed in. Sign in on claude.ai in the agent's Chrome window.")).toEqual({ kind: 'signout', site: 'claude' });
    expect(classifyAiProblem('ChatGPT is not signed in in this Chrome. Click the betaR icon, then "Sign in to ChatGPT"')).toEqual({
      kind: 'signout',
      site: 'chatgpt',
    });
    expect(classifyAiProblem("DeepSeek did not answer: You've reached the daily usage limit. Please come back tomorrow.")).toEqual({
      kind: 'limited',
      site: 'deepseek',
    });
    expect(classifyAiProblem('DeepSeek did not answer: The server is busy. Please try again later.')).toEqual({ kind: 'busy', site: 'deepseek' });
    expect(classifyAiProblem('Grok is not signed in. Sign in in this Chrome window.')).toEqual({ kind: 'signout', site: 'grok' });
    expect(classifyAiProblem('Grok did not load. Look at its tab.')).toEqual({ kind: 'notWorking', site: 'grok', detail: 'did not load' });
    expect(classifyAiProblem('ChatGPT wants a "verify you are human" check. Do it in its tab.')).toEqual({ kind: 'verify', site: 'chatgpt' });
    expect(classifyAiProblem('ChatGPT did not load. Look at its tab (sign in, or a "verify you are human" check).')).toEqual({
      kind: 'notWorking',
      site: 'chatgpt',
      detail: 'did not load',
    });
    expect(classifyAiProblem('The AI tab was closed.', 'claude')).toEqual({ kind: 'notWorking', site: 'claude', detail: 'tab was closed' });
    expect(classifyAiProblem('Could not work in the gemini tab: Cannot access a chrome:// URL', 'gemini')).toEqual({
      kind: 'notWorking',
      site: 'gemini',
      detail: 'could not work in its tab',
    });
    // Not about an AI site.
    expect(classifyAiProblem('Could not reach romva.space (fetch failed).')).toBeNull();
  });

  it('hides emailed codes and links', () => {
    expect(shortReason('the emailed code is 483920, but betaR found no box to type it in')).toBe(
      'the emailed code is (hidden), but betaR found no box to type it in',
    );
    expect(shortReason('open the emailed link yourself: https://jobs.example.com/verify?t=abc123')).toBe(
      'open the emailed link yourself: (link hidden)',
    );
  });
});

describe('Telegram alerts: sending', () => {
  async function setup({ chat = '555', alerts, bot = true }: { chat?: string | null; alerts?: Record<string, boolean>; bot?: boolean } = {}) {
    const user = await createUser();
    const actor: Actor = { id: user.id, role: 'user' as Actor['role'] };
    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: user.id } });
    if (bot) await giveBot(profile.id);
    await prisma.profile.update({
      where: { id: profile.id },
      data: { telegramChatId: chat, ...(alerts ? { telegramAlerts: alerts } : {}) },
    });
    const made = await createBid(user, { status: 'Draft', bidDate: new Date().toISOString().slice(0, 10) });
    const bid = await prisma.bid.update({ where: { id: String(made.id) }, data: { profileId: profile.id }, select: { id: true, number: true, company: true } });
    const worker = `pc-${crypto.randomUUID().slice(0, 8)}`;
    /** The browser could not use `site`: a task given out, then failed as unavailable. */
    const fail = async (site: string, reason: string) => {
      const task = await prisma.makerTask.create({
        data: {
          worker,
          userId: user.id,
          bidId: bid.id,
          step: 'resume',
          site,
          message: 'Write the Resume.',
          attempt: 1,
          context: { method: 'one' },
          options: { webSearch: false, temporary: true, choice: {} },
          status: 'taken',
          takenAt: new Date(),
        },
      });
      await failTask(actor, worker, task.id, { reason, unavailable: true });
      await settled();
    };
    return { user, actor, profile, bid, worker, fail };
  }

  it('sends a sign-out once, and again only after that AI answered', async () => {
    const { fail, worker } = await setup();
    await fail('chatgpt', 'ChatGPT is not signed in. Sign in in this Chrome window.');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.chat_id).toBe('555');
    expect(sent[0]?.token).toBe(TOKEN);
    expect(sent[0]?.text).toMatch(/^signout chatgpt · /);
    expect(sent[0]?.text).toMatch(TIME);

    // The maker tries again (and again): nothing more.
    await fail('chatgpt', 'ChatGPT is not signed in. Sign in in this Chrome window.');
    expect(sent).toHaveLength(1);

    // ChatGPT answered (signed in again); the next sign-out is sent.
    await aiWorks(worker, 'chatgpt');
    await fail('chatgpt', 'ChatGPT is not signed in. Sign in in this Chrome window.');
    expect(sent).toHaveLength(2);
  });

  it('sends a limit at once, "busy" only at the third time in a row', async () => {
    const { fail } = await setup();
    await fail('deepseek', "DeepSeek did not answer: You've reached the daily usage limit.");
    expect(sent.map((m) => m.text)).toEqual([expect.stringMatching(/^limited deepseek · /)]);

    sent.length = 0;
    await fail('claude', 'Claude did not answer: The server is busy. Please try again later.');
    await fail('claude', 'Claude did not answer: The server is busy. Please try again later.');
    expect(sent).toHaveLength(0);
    await fail('claude', 'Claude did not answer: The server is busy. Please try again later.');
    expect(sent.map((m) => m.text)).toEqual([expect.stringMatching(/^busy claude · /)]);
  });

  it('sends nothing for a Profile without Telegram or its own bot, or with that alert switched off', async () => {
    const none = await setup({ chat: null });
    await none.fail('chatgpt', 'ChatGPT is not signed in.');
    const noBot = await setup({ bot: false });
    await noBot.fail('chatgpt', 'ChatGPT is not signed in.');
    const off = await setup({ alerts: { signout: false } });
    await off.fail('chatgpt', 'ChatGPT is not signed in.');
    expect(sent).toHaveLength(0);
    expect(await prisma.telegramAlert.count()).toBe(0);
  });

  it('sends nothing the Super Admin turned off for everybody', async () => {
    const { fail } = await setup();
    await prisma.serverSettings.create({ data: { id: 1, telegramRemoteAlerts: { signout: false } } });
    await fail('chatgpt', 'ChatGPT is not signed in.');
    expect(sent).toHaveLength(0);
    await fail('deepseek', "DeepSeek did not answer: You've reached the daily usage limit.");
    expect(sent.map((m) => m.text)).toEqual([expect.stringMatching(/^limited deepseek · /)]);
  });

  it('sends auto apply\'s "need you" with the application, Dry run only when switched on', async () => {
    const { user, profile, bid } = await setup();
    const needYou = (body: Record<string, unknown>) => user.agent.post('/api/telegram/need-you').send({ bidId: bid.id, ...body }).expect(200);

    expect((await needYou({ reason: 'a captcha wants a person' })).body).toEqual({ sent: true });
    expect(sent[0]?.text).toMatch(new RegExp(`^need you auto-apply: #${bid.number} ${bid.company} · a captcha wants a person · `));
    expect(sent[0]?.text).toMatch(TIME);

    await needYou({ reason: 'the emailed code is 483920, but betaR found no box to type it in' });
    expect(sent[1]?.text).toContain('the emailed code is (hidden)');
    expect(sent[1]?.text).not.toContain('483920');

    expect((await needYou({ reason: 'Dry run on Workday: filled, not submitted', why: 'dry-run' })).body).toEqual({ sent: false });
    await user.agent.put(`/api/telegram/profiles/${profile.id}/alerts`).send({ dryRun: true }).expect(200);
    expect((await needYou({ reason: 'Dry run on Workday: filled, not submitted', why: 'dry-run' })).body).toEqual({ sent: true });
    expect(sent).toHaveLength(3);
  });

  it('sends the Resume maker stopping once', async () => {
    const { bid, worker } = await setup();
    const reason = 'Test User has no Resume prompt yet. Add it in Profiles → Prompts & Template, then click Make again.';
    expect(await needYouResume({ worker, bidId: bid.id, reason })).toBe(true);
    expect(await needYouResume({ worker, bidId: bid.id, reason })).toBe(false);
    expect(sent.map((m) => m.text)).toEqual([
      expect.stringMatching(new RegExp(`^need you resume: #${bid.number} ${bid.company} · maker stopped: Test User has no Resume prompt yet · `)),
    ]);
  });

  it('sends the romva hub app\'s sign-in bot: the sign-out, then where it stopped, once until ChatGPT works again', async () => {
    const { user, profile, worker } = await setup();
    const post = (path: string, body: Record<string, unknown>) => user.agent.post(`/api/telegram/${path}`).send(body).expect(200);
    // The app signed in with an account names the Profile.
    const signedOut = { worker, site: 'chatgpt', problem: 'ChatGPT is not signed in (seen by the romva hub sign-in bot).', profileId: profile.id };
    const stopped = { worker, site: 'chatgpt', stopped: 'it asks for a code (email / authenticator / 2-step)', profileId: profile.id };
    expect((await post('ai', signedOut)).body).toEqual({ sent: true });
    expect((await post('sign-in', stopped)).body).toEqual({ sent: true });
    expect((await post('sign-in', stopped)).body).toEqual({ sent: false });
    expect(sent.map((m) => m.text)).toEqual([
      expect.stringMatching(/^signout chatgpt · /),
      expect.stringMatching(/^need you chatgpt sign-in: it asks for a code \(email \/ authenticator \/ 2-step\) · /),
    ]);
    expect(sent[1]?.text).toMatch(TIME);

    // Signed in again (by the bot, or by hand): the next stop is sent again.
    await post('ai', { worker, site: 'chatgpt', problem: null, profileId: profile.id });
    expect((await post('sign-in', { ...stopped, stopped: 'it asks for a password' })).body).toEqual({ sent: true });
    // An account's call that names no Profile: that computer's (its Start window's), else nobody's.
    expect((await post('sign-in', { worker: 'agent · NOWHERE', site: 'chatgpt', stopped: 'it asks for a password' })).body).toEqual({
      sent: false,
    });
    await prisma.makerComputer.create({ data: { worker: 'agent · PC-1', userId: user.id, profileId: profile.id } });
    expect((await post('sign-in', { worker: 'agent · PC-1', site: 'chatgpt', stopped: 'it asks for a password' })).body).toEqual({
      sent: true,
    });
  });

  it("refuses a Profile the account can't see", async () => {
    const { profile } = await setup();
    const stranger = await createUser();
    await stranger.agent
      .post('/api/telegram/sign-in')
      .send({ worker: 'pc', site: 'chatgpt', stopped: 'it asks for a password', profileId: profile.id })
      .expect(404);
    expect(sent).toHaveLength(0);
  });
});

describe('Telegram alerts: connecting a Profile', () => {
  it('connects the person who pressed Start with the link, and /stop ends it', async () => {
    const user = await createUser();
    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: user.id } });

    const none = await user.agent.get(`/api/telegram/profiles/${profile.id}`).expect(200);
    expect(none.body).toMatchObject({ bot: { saved: false, ready: false }, connected: false });
    await user.agent.post(`/api/telegram/profiles/${profile.id}/connect`).expect(503);
    await user.agent.put(`/api/telegram/profiles/${profile.id}/bot`).send({ token: 'not a token at all, no' }).expect(400);
    const before = await user.agent.put(`/api/telegram/profiles/${profile.id}/bot`).send({ token: TOKEN }).expect(200);
    expect(before.body).toMatchObject({ bot: { saved: true, ready: true, username: 'romva_test_bot', last4: TOKEN.slice(-4), own: true }, connected: false });
    expect(JSON.stringify(before.body)).not.toContain(TOKEN);
    const bot = { id: (await prisma.telegramBot.findFirstOrThrow()).id, token: TOKEN };

    const link = await user.agent.post(`/api/telegram/profiles/${profile.id}/connect`).expect(200);
    const code = /^https:\/\/t\.me\/romva_test_bot\?start=([A-Za-z0-9_-]+)$/.exec(link.body.url)?.[1];
    expect(code).toBeTruthy();

    await handleUpdate(bot, { update_id: 1, message: { text: `/start ${code}`, chat: { id: 777, type: 'private' }, from: { username: 'jane' } } });
    const after = await user.agent.get(`/api/telegram/profiles/${profile.id}`).expect(200);
    expect(after.body).toMatchObject({ connected: true, name: '@jane' });
    expect(sent.at(-1)).toMatchObject({ chat_id: '777', text: expect.stringContaining('Connected') });

    // The link works once.
    await handleUpdate(bot, { update_id: 2, message: { text: `/start ${code}`, chat: { id: 888, type: 'private' } } });
    expect(sent.at(-1)).toMatchObject({ chat_id: '888', text: expect.stringContaining('old or was used') });
    expect((await prisma.profile.findUniqueOrThrow({ where: { id: profile.id } })).telegramChatId).toBe('777');

    await user.agent.post(`/api/telegram/profiles/${profile.id}/test`).expect(200);
    expect(sent.at(-1)).toMatchObject({ chat_id: '777', text: expect.stringMatching(/^test alert · Test User · /) });

    await handleUpdate(bot, { update_id: 3, message: { text: '/stop', chat: { id: 777, type: 'private' } } });
    expect((await user.agent.get(`/api/telegram/profiles/${profile.id}`).expect(200)).body.connected).toBe(false);
  });

  it('does not connect a group', async () => {
    await handleUpdate({ id: 'none', token: TOKEN }, { update_id: 1, message: { text: '/start abc', chat: { id: -100, type: 'group' } } });
    expect(sent.at(-1)?.text).toContain('one person');
  });
});
