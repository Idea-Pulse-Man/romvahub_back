/**
 * The Proposal tab (UPWORK-PROPOSAL-PLAN.md): the four steps, the chain, Out of
 * date, Run all, Undo, betaU's window, and "a key runs only where the user puts
 * it" (AI per method).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { providers, type ApiChoice, type AskOptions, type Turn } from '../src/ai/web-search/index.js';
import { capOf, routeFor } from '../src/upwork/methods.js';
import { problemHooks } from '../src/upwork/problems.js';
import { personOf } from '../src/upwork/proposal.service.js';
import { pickedReference, proposalCheck, proposalQuestion, proposalResult, referenceItems } from '../src/upwork/proposal-text.js';

const FIVE_WORKS = [
  'Here are the closest:',
  '1. **Sales dashboard** — https://github.com/me/dash',
  '   Fits: a React dashboard for a sales team.',
  '2. Shop admin — https://example.com/shop.',
  '   Fits: charts and tables.',
  '3) CRM sync (https://example.com/crm)',
  '4. Invoice app — https://example.com/invoice',
  '5. Landing page — no link',
].join('\n');

describe('step 1: five works to tick', () => {
  it('reads each numbered work with its title and link', () => {
    const items = referenceItems(FIVE_WORKS);
    expect(items.map((item) => [item.n, item.title, item.link])).toEqual([
      [1, 'Sales dashboard', 'https://github.com/me/dash'],
      [2, 'Shop admin', 'https://example.com/shop'],
      [3, 'CRM sync', 'https://example.com/crm'],
      [4, 'Invoice app', 'https://example.com/invoice'],
      [5, 'Landing page — no link', null],
    ]);
    expect(items[0]!.text).toBe('1. **Sales dashboard** — https://github.com/me/dash\n   Fits: a React dashboard for a sales team.');
    expect(pickedReference(FIVE_WORKS, [2, 4])).toBe('2. Shop admin — https://example.com/shop.\n   Fits: charts and tables.\n\n4. Invoice app — https://example.com/invoice');
    expect(pickedReference('None of my projects fits.', [1])).toBe('None of my projects fits.');
    expect(referenceItems('None fits.')).toEqual([]);
  });
});
import { createUser, keyOn, request, type TestUser } from './helpers.js';

async function upworkUser(level: 'USER' | 'ADMIN' = 'USER'): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: level } });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  return user;
}

let n = 0;
function job(overrides: Record<string, unknown> = {}) {
  n += 1;
  return {
    upworkId: `~03${String(n).padStart(16, '0')}`,
    url: `https://www.upwork.com/jobs/~03${String(n).padStart(16, '0')}`,
    title: 'React developer for a sales dashboard',
    description: 'We need a React dashboard for our sales team. Please share relevant references from similar projects.',
    clientName: 'Justin',
    clientCity: 'Atlanta',
    clientCountry: 'United States',
    ...overrides,
  };
}

const openAiKey = (userId: string, extra: Record<string, unknown> = {}) =>
  prisma.userServiceKey.create({ data: { userId, service: 'openai', keyEncrypted: encryptSecret('sk-test-1234'), last4: '1234', ...extra } });

describe('the proposal’s words (no AI)', () => {
  it('reads the result between the markers, without fences or quotes', () => {
    expect(proposalResult('Sure!\n===BEGIN===\nHi Justin,\n\nI built…\n===END===\nHope it helps')).toBe('Hi Justin,\n\nI built…');
    expect(proposalResult('===BEGIN===\n```\nThe text\n```\n===END===')).toBe('The text');
    expect(proposalResult('"Just the text"')).toBe('Just the text');
    expect(proposalResult('===BEGIN===\n\n===END===')).toBe('');
  });

  it('the free check finds contact info, other links, placeholders, AI words, em dashes, repeats and caps', () => {
    const text =
      'Hi Justin. I can delve into this — fast. Email me at jane@example.com or call +1 404 555 0100. ' +
      'See https://github.com/jane/dash and https://evil.example.com. I will finish in X days [Your name]. ' +
      'I can start on your dashboard today. I can start on your dashboard today. THIS IS URGENT NOW.';
    const check = proposalCheck(text, ['https://github.com/jane/dash']);
    const kinds = check.issues.map((issue) => issue.kind);
    expect(kinds).toEqual(expect.arrayContaining(['contact', 'link', 'placeholder', 'ai', 'dash', 'repeat', 'caps']));
    const link = check.issues.find((issue) => issue.kind === 'link')!;
    expect(link.count).toBe(1);
    const [from, to] = link.ranges[0]!;
    expect(text.slice(from, to)).toContain('evil.example.com');
    expect(check.limit).toBe(5000);
    expect(proposalCheck('A clean short proposal about the dashboard.').issues).toEqual([]);
  });

  it('step 2 gets the picked person’s name, role and company only; a possible one only the company', () => {
    const people = [
      { id: 'p1', name: 'Jane Doe', title: 'CEO', company: 'Acme', match: 'strong', right: true, reason: '', foundBy: 'ChatGPT', linkedin: 'https://www.linkedin.com/in/jane', contact: { status: 'found', info: { email: 'jane@acme.com' } } },
    ];
    expect(personOf(people as never)).toEqual({ name: 'Jane Doe', title: 'CEO', company: 'Acme' });
    expect(personOf([{ ...people[0], match: 'possible' }] as never)).toEqual({ name: null, title: null, company: 'Acme' });
    expect(personOf([{ ...people[0], right: false }] as never)).toBeNull();
    const question = proposalQuestion(2, 'Write it.', {
      job: { title: 'T', description: 'D', skills: [], pay: null, category: null, experience: null, duration: null, workload: null, location: null },
      person: personOf(people as never),
      reference: 'Project A',
    });
    expect(question).toContain('### Who I write to\nName: Jane Doe\nRole: CEO\nCompany: Acme');
    expect(question).not.toContain('jane@acme.com');
    expect(question).not.toContain('linkedin');
  });
});

describe('AI per method: a key runs only where the user puts it', () => {
  let user: TestUser;
  beforeEach(async () => {
    user = await upworkUser();
  });

  it('every method uses the window until its key is put on it', async () => {
    await openAiKey(user.id);
    expect(await routeFor(user.id, 'findPeople')).toMatchObject({ site: 'chatgpt', via: 'tab', key: null });
    expect(await routeFor(user.id, 'proposal2')).toMatchObject({ site: 'chatgpt', via: 'tab', key: null });
    await keyOn(user.id, 'chatgpt', ['proposal2']);
    expect(await routeFor(user.id, 'proposal2')).toMatchObject({ via: 'api', key: expect.objectContaining({ kind: 'own' }) });
    // The other methods stay in the window.
    expect(await routeFor(user.id, 'findPeople')).toMatchObject({ via: 'tab' });
    expect(await routeFor(user.id, 'proposal3')).toMatchObject({ via: 'tab' });
    const me = await user.agent.get('/api/upwork/me').expect(200);
    expect(me.body.methods.proposal2).toMatchObject({ site: 'chatgpt', via: 'key', key: { last4: '1234', kind: 'own' }, fellBack: null });
    expect(me.body.methods.proposal3).toMatchObject({ via: 'window', key: null });
  });

  it('a key an admin shares is never used unless picked', async () => {
    const admin = await upworkUser('ADMIN');
    const shared = await openAiKey(admin.id, { shareWith: 'upwork' });
    // Set to "key" with no key of the user's own: nothing paid runs.
    await keyOn(user.id, 'chatgpt', ['proposal1']);
    expect(await routeFor(user.id, 'proposal1')).toMatchObject({ via: 'tab', fellBack: 'gone' });
    // Picked on the method: used.
    await user.agent.put('/api/upwork/me/methods').send({ proposal1: { via: 'key', keyId: shared.id } }).expect(200);
    expect(await routeFor(user.id, 'proposal1')).toMatchObject({ via: 'api', key: expect.objectContaining({ id: shared.id, kind: 'provided' }) });
    // A key the user may not use is refused.
    const stranger = await upworkUser();
    const theirs = await openAiKey(stranger.id);
    await user.agent.put('/api/upwork/me/methods').send({ proposal1: { via: 'key', keyId: theirs.id } }).expect(400);
  });

  it('a removed key goes back to the window', async () => {
    const key = await openAiKey(user.id);
    await user.agent.put('/api/upwork/me/methods').send({ proposal2: { site: 'chatgpt', via: 'key', keyId: key.id } }).expect(200);
    expect(await routeFor(user.id, 'proposal2')).toMatchObject({ via: 'api' });
    await user.agent.delete('/api/upwork/me/keys/openai').expect(204);
    expect(await routeFor(user.id, 'proposal2')).toMatchObject({ via: 'tab', key: null, fellBack: 'gone' });
    const me = await user.agent.get('/api/upwork/me/methods').expect(200);
    expect(me.body.methods.proposal2).toMatchObject({ via: 'key', key: null, fellBack: 'gone' });
  });

  it('another AI for a method starts in the window; the quick find can be off', async () => {
    await openAiKey(user.id);
    await keyOn(user.id, 'chatgpt', ['proposal3']);
    const saved = await user.agent.put('/api/upwork/me/methods').send({ proposal3: { site: 'claude' } }).expect(200);
    expect(saved.body.methods.proposal3).toMatchObject({ site: 'claude', via: 'window', keyId: null });
    await user.agent.put('/api/upwork/me/methods').send({ proposal3: { site: 'off' } }).expect(400);
    await user.agent.put('/api/upwork/me/methods').send({ quickFind: { site: 'off' } }).expect(200);
    expect(await routeFor(user.id, 'quickFind')).toBeNull();
    // The searches' AI is also kept in the old columns older pages read.
    await user.agent.put('/api/upwork/me/methods').send({ findPeople: { site: 'grok' } }).expect(200);
    expect((await user.agent.get('/api/upwork/me').expect(200)).body).toMatchObject({ preferredAi: 'grok', quickFind: 'off' });
  });

  it('the monthly cap: runs are counted, and at the cap the method asks in the window (one Telegram line)', async () => {
    const alerts: Array<[string, string]> = [];
    const before = problemHooks.failed;
    problemHooks.failed = async (_userId, problem, name) => {
      alerts.push([problem, name]);
    };
    try {
      const key = await openAiKey(user.id);
      await keyOn(user.id, 'chatgpt', ['proposal4']);
      await user.agent.put('/api/upwork/me/keys/openai/cap').send({ monthlyCap: 2 }).expect(200);
      await prisma.upworkKeyUse.create({ data: { keyId: key.id, userId: user.id, method: 'proposal4', month: new Date().toISOString().slice(0, 7), runs: 2 } });
      expect(await capOf(key.id)).toEqual({ cap: 2, runs: 2, reached: true });
      expect(await routeFor(user.id, 'proposal4')).toMatchObject({ via: 'tab', fellBack: 'cap' });
      expect(alerts).toEqual([['key cap', expect.stringMatching(/^openai · 2 runs \(\w+\)$/)]]);
      // Picked for one run at the cap: refused, with the reason.
      await expect(routeFor(user.id, 'proposal4', { via: 'api' })).rejects.toThrow(/used its 2 runs/);
      const uses = await user.agent.get('/api/upwork/me/key-uses').expect(200);
      expect(uses.body.keys).toEqual([expect.objectContaining({ id: key.id, monthlyCap: 2, runs: 2, mine: { proposal4: 2 } })]);
      await user.agent.put('/api/upwork/me/keys/openai/cap').send({ monthlyCap: null }).expect(200);
      expect(await routeFor(user.id, 'proposal4')).toMatchObject({ via: 'api' });
    } finally {
      problemHooks.failed = before;
    }
  });
});

describe('the Proposal tab', () => {
  let user: TestUser;
  let asked: Array<{ turns: Turn[]; choice?: ApiChoice; options?: AskOptions }>;
  let replies: string[];

  beforeEach(async () => {
    user = await upworkUser();
    asked = [];
    replies = [];
    providers.chatgpt = {
      ask: async (_key, turns, _level, choice, options) => {
        asked.push({ turns, choice, options });
        return replies.shift() ?? `===BEGIN===\nText ${asked.length}\n===END===`;
      },
      check: async () => ({}),
    };
  });
  afterEach(() => {
    delete providers.chatgpt;
    vi.restoreAllMocks();
  });

  const save = async (who: TestUser = user, data: Record<string, unknown> = {}) =>
    (await who.agent.post('/api/upwork/jobs').send({ jobs: [job(data)] }).expect(200)).body.jobs[0].id as string;
  const proposalOf = async (id: string, who: TestUser = user) => (await who.agent.get(`/api/upwork/jobs/${id}/proposal`).expect(200)).body;
  const settle = async (id: string) =>
    vi.waitFor(
      async () => {
        const seen = await proposalOf(id);
        expect(seen.steps.some((step: { status: string }) => step.status === 'working')).toBe(false);
        expect(seen.runAll).toBe(false);
      },
      { timeout: 5000, interval: 30 },
    );
  const onKeys = async () => {
    await openAiKey(user.id);
    await keyOn(user.id, 'chatgpt', ['proposal1', 'proposal2', 'proposal3', 'proposal4']);
  };

  it('chains the steps on a key: each from the one before, steps 2–4 without web search', async () => {
    await onKeys();
    await user.agent.put('/api/upwork/me/portfolio').send({ items: [{ title: 'Sales dashboard', link: 'https://github.com/me/dash', description: 'React + charts', skills: ['React'] }] }).expect(200);
    const id = await save();
    const empty = await proposalOf(id);
    expect(empty).toMatchObject({ mine: true, runAll: false, final: null, portfolioCount: 1 });
    expect(empty.steps.map((s: { step: number; blocked: boolean }) => [s.step, s.blocked])).toEqual([[1, false], [2, true], [3, true], [4, true]]);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(400);

    replies.push('===BEGIN===\n1. Sales dashboard https://github.com/me/dash\n===END===');
    const started = await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    expect(started.body.task).toBeNull();
    await settle(id);
    let seen = await proposalOf(id);
    expect(seen.steps[0]).toMatchObject({ text: '1. Sales dashboard https://github.com/me/dash', status: 'done', via: 'api', site: 'chatgpt', version: 1 });
    // Step 1 searches only when its switch is on (off by default); the question has the job and the portfolio.
    expect(asked[0]!.options).toEqual({ webSearch: false });
    expect(asked[0]!.turns[0]!.text).toContain('### My portfolio\n1. Sales dashboard');

    await user.agent.put(`/api/upwork/jobs/${id}/proposal/note`).send({ note: 'Say I can start Monday.' }).expect(200);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(200);
    await settle(id);
    const question2 = asked[1]!.turns[0]!.text;
    expect(question2).toContain('### My reference work (step 1)\n1. Sales dashboard');
    expect(question2).toContain('### My note for this proposal\nSay I can start Monday.');
    expect(question2).not.toContain('### Who I write to');
    expect(asked[1]!.options).toEqual({ webSearch: false });

    await user.agent.post(`/api/upwork/jobs/${id}/proposal/3/generate`).send({}).expect(200);
    await settle(id);
    replies.push('===BEGIN===\nFinal text, email me at a@b.com\n===END===');
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/4/generate`).send({}).expect(200);
    await settle(id);
    seen = await proposalOf(id);
    expect(asked[3]!.turns[0]!.text).toContain('### Links I may keep\nhttps://github.com/me/dash');
    expect(seen.final).toBe('Final text, email me at a@b.com');
    expect(seen.steps[3].check.issues.map((i: { kind: string }) => i.kind)).toContain('contact');
    expect(seen.steps.every((s: { outOfDate: boolean }) => !s.outOfDate)).toBe(true);

    // Step 1 again: the steps after it are out of date, and kept.
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    await settle(id);
    seen = await proposalOf(id);
    expect(seen.steps.map((s: { outOfDate: boolean }) => s.outOfDate)).toEqual([false, true, false, false]);
    expect(seen.steps[1].text).toBeTruthy();

    // Runs are counted per method.
    const uses = await user.agent.get('/api/upwork/me/key-uses').expect(200);
    expect(uses.body.keys[0].mine).toEqual({ proposal1: 2, proposal2: 1, proposal3: 1, proposal4: 1 });
  });

  it('Run all runs every empty or out-of-date step in order, and stops at a failure', async () => {
    await onKeys();
    const id = await save();
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({}).expect(200);
    await settle(id);
    let seen = await proposalOf(id);
    expect(seen.steps.map((s: { text: string }) => s.text)).toEqual(['Text 1', 'Text 2', 'Text 3', 'Text 4']);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({}).expect(400);

    // A hand edit of step 2: steps 3 and 4 run again; 1 and 2 stay.
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/2`).send({ text: 'My own step 2' }).expect(200);
    seen = await proposalOf(id);
    expect(seen.steps[1]).toMatchObject({ text: 'My own step 2', via: 'hand', undo: 1 });
    expect(seen.steps[2].outOfDate).toBe(true);
    replies.push('===BEGIN===\nStep 3 from my text\n===END===', '===BEGIN===\n\n===END===', '===BEGIN===\n===END===');
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({}).expect(200);
    await settle(id);
    seen = await proposalOf(id);
    expect(asked[4]!.turns[0]!.text).toContain('### The proposal to rewrite\nMy own step 2');
    expect(seen.steps[2]).toMatchObject({ text: 'Step 3 from my text', outOfDate: false });
    // Step 4 answered nothing twice: failed, its old text kept, Run all off.
    expect(asked[5]!.turns).toHaveLength(1);
    expect(asked[6]!.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user']);
    expect(seen.steps[3]).toMatchObject({ status: 'failed', text: 'Text 4', outOfDate: true });
    expect(seen.runAll).toBe(false);

    // Undo: the text before comes back.
    const undone = await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/undo`).send({}).expect(200);
    expect(undone.body.steps[1]).toMatchObject({ text: 'Text 2', via: 'api', undo: 0 });
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/undo`).send({}).expect(400);
  });

  it('in betaU’s window: a task for the step, without web search, and the answer is the step’s text', async () => {
    const admin = await upworkUser('ADMIN');
    const token = (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body.token as string;
    const bearer = { Authorization: `Bearer ${token}` };
    const id = await save();
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/1`).send({ text: 'My references, typed' }).expect(200);

    const started = await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(200);
    const task = started.body.task as { id: string; site: string };
    expect(task.site).toBe('chatgpt');
    expect(started.body.steps[1]).toMatchObject({ status: 'waiting', task: { id: task.id, auto: false } });
    // Asked again while it runs: refused.
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(409);

    const read = await request().get(`/api/upwork/ai-tasks/${task.id}`).set(bearer).expect(200);
    expect(read.body).toMatchObject({ kind: 'proposal', step: 2, webSearch: false, choice: { model: 'GPT-6.2 Sol', effort: 'medium' } });
    expect(read.body.question).toContain('My references, typed');
    expect((await proposalOf(id)).steps[1].status).toBe('working');

    const again = await request().post(`/api/upwork/ai-tasks/${task.id}/answer`).set(bearer).send({ answer: '===BEGIN===\n===END===' }).expect(200);
    expect(again.body).toMatchObject({ again: true });
    const done = await request().post(`/api/upwork/ai-tasks/${task.id}/answer`).set(bearer).send({ answer: '===BEGIN===\nHi Justin, …\n===END===' }).expect(200);
    expect(done.body).toMatchObject({ done: true });
    expect((await proposalOf(id)).steps[1]).toMatchObject({ text: 'Hi Justin, …', status: 'done', via: 'tab', model: 'GPT-6.2 Sol' });
    expect(asked).toHaveLength(0);
  });

  it('Run all in the window: the later steps wait for betaU by themselves; Stop ends it', async () => {
    const admin = await upworkUser('ADMIN');
    const token = (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body.token as string;
    const bearer = { Authorization: `Bearer ${token}` };
    const id = await save();
    const started = await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({}).expect(200);
    const first = started.body.task.id as string;
    await request().get(`/api/upwork/ai-tasks/${first}`).set(bearer).expect(200);
    await request().post(`/api/upwork/ai-tasks/${first}/answer`).set(bearer).send({ answer: '===BEGIN===\nRefs\n===END===' }).expect(200);
    const seen = await proposalOf(id);
    expect(seen.runAll).toBe(true);
    expect(seen.steps[1]).toMatchObject({ status: 'waiting', task: expect.objectContaining({ auto: true }) });
    const next = await request().get('/api/upwork/ai-tasks/next').set(bearer).expect(200);
    expect(next.body.task).toMatchObject({ id: seen.steps[1].task.id, auto: true });

    const stopped = await user.agent.post(`/api/upwork/jobs/${id}/proposal/stop`).send({}).expect(200);
    expect(stopped.body.runAll).toBe(false);
    expect(stopped.body.steps[1]).toMatchObject({ status: 'idle', message: 'Stopped.', task: null });
    // The stopped task's late answer changes nothing.
    await request().post(`/api/upwork/ai-tasks/${seen.steps[1].task.id}/answer`).set(bearer).send({ answer: 'late' }).expect(409);
    expect((await proposalOf(id)).steps[1].text).toBeNull();
  });

  it('a failed window run: the step says why; an admin reads another user’s proposal but cannot change it', async () => {
    const admin = await upworkUser('ADMIN');
    const token = (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body.token as string;
    const id = await save();
    const started = await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    await request().post(`/api/upwork/ai-tasks/${started.body.task.id}/failed`).set({ Authorization: `Bearer ${token}` }).send({ reason: 'ChatGPT is signed out.' }).expect(204);
    expect((await proposalOf(id)).steps[0]).toMatchObject({ status: 'failed', message: 'ChatGPT is signed out.' });

    const read = await proposalOf(id, admin);
    expect(read.mine).toBe(false);
    await admin.agent.put(`/api/upwork/jobs/${id}/proposal/1`).send({ text: 'x' }).expect(403);
    await admin.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(403);
    const stranger = await upworkUser();
    await stranger.agent.get(`/api/upwork/jobs/${id}/proposal`).expect(404);
  });

  it('step 1 lists 5 works; the ones ticked (one or more) are all step 2 gets', async () => {
    await onKeys();
    const id = await save();
    replies.push(`===BEGIN===\n${FIVE_WORKS}\n===END===`);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    await settle(id);
    expect(asked[0]!.turns[0]!.text).toContain('pick the 5 projects closest');
    expect(asked[0]!.turns[0]!.text).toContain('Write each project as a numbered item');
    let seen = await proposalOf(id);
    expect(seen.steps[0].items).toHaveLength(5);
    expect(seen.steps[0].picked).toEqual([1, 2, 3, 4, 5]);
    expect(seen.steps[1].items).toBeUndefined();

    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(200);
    await settle(id);
    expect(asked[1]!.turns[0]!.text).toContain('4. Invoice app');

    // Ticking changes step 1 for the steps after it.
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/picks`).send({ picks: [] }).expect(400);
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/picks`).send({ picks: [9] }).expect(400);
    const ticked = await user.agent.put(`/api/upwork/jobs/${id}/proposal/picks`).send({ picks: [3, 1] }).expect(200);
    expect(ticked.body.steps[0]).toMatchObject({ picked: [1, 3], undo: 0 });
    expect(ticked.body.steps[1].outOfDate).toBe(true);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(200);
    await settle(id);
    const question = asked[2]!.turns[0]!.text;
    expect(question).toContain('1. **Sales dashboard**');
    expect(question).toContain('3) CRM sync');
    expect(question).not.toContain('Shop admin');
    expect(question).not.toContain('Invoice app');
    seen = await proposalOf(id);
    expect(seen.steps[1].outOfDate).toBe(false);

    // A new step 1: every work is ticked again.
    replies.push(`===BEGIN===\n${FIVE_WORKS}\n===END===`);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    await settle(id);
    expect((await proposalOf(id)).steps[0].picked).toEqual([1, 2, 3, 4, 5]);
  });

  it('prompts: one’s own per step, Reset to default; and they reach the question', async () => {
    await onKeys();
    const saved = await user.agent.put('/api/upwork/me/prompts').send({ '1': 'Pick ONE project only.' }).expect(200);
    expect(saved.body.prompts['1']).toEqual({ text: 'Pick ONE project only.', custom: true });
    expect(saved.body.prompts['2'].custom).toBe(false);
    const id = await save();
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    await settle(id);
    expect(asked[0]!.turns[0]!.text.startsWith('Pick ONE project only.')).toBe(true);
    const reset = await user.agent.put('/api/upwork/me/prompts').send({ '1': null }).expect(200);
    expect(reset.body.prompts['1'].custom).toBe(false);
    await user.agent.put('/api/upwork/me/portfolio').send({ items: [{ title: 'X', link: 'not a link' }] }).expect(400);
  });
});
