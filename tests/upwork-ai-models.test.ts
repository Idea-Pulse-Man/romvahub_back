import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { providers, type ApiChoice, type SearchLevel } from '../src/ai/web-search/index.js';
import { resolveModels } from '../src/upwork/ai-models.js';
import { clearKeyModelCache, keyModelLister, listKeyModels } from '../src/ai/key-models.js';
import { quickFind, startLinkedin } from '../src/upwork/linkedin.service.js';
import { createUser, keyOn, request, type TestUser } from './helpers.js';

describe('the model and effort per search (My profile)', () => {
  it('defaults to what was used before there was a choice; what an AI cannot take is its default', () => {
    const none = resolveModels(null);
    expect(none.light.chatgpt).toEqual({ window: { model: 'GPT-6.2 Sol', effort: 'low' }, api: { model: 'gpt-6-luna', effort: 'low' } });
    expect(none.deep.chatgpt).toEqual({ window: { model: 'GPT-6.2 Sol', effort: 'high' }, api: { model: 'gpt-6.2-sol', effort: 'high' } });
    expect(none.light.gemini).toEqual({ window: {}, api: { model: 'gemini-3.5-flash-lite', effort: 'none' } });
    expect(none.deep.claude.window).toEqual({ thinking: true });
    expect(none.light.deepseek.window).toEqual({ deepThink: false, search: true });

    const odd = resolveModels({
      deep: {
        chatgpt: { window: { model: 'GPT-99', effort: 'medium' }, api: { model: 'gpt-6-luna', effort: 'extreme' } },
        gemini: { api: { model: 'gemini-5-from-my-key' } },
        deepseek: { api: { model: 'no spaces <allowed>' } },
        claude: { window: { model: 'Sonnet 5.5', thinking: false }, api: { effort: 'none' } },
        grok: { api: { effort: 'medium' } },
      },
    });
    expect(odd.deep.chatgpt).toEqual({ window: { model: 'GPT-6.2 Sol', effort: 'medium' }, api: { model: 'gpt-6-luna', effort: 'high' } });
    // Any model the key lists may be saved; what is not a model name is the default.
    expect(odd.deep.gemini.api.model).toBe('gemini-5-from-my-key');
    expect(odd.deep.deepseek.api.model).toBe('deepseek-flash');
    expect(odd.deep.claude).toEqual({ window: { model: 'Sonnet 5.5', thinking: false }, api: { model: 'claude-opus-5-5', effort: 'high' } });
    expect(odd.deep.grok.api.effort).toBe('high');
  });

  describe('used by the searches', () => {
    let user: TestUser;
    let asked: Array<{ level: SearchLevel; choice?: ApiChoice }>;

    beforeEach(async () => {
      asked = [];
      providers.gemini = {
        ask: async (_key, _turns, level = 'deep', choice) => {
          asked.push({ level, choice });
          return JSON.stringify({ client_name: null, people: [] });
        },
        check: async () => ({}),
      };
      user = await createUser();
      await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
      await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
    });
    afterEach(() => {
      delete providers.gemini;
    });

    const save = async () => {
      const id = (
        await user.agent
          .post('/api/upwork/jobs')
          .send({ jobs: [{ upworkId: '~0100000000000000a1', url: 'https://www.upwork.com/jobs/~0100000000000000a1', title: 'Job', description: 'An app.', clientCountry: 'United States' }] })
          .expect(200)
      ).body.jobs[0].id as string;
      return (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
    };

    it('saves and reads the choices on My profile', async () => {
      const me = (await user.agent.get('/api/upwork/me').expect(200)).body;
      expect(me.aiModels.light.gemini.api).toEqual({ model: 'gemini-3.5-flash-lite', effort: 'none' });
      expect(me.modelOptions.api.models.gemini).toContain('gemini-4-carbon');
      const saved = await user.agent
        .put('/api/upwork/me')
        .send({ aiModels: { ...me.aiModels, light: { ...me.aiModels.light, gemini: { window: {}, api: { model: 'gemini-4-carbon', effort: 'medium' } } } } })
        .expect(200);
      expect(saved.body.aiModels.light.gemini.api).toEqual({ model: 'gemini-4-carbon', effort: 'medium' });
      expect(saved.body.aiModels.deep.gemini.api).toEqual({ model: 'gemini-4-carbon', effort: 'high' });
    });

    it('lists the models the user’s key can use, else the defaults', async () => {
      const seen: string[] = [];
      keyModelLister.list = async (service, key) => {
        seen.push(`${service}:${key}`);
        if (key === 'bad-key-0000') throw Object.assign(new Error('no'), { status: 401 });
        return ['gpt-7-preview', 'gpt-6.2-sol', 'gpt-6-luna'];
      };
      try {
        const none = (await user.agent.get('/api/upwork/me/ai-models/chatgpt').expect(200)).body;
        expect(none).toEqual({ site: 'chatgpt', source: 'default', models: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-luna'] });
        expect(seen).toEqual([]);

        await prisma.userServiceKey.create({ data: { userId: user.id, service: 'openai', keyEncrypted: encryptSecret('sk-mine-1234'), last4: '1234' } });
        const mine = (await user.agent.get('/api/upwork/me/ai-models/chatgpt').expect(200)).body;
        // romva's choices the key has first, then the rest of the key's own list.
        expect(mine).toEqual({ site: 'chatgpt', source: 'key', models: ['gpt-6.2-sol', 'gpt-6-luna', 'gpt-7-preview'] });
        await user.agent.get('/api/upwork/me/ai-models/chatgpt').expect(200);
        expect(seen).toEqual(['openai:sk-mine-1234']); // asked once, then remembered
        expect(JSON.stringify(mine)).not.toContain('sk-mine');

        await prisma.userServiceKey.create({ data: { userId: user.id, service: 'xai', keyEncrypted: encryptSecret('bad-key-0000'), last4: '0000' } });
        const refused = (await user.agent.get('/api/upwork/me/ai-models/grok').expect(200)).body;
        expect(refused).toMatchObject({ site: 'grok', source: 'default', models: ['grok-4.3', 'grok-4.7'] });
        expect(refused.error).toMatch(/refused the key/);

        const saved = await user.agent
          .put('/api/upwork/me')
          .send({ aiModels: { deep: { chatgpt: { api: { model: 'gpt-7-preview', effort: 'high' } } } } })
          .expect(200);
        expect(saved.body.aiModels.deep.chatgpt.api).toEqual({ model: 'gpt-7-preview', effort: 'high' });
      } finally {
        keyModelLister.list = listKeyModels;
        clearKeyModelCache();
      }
    });

    it('with an API key: the quick find asks with the light choice, Find people with the deep one', async () => {
      await prisma.userServiceKey.create({ data: { userId: user.id, service: 'gemini', keyEncrypted: encryptSecret('gm-key-1234'), last4: '1234' } });
      await keyOn(user.id, 'gemini', ['quickFind', 'findPeople']);
      await user.agent
        .put('/api/upwork/me')
        .send({
          aiModels: {
            light: { gemini: { api: { model: 'gemini-4-carbon', effort: 'low' } } },
            deep: { gemini: { api: { model: 'gemini-3.5-flash-lite', effort: 'medium' } } },
          },
        })
        .expect(200);
      const jobId = await save();
      await (await quickFind(user.id, jobId)).done;
      await (await startLinkedin(user.id, jobId, { ai: 'gemini', again: true })).done;
      expect(asked).toEqual([
        { level: 'light', choice: { model: 'gemini-4-carbon', effort: 'low' } },
        { level: 'deep', choice: { model: 'gemini-3.5-flash-lite', effort: 'medium' } },
      ]);
    });

    it('in betaU’s window: the task and the quick find’s question carry the window choice', async () => {
      await user.agent
        .put('/api/upwork/me')
        .send({
          quickFind: 'chatgpt',
          aiModels: {
            light: { chatgpt: { window: { model: 'GPT-6.2', effort: 'medium' } } },
            deep: { claude: { window: { model: 'Sonnet 5.5', thinking: false } } },
          },
        })
        .expect(200);
      const admin = await createUser();
      await prisma.user.update({ where: { id: admin.id }, data: { remoteAccess: false, upworkRole: 'ADMIN' } });
      await admin.agent.post('/api/auth/login').send({ email: admin.email, password: admin.password }).expect(200);
      const token = (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body.token as string;
      const bearer = { Authorization: `Bearer ${token}` };

      const job = { upworkId: '~0100000000000000b2', url: 'https://www.upwork.com/jobs/~0100000000000000b2', title: 'Job', description: 'An app.', clientCountry: 'United States' };
      const question = (await request().post('/api/upwork/quick-find/question').set(bearer).send({ job }).expect(200)).body;
      expect(question.ask).toMatchObject({ site: 'chatgpt', level: 'light', choice: { model: 'GPT-6.2', effort: 'medium' } });

      const jobId = await save();
      const started = await startLinkedin(user.id, jobId, { ai: 'claude', via: 'tab', again: true });
      const task = (await request().get(`/api/upwork/ai-tasks/${started.task!.id}`).set(bearer).expect(200)).body;
      expect(task).toMatchObject({ site: 'claude', level: 'deep', choice: { model: 'Sonnet 5.5', thinking: false } });
    });
  });
});
