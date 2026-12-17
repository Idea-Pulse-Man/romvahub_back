import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '../src/auth/actor.js';
import { providers as searchAis } from '../src/ai/web-search/index.js';
import { nextTask, settleKeyRuns } from '../src/maker/engine.js';
import { prisma } from '../src/prisma.js';
import * as aiProviders from '../src/resume/providers/index.js';
import type { AiConfig } from '../src/resume/providers/index.js';
import { createBid, createUser } from './helpers.js';

afterEach(() => {
  delete searchAis.chatgpt;
  vi.restoreAllMocks();
});

/** A Profile set to "Make with this API key": its steps are asked on the server, never given to the browser. */
describe('Resume maker with an API key', () => {
  it('asks the Profile’s AI with the starter’s key on the server; a refused key stops the computer', async () => {
    const user = await createUser();
    searchAis.chatgpt = { ask: async () => '', check: async () => ({}) };
    await user.agent.put('/api/me/keys/openai').send({ key: 'sk-make-secret-1234' }).expect(200);
    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: user.id } });
    await prisma.profile.update({ where: { id: profile.id }, data: { resumePrompt: 'Write the Resume.', resumeTemplateId: 'own.docx' } });
    await user.agent
      .put(`/api/profiles/${profile.id}/ai`)
      .send({ ai: 'openai', make: true, models: { openai: { model: 'gpt-6.2-sol', effort: 'high' } } })
      .expect(200);
    const bid = await createBid(user, { status: 'Draft', bidDate: new Date().toISOString().slice(0, 10), jobDescription: 'Build things.' });
    await prisma.bid.update({ where: { id: String(bid.id) }, data: { profileId: profile.id } });
    const worker = `pc-${crypto.randomUUID().slice(0, 8)}`;
    await user.agent
      .put(`/api/auto-make/computers/${worker}`)
      .send({ running: true, order: 'up', choices: { method: 'one', ai: 'chatgpt', letterAi: 'chatgpt' } })
      .expect(200);

    const asked: AiConfig[] = [];
    vi.spyOn(aiProviders, 'loadProvider').mockResolvedValue({
      generate: async () => ({}),
      listModels: async () => [],
      chat: async function* (config) {
        asked.push(config);
        throw Object.assign(new Error('OpenAI refused the API key.'), { status: 401 });
      },
    });

    const actor: Actor = { id: user.id, role: 'user' as Actor['role'] };
    expect((await nextTask(actor, worker, [])).task).toBeNull();
    await settleKeyRuns();
    expect(asked[0]).toMatchObject({ provider: 'openai', apiKey: 'sk-make-secret-1234', model: 'gpt-6.2-sol', effort: 'high' });
    expect(await prisma.makerTask.findFirstOrThrow({ where: { worker } })).toMatchObject({ step: 'resume', status: 'failed' });
    expect((await prisma.makerComputer.findUniqueOrThrow({ where: { worker } })).running).toBe(false);
  });
});
