import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../src/prisma.js';
import { AiKeyError, providers } from '../src/ai/web-search/index.js';
import { readAccount } from '../src/upwork/service-keys.js';
import { keyToUse } from '../src/keys/key-access.js';

/** The key a search by this user would use for `service`, as `{ key, accountEmail }`, or null. */
const keyFor = async (userId: string, service: string) => {
  const found = await keyToUse(userId, 'upwork', service);
  return found ? { key: found.key, accountEmail: found.accountEmail } : null;
};
import { createUser, request, type TestUser } from './helpers.js';

/** A user of the Upwork area only. */
async function upworkUser(level: 'USER' | 'ADMIN' = 'USER'): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: level } });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  return user;
}

describe('My profile: keys and credits', () => {
  let answers: Record<string, { status?: number; body: unknown }>;
  let seen: Array<{ path: string; headers: Record<string, string>; body: string | undefined }>;

  beforeEach(() => {
    answers = {};
    seen = [];
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      const path = url.hostname + url.pathname;
      if (url.hostname !== 'ipwho.is') seen.push({ path, headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined });
      const answer = answers[path];
      if (!answer) throw new TypeError('fetch failed');
      return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const site of ['chatgpt', 'gemini', 'claude', 'deepseek'] as const) delete providers[site];
  });

  it('reads each service’s credits from its account', async () => {
    answers['api.hunter.io/v2/account'] = {
      body: { data: { reset_date: '2026-12-11', requests: { searches: { used: 20, available: 50, remaining: 30 } } } },
    };
    expect(await readAccount('hunter', 'k', null)).toMatchObject({ remaining: 30, limit: 50 });
    answers['api.hunter.io/v2/account'] = {
      body: { data: { requests: { credits: { used: 550, available: 10000, remaining: 9450 }, searches: { remaining: 1 } } } },
    };
    expect(await readAccount('hunter', 'k', null)).toMatchObject({ remaining: 9450, limit: 10000 });
    expect(seen.at(-1)?.headers).toMatchObject({ 'X-API-KEY': 'k' });

    answers['api.tavily.com/usage'] = { body: { key: { usage: 150, limit: 1000 }, account: { plan_usage: 500, plan_limit: 15000 } } };
    expect(await readAccount('tavily', 'k', null)).toMatchObject({ remaining: 850, limit: 1000 });
    answers['api.tavily.com/usage'] = { body: { key: { usage: 150, limit: null }, account: { plan_usage: 500, plan_limit: 1000 } } };
    expect(await readAccount('tavily', 'k', null)).toMatchObject({ remaining: 500, limit: 1000 });

    answers['api.prospeo.io/account-information'] = {
      body: { error: false, response: { remaining_credits: 99, used_credits: 1, next_quota_renewal_date: '2026-12-18 20:52:28+00:00' } },
    };
    const prospeo = await readAccount('prospeo', 'k', null);
    expect(prospeo).toMatchObject({ remaining: 99, limit: 100 });
    expect(prospeo.resetAt?.toISOString()).toBe('2026-12-18T20:52:28.000Z');

    answers['app.icypeas.com/api/a/actions/subscription-information'] = { body: { plan: 'Basic Plan', credits: 24 } };
    expect(await readAccount('icypeas', 'k', 'me@acme.test')).toMatchObject({ remaining: 24 });
    expect(JSON.parse(seen.at(-1)!.body!)).toEqual({ email: 'me@acme.test' });
    expect(seen.at(-1)?.headers).toMatchObject({ authorization: 'k' });

    answers['www.signalhire.com/api/v1/credits'] = { body: { credits: 5 } };
    expect(await readAccount('signalhire', 'k', null)).toMatchObject({ remaining: 5 });
    expect(seen.at(-1)?.headers).toMatchObject({ apikey: 'k' });

    // ContactOut: a monthly plan, then a prepaid key (its quota is what is left).
    answers['api.contactout.com/v1/stats'] = { body: { usage: { count: 100, quota: 200, remaining: 100 } } };
    expect(await readAccount('contactout', 'k', null)).toMatchObject({ remaining: 100, limit: 200 });
    expect(seen.at(-1)?.headers).toMatchObject({ token: 'k' });
    answers['api.contactout.com/v1/stats'] = { body: { usage: { count: 100, quota: 40 } } };
    expect(await readAccount('contactout', 'k', null)).toMatchObject({ remaining: 40, limit: null });
  });

  it('saves a key only when its service accepts it, and never sends it back', async () => {
    const user = await upworkUser();
    answers['api.hunter.io/v2/account'] = { status: 401, body: {} };
    const refused = await user.agent.put('/api/upwork/me/keys/hunter').send({ key: 'wrong-key-0000' }).expect(400);
    expect(refused.body.error.message).toBe('Hunter refused this key.');
    expect(await prisma.userServiceKey.count()).toBe(0);

    answers['api.hunter.io/v2/account'] = { body: { data: { requests: { searches: { used: 45, available: 50, remaining: 5 } } } } };
    const saved = await user.agent.put('/api/upwork/me/keys/hunter').send({ key: 'Bearer secret-key-ABCD' }).expect(200);
    expect(saved.body).toMatchObject({ service: 'hunter', saved: true, last4: 'ABCD', remaining: 5, limit: 50, low: true, problem: null });
    const me = await user.agent.get('/api/upwork/me').expect(200);
    expect(JSON.stringify(me.body)).not.toContain('secret-key');
    expect(me.body).toMatchObject({ preferredAi: null, defaultService: null });
    expect(me.body.keys).toHaveLength(11);
    expect((await prisma.userServiceKey.findFirstOrThrow()).keyEncrypted).not.toContain('secret-key');
    expect(await keyFor(user.id, 'hunter')).toEqual({ key: 'secret-key-ABCD', accountEmail: null });

    // Not reachable now: kept, "not checked yet".
    delete answers['api.tavily.com/usage'];
    const unchecked = await user.agent.put('/api/upwork/me/keys/tavily').send({ key: 'tvly-123456789' }).expect(200);
    expect(unchecked.body.problem).toMatch(/^Not checked yet/);

    // Icypeas needs its account's email.
    await user.agent.put('/api/upwork/me/keys/icypeas').send({ key: 'icy-12345678' }).expect(400);

    answers['api.hunter.io/v2/account'] = { body: { data: { requests: { searches: { used: 10, available: 50, remaining: 40 } } } } };
    const refreshed = await user.agent.post('/api/upwork/me/keys/hunter/refresh').expect(200);
    expect(refreshed.body).toMatchObject({ remaining: 40, low: false });

    await user.agent.delete('/api/upwork/me/keys/hunter').expect(204);
    expect(await keyFor(user.id, 'hunter')).toBeNull();
  });

  it('keeps each user’s keys their own', async () => {
    const a = await upworkUser();
    const b = await upworkUser();
    answers['api.prospeo.io/account-information'] = { body: { error: false, response: { remaining_credits: 3, used_credits: 7 } } };
    await a.agent.put('/api/upwork/me/keys/prospeo').send({ key: 'prospeo-key-a1' }).expect(200);
    const bs = await b.agent.get('/api/upwork/me').expect(200);
    expect(bs.body.keys.find((k: { service: string }) => k.service === 'prospeo')).toMatchObject({ saved: false, last4: null });
    expect(await keyFor(b.id, 'prospeo')).toBeNull();
    await b.agent.post('/api/upwork/me/keys/prospeo/refresh').expect(400);
  });

  it('checks an AI key, and keeps the preferred AI and the default service', async () => {
    const user = await upworkUser();
    providers.deepseek = { ask: async () => '', check: async () => ({ balance: { amount: 4.2, currency: 'USD' } }) };
    const deepseek = await user.agent.put('/api/upwork/me/keys/deepseek').send({ key: 'sk-deepseek-1' }).expect(200);
    expect(deepseek.body).toMatchObject({ kind: 'ai', remaining: 4.2, unit: 'USD', low: false });
    providers.chatgpt = { ask: async () => '', check: async () => { throw new AiKeyError('OpenAI refused the API key.'); } };
    const refused = await user.agent.put('/api/upwork/me/keys/openai').send({ key: 'sk-openai-1' }).expect(400);
    expect(refused.body.error.message).toBe('OpenAI refused the API key.');

    await user.agent.put('/api/upwork/me').send({ preferredAi: 'perplexity' }).expect(400);
    const saved = await user.agent.put('/api/upwork/me').send({ preferredAi: 'gemini', defaultService: 'icypeas' }).expect(200);
    expect(saved.body).toMatchObject({ preferredAi: 'gemini', defaultService: 'icypeas', quickFind: 'gemini', contactScope: 'all' });
    const cleared = await user.agent.put('/api/upwork/me').send({ defaultService: null }).expect(200);
    expect(cleared.body).toMatchObject({ preferredAi: 'gemini', defaultService: null, quickFind: 'gemini', contactScope: 'all' });
  });

  it('is closed to betaU’s token', async () => {
    const admin = await upworkUser('ADMIN');
    const user = await upworkUser();
    const { body } = await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201);
    const bearer = { Authorization: `Bearer ${body.token}` };
    await request().get('/api/upwork/me').set(bearer).expect(403);
    await request().put('/api/upwork/me/keys/hunter').set(bearer).send({ key: 'abcdefgh1' }).expect(403);
    await request().get('/api/upwork/contact-services').set(bearer).expect(403);
  });
});
