import { afterEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../src/prisma.js';
import { newProfileToken } from '../src/auth/profile-tokens.js';
import * as aiConfig from '../src/ai-config/ai-config.service.js';
import * as providers from '../src/resume/providers/index.js';
import { createAdmin, request } from './helpers.js';

/** QUESTION-GROUPS-PLAN phases 1 and 2: groups of Study's questions, a Profile's answers, Generate, betaR's download. */

async function standaloneProfile(firstName = 'Avery'): Promise<string> {
  const row = await prisma.profile.create({ data: { firstName, lastName: 'Lane', email: `${firstName.toLowerCase()}@example.com` }, select: { id: true } });
  return row.id;
}

async function tokenFor(profileId: string, createdById: string): Promise<string> {
  const { token, tokenHash, prefix } = newProfileToken();
  await prisma.profileToken.create({ data: { profileId, tokenHash, prefix, label: 'test', createdById } });
  return token;
}

const SPONSOR_1 = 'Will you now or in the future require sponsorship for employment visa status?';
const SPONSOR_2 = 'Do you need visa sponsorship?';
const PAGE_A = {
  site: 'greenhouse',
  job: 'Acme — Backend Engineer',
  fields: [
    { question: SPONSOR_1, element: 'radio group', options: ['Yes', 'No'], answer: 'No', source: 'Profile / common answers', group: 'rule:needsSponsorship' },
    { question: 'Email', element: 'text', answer: 'avery@example.com', source: 'Profile / common answers', group: 'profile:email' },
    { question: 'How many years of Kafka experience do you have?', element: 'text', answer: '5', source: 'ChatGPT · technical', type: 'technical' },
    { question: 'Are you comfortable with on-call rotations?', element: 'dropdown', options: ['Yes', 'No'], answer: 'Yes', source: 'ChatGPT' },
  ],
};
const PAGE_B = {
  site: 'lever',
  job: 'Globex — SRE',
  fields: [
    { question: SPONSOR_2, element: 'radio group', options: ['Yes', 'No'], answer: 'No', source: 'Profile / common answers', group: 'rule:needsSponsorship' },
    // Worded as Profile A's on-call question, answered by ChatGPT without a rule.
    { question: 'Are you comfortable with on call rotations', element: 'dropdown', options: ['Yes', 'No'], answer: 'No', source: 'ChatGPT' },
    { question: 'Are you willing to work weekends?', element: 'dropdown', options: ['Yes', 'No'], answer: '', source: 'Left empty' },
  ],
};

type Group = { key: string; kind: string; fromProfile: boolean; title: string; wordings: string[]; sites: string[]; answer: unknown; origin: string | null; checked: boolean; merged: { key: string }[] };

async function setup() {
  const admin = await createAdmin();
  const a = await standaloneProfile('Avery');
  const b = await standaloneProfile('Blake');
  await admin.agent.post(`/api/profiles/${a}/apply-defaults/learned`).send(PAGE_A).expect(200);
  await admin.agent.post(`/api/profiles/${b}/apply-defaults/learned`).send(PAGE_B).expect(200);
  const list = async (id: string) => (await admin.agent.get(`/api/profiles/${id}/questions`).expect(200)).body as { version: string; groups: Group[] };
  const group = async (id: string, key: string) => (await list(id)).groups.find((item) => item.key === key);
  return { admin, a, b, list, group };
}

const fakeAi = (answers: (questions: { key: string; question: string }[]) => { key: string; answer: string }[]) => {
  vi.spyOn(aiConfig, 'resolveAiConfigFor').mockResolvedValue({ provider: 'openai', apiKey: 'test-key', model: 'test-model', timeoutMs: 110_000 });
  const generate = vi.fn(async (_config: unknown, request: { user: string }) => {
    const questions = JSON.parse(request.user.split('The questions:\n')[1] ?? '[]') as { key: string; question: string }[];
    return { answers: answers(questions) };
  });
  vi.spyOn(providers, 'loadProvider').mockResolvedValue({ generate, chat: async function* () {}, listModels: async () => [] } as never);
  return generate;
};

afterEach(() => vi.restoreAllMocks());

describe('/api/profiles/:id/questions', () => {
  it('groups every Profile’s questions: by the rule that answered them, by their wording; Personal and Technical', async () => {
    const { a, b, list } = await setup();
    const { groups } = await list(b);
    const sponsor = groups.find((item) => item.key === 'rule:needsSponsorship')!;
    expect(sponsor).toMatchObject({ kind: 'personal', fromProfile: false, sites: ['greenhouse', 'lever'] });
    expect(sponsor.wordings.sort()).toEqual([SPONSOR_2, SPONSOR_1].sort());
    // Worded alike (case, punctuation): one group, from both Profiles.
    const onCall = groups.find((item) => /on.call/i.test(item.title))!;
    expect(onCall.wordings).toHaveLength(2);
    expect(groups.find((item) => item.key === 'profile:email')).toMatchObject({ fromProfile: true, answer: null });
    const kafka = groups.find((item) => /kafka/i.test(item.title))!;
    expect(kafka.kind).toBe('technical');
    // A technical question keeps no answer.
    const rows = await prisma.profileLearnedField.findMany({ where: { profileId: a, kind: 'technical' } });
    expect(rows.map((row) => [row.lastAnswer, row.answers, row.lastSource])).toEqual([[null, [], 'Technical: AI each job']]);
  });

  it('Generate copies this Profile’s own form answers, then AI writes the rest; never an edited one', async () => {
    const { admin, a, b, group } = await setup();
    const generate = fakeAi((questions) => questions.map((item) => ({ key: item.key, answer: /weekend/i.test(item.question) ? 'Yes' : /sponsor/i.test(item.question) ? 'No' : '' })));

    const made = (await admin.agent.post(`/api/profiles/${b}/questions/generate`).send({}).expect(200)).body;
    // Blake answered sponsorship (No) and on-call (No) on forms; only "weekends" was left empty.
    expect(made).toMatchObject({ copied: 2, generated: 1, left: 0 });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(await group(b, 'rule:needsSponsorship')).toMatchObject({ answer: 'No', origin: 'forms', checked: false });
    const weekends = (await admin.agent.get(`/api/profiles/${b}/questions`).expect(200)).body.groups.find((item: Group) => /weekend/i.test(item.title));
    expect(weekends).toMatchObject({ answer: 'Yes', origin: 'ai' });

    // An edit is checked, and Generate leaves it alone.
    await admin.agent.put(`/api/profiles/${b}/questions/answer`).send({ key: weekends.key, answer: 'No' }).expect(200);
    expect(await group(b, weekends.key)).toMatchObject({ answer: 'No', origin: 'edited', checked: true });
    await admin.agent.put(`/api/profiles/${b}/questions/check`).send({ key: weekends.key, checked: false }).expect(200);
    expect(await group(b, weekends.key)).toMatchObject({ checked: false });
    expect((await admin.agent.post(`/api/profiles/${b}/questions/generate`).send({}).expect(200)).body).toMatchObject({ copied: 0, generated: 0 });
    expect(await group(b, weekends.key)).toMatchObject({ answer: 'No' });

    // Profile A's own answers are its own: its on-call is Yes (its form), not Blake's No.
    await admin.agent.post(`/api/profiles/${a}/questions/generate`).send({}).expect(200);
    const onCallA = (await admin.agent.get(`/api/profiles/${a}/questions`).expect(200)).body.groups.find((item: Group) => /on.call/i.test(item.title));
    expect(onCallA).toMatchObject({ answer: 'Yes', origin: 'forms' });
    // Technical and from-the-Profile groups never get an answer.
    const sent = generate.mock.calls.flatMap((call) => JSON.parse((call[1] as { user: string }).user.split('The questions:\n')[1] ?? '[]') as { key: string }[]);
    expect(sent.some((item) => /kafka|profile:/i.test(item.key))).toBe(false);
  });

  it('no key for the chosen AI: the questions wait for betaR’s tab, which takes a part and sends the answers back', async () => {
    const { admin, b, group } = await setup();
    vi.spyOn(aiConfig, 'resolveAiConfigFor').mockResolvedValue(null);
    const made = (await admin.agent.post(`/api/profiles/${b}/questions/generate`).send({ provider: 'gemini' }).expect(200)).body;
    expect(made).toMatchObject({ copied: 2, generated: 0, left: 1, queued: 1, provider: 'gemini' });
    expect(made.message).toMatch(/wait for betaR.*Gemini tab/);
    const page = (await admin.agent.get(`/api/profiles/${b}/questions`).expect(200)).body;
    expect(page.tab).toMatchObject({ queued: 1, taken: 0, provider: 'gemini', failed: null });
    expect(page.platforms.map((item: { id: string; way: string }) => `${item.id}:${item.way}`)).toEqual(['openai:tab', 'anthropic:tab', 'gemini:tab', 'deepseek:tab', 'grok:tab']);

    // betaR on the Profile's token takes it: the Gemini tab, the message, the questions by id.
    const bearer = `Bearer ${await tokenFor(b, admin.id)}`;
    const { job } = (await request().get(`/api/profiles/${b}/questions/generate/next?worker=chrome%20%C2%B7%20PC-1`).set('authorization', bearer).expect(200)).body;
    expect(job).toMatchObject({ provider: 'gemini', site: 'gemini', name: 'Gemini' });
    expect(job.items).toEqual([{ id: expect.stringMatching(/^q:/), question: 'Are you willing to work weekends?', choices: ['Yes', 'No'] }]);
    expect(job.prompt).toMatch(/Avery|Blake/);
    expect(job.prompt).toMatch(/"id":"<the question's id>"/);
    // Taken: nobody else gets it.
    expect((await request().get(`/api/profiles/${b}/questions/generate/next`).set('authorization', bearer).expect(200)).body).toEqual({ job: null });
    expect((await admin.agent.get(`/api/profiles/${b}/questions`).expect(200)).body.tab).toMatchObject({ queued: 0, taken: 1, takenBy: 'chrome · PC-1' });

    const done = (await request()
      .post(`/api/profiles/${b}/questions/generate/${job.id}/result`)
      .set('authorization', bearer)
      .send({ answers: [{ id: job.items[0].id, answer: 'Yes' }, { id: 'rule:needsSponsorship', answer: 'Yes' }], worker: 'chrome · PC-1' })
      .expect(200)).body;
    // Only the part's own questions; the sponsorship copied from forms stays.
    expect(done).toEqual({ saved: 1, status: 'done' });
    expect(await group(b, job.items[0].id)).toMatchObject({ answer: 'Yes', origin: 'ai' });
    expect(await group(b, 'rule:needsSponsorship')).toMatchObject({ answer: 'No', origin: 'forms' });
    expect((await admin.agent.get(`/api/profiles/${b}/questions`).expect(200)).body.tab).toMatchObject({ queued: 0, taken: 0, answered: 1, failed: null });
    // Sent twice: nothing more.
    expect((await request().post(`/api/profiles/${b}/questions/generate/${job.id}/result`).set('authorization', bearer).send({ answers: [] }).expect(200)).body).toEqual({ saved: 0, status: 'done' });
  });

  it('a tab that could not answer: the page shows why; Stop drops waiting parts; Grok is always a tab', async () => {
    const { admin, b } = await setup();
    vi.spyOn(aiConfig, 'resolveAiConfigFor').mockResolvedValue({ provider: 'openai', apiKey: 'k', model: 'm', timeoutMs: 1000 });
    expect((await admin.agent.post(`/api/profiles/${b}/questions/generate`).send({ provider: 'grok' }).expect(200)).body).toMatchObject({ queued: 1, provider: 'grok' });
    const bearer = `Bearer ${await tokenFor(b, admin.id)}`;
    const { job } = (await request().get(`/api/profiles/${b}/questions/generate/next`).set('authorization', bearer).expect(200)).body;
    expect(job.site).toBe('grok');
    await request().post(`/api/profiles/${b}/questions/generate/${job.id}/result`).set('authorization', bearer).send({ error: 'Sign in to Grok.' }).expect(200);
    expect((await admin.agent.get(`/api/profiles/${b}/questions`).expect(200)).body.tab).toMatchObject({ queued: 0, taken: 0, failed: { error: 'Sign in to Grok.' } });

    // Try again, then Stop.
    expect((await admin.agent.post(`/api/profiles/${b}/questions/generate`).send({ provider: 'grok' }).expect(200)).body.queued).toBe(1);
    expect((await admin.agent.post(`/api/profiles/${b}/questions/generate/cancel`).expect(200)).body).toEqual({ stopped: 1 });
    expect((await request().get(`/api/profiles/${b}/questions/generate/next`).set('authorization', bearer).expect(200)).body).toEqual({ job: null });
    // Another Profile's token never sees this Profile's parts.
    const other = await standaloneProfile('Casey');
    await request().get(`/api/profiles/${b}/questions/generate/next`).set('authorization', `Bearer ${await tokenFor(other, admin.id)}`).expect(403);
  });

  it('betaR’s Autofill window saves answers: the bidder’s over any answer, ChatGPT’s only where none; never Technical', async () => {
    const { admin, b, group } = await setup();
    const bearer = `Bearer ${await tokenFor(b, admin.id)}`;
    const save = (body: object) => request().post(`/api/profiles/${b}/questions/save`).set('authorization', bearer).send(body).expect(200);
    await admin.agent.put(`/api/profiles/${b}/questions/answer`).send({ key: 'rule:needsSponsorship', answer: 'No' }).expect(200);

    // ChatGPT's (forms): the sponsorship has an answer, the new question gets one.
    const first = (await save({ site: 'ashby', job: 'Initech — SWE', origin: 'forms', items: [
      { question: SPONSOR_2, answer: 'Yes' },
      { question: 'Can you work from the office 3 days a week?', answer: 'Yes', element: 'radio group', options: ['Yes', 'No'] },
      { question: 'How many years of Kafka experience do you have?', answer: '7' },
      { question: 'Email', answer: 'b@example.com' },
    ] })).body;
    expect(first.saved).toBe(1);
    expect(first.skipped.map((item: { why: string }) => item.why).sort()).toEqual(['from the Profile', 'has an answer', 'technical']);
    expect(await group(b, 'rule:needsSponsorship')).toMatchObject({ answer: 'No', origin: 'edited' });
    const office = (await admin.agent.get(`/api/profiles/${b}/questions`).expect(200)).body.groups.find((item: Group) => /office 3 days/.test(item.title));
    expect(office).toMatchObject({ answer: 'Yes', origin: 'forms', checked: false, sites: ['ashby'] });

    // The bidder's own (edited): over the answer, Checked.
    expect((await save({ site: 'ashby', items: [{ question: SPONSOR_2, answer: 'Yes' }] })).body.saved).toBe(1);
    expect(await group(b, 'rule:needsSponsorship')).toMatchObject({ answer: 'Yes', origin: 'edited', checked: true });
    // And betaR's download has it at once.
    const items = (await request().get(`/api/profiles/${b}/questions/betar`).set('authorization', bearer).expect(200)).body.items;
    expect(items).toEqual(expect.arrayContaining([{ question: SPONSOR_1, answer: 'Yes', group: 'rule:needsSponsorship' }]));
  });

  it('live: a change reaches the betaRs of that Profile (a Move, everyone), and the Job sites switches too', async () => {
    const { admin, a, b, list } = await setup();
    const live = await import('../src/profiles/question-live.js');
    live.resetForTests();
    const stream = (profileId: string) => {
      const writes: string[] = [];
      let close = () => {};
      const res = {
        status: () => res,
        setHeader: () => res,
        flushHeaders: () => undefined,
        write: (chunk: string) => writes.push(chunk),
        on: (_event: string, fn: () => void) => (close = fn),
      };
      live.openStream(res as never, profileId);
      return { signals: () => writes.filter((w) => w.startsWith('event:')).map((w) => JSON.parse(w.split('data: ')[1] ?? '{}').signals), close: () => close() };
    };
    const sa = stream(a);
    const sb = stream(b);
    expect(live.listenerCount(b)).toBe(1);

    await admin.agent.put(`/api/profiles/${b}/questions/answer`).send({ key: 'rule:needsSponsorship', answer: 'No' }).expect(200);
    live.flushNow();
    expect(sb.signals()).toEqual([['questions']]);
    expect(sa.signals()).toEqual([]);

    const weekends = (await list(b)).groups.find((item) => /weekend/i.test(item.title))!;
    await admin.agent.post(`/api/profiles/${b}/questions/move`).send({ key: weekends.key, kind: 'technical' }).expect(200);
    live.flushNow();
    expect(sa.signals()).toEqual([['questions']]);
    expect(sb.signals()).toHaveLength(2);

    // The Job sites tab saves the shared answers document: "defaults".
    await admin.agent.put(`/api/profiles/${a}/apply-defaults`).send({ baseVersion: 0, defaults: { schema: 1, sites: { lever: { autoSubmit: 'off' } } }, summary: 'Lever: Off' }).expect(200);
    live.flushNow();
    expect(sa.signals().at(-1)).toEqual(['defaults']);

    sa.close();
    sb.close();
    expect(live.listenerCount()).toBe(0);
  });

  it('the token may open its own Profile’s live stream', async () => {
    const { admin, b } = await setup();
    const bearer = `Bearer ${await tokenFor(b, admin.id)}`;
    const { createApp } = await import('../src/app.js');
    const server = createApp().listen(0);
    try {
      const port = (server.address() as { port: number }).port;
      const abort = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/profiles/${b}/questions/live`, { headers: { authorization: bearer }, signal: abort.signal });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
      const reader = res.body!.getReader();
      const first = new TextDecoder().decode((await reader.read()).value);
      expect(first).toMatch(/retry: 5000/);
      abort.abort();
    } finally {
      server.close();
    }
  });

  it('Move to Technical / Personal is for every Profile; Merge joins two groups and moves the answer; Split undoes it', async () => {
    const { admin, a, b, list, group } = await setup();
    const weekends = (await list(b)).groups.find((item) => /weekend/i.test(item.title))!;
    await admin.agent.put(`/api/profiles/${b}/questions/answer`).send({ key: weekends.key, answer: 'Yes' }).expect(200);

    await admin.agent.post(`/api/profiles/${b}/questions/move`).send({ key: weekends.key, kind: 'technical' }).expect(200);
    expect(await group(a, weekends.key)).toMatchObject({ kind: 'technical', answer: null });
    await admin.agent.post(`/api/profiles/${a}/questions/move`).send({ key: weekends.key, kind: 'personal' }).expect(200);
    expect(await group(b, weekends.key)).toMatchObject({ kind: 'personal', answer: 'Yes' });

    const onCall = (await list(b)).groups.find((item) => /on.call/i.test(item.title))!;
    await admin.agent.post(`/api/profiles/${b}/questions/merge`).send({ from: weekends.key, into: onCall.key }).expect(200);
    const joined = await group(b, onCall.key);
    expect(joined!.wordings).toContain('Are you willing to work weekends?');
    expect(joined!.merged.map((item) => item.key)).toEqual([weekends.key]);
    // Blake had no on-call answer on the page yet: weekends' Yes moved along.
    expect(joined).toMatchObject({ answer: 'Yes' });
    expect(await group(b, weekends.key)).toBeUndefined();
    await admin.agent.post(`/api/profiles/${b}/questions/merge`).send({ from: onCall.key, into: onCall.key }).expect(400);

    await admin.agent.post(`/api/profiles/${b}/questions/split`).send({ key: weekends.key }).expect(200);
    expect((await group(b, weekends.key))!.wordings).toEqual(['Are you willing to work weekends?']);
    await admin.agent.post(`/api/profiles/${b}/questions/split`).send({ key: weekends.key }).expect(404);
  });

  it('betaR downloads every wording of the answered Personal groups with a version, and the Technical wordings', async () => {
    const { admin, b } = await setup();
    await admin.agent.put(`/api/profiles/${b}/questions/answer`).send({ key: 'rule:needsSponsorship', answer: 'No' }).expect(200);
    const bearer = `Bearer ${await tokenFor(b, admin.id)}`;
    const first = (await request().get(`/api/profiles/${b}/questions/betar`).set('authorization', bearer).expect(200)).body;
    expect(first.items).toEqual(
      expect.arrayContaining([
        { question: SPONSOR_1, answer: 'No', group: 'rule:needsSponsorship' },
        { question: SPONSOR_2, answer: 'No', group: 'rule:needsSponsorship' },
      ]),
    );
    expect(first.items).toHaveLength(2);
    expect(first.technical).toEqual(['How many years of Kafka experience do you have?']);
    // The same version: nothing else.
    expect((await request().get(`/api/profiles/${b}/questions/betar?version=${first.version}`).set('authorization', bearer).expect(200)).body).toEqual({ version: first.version, same: true });
    // A change: a new version.
    await admin.agent.put(`/api/profiles/${b}/questions/answer`).send({ key: 'rule:needsSponsorship', answer: 'Yes' }).expect(200);
    const after = (await request().get(`/api/profiles/${b}/questions/betar?version=${first.version}`).set('authorization', bearer).expect(200)).body;
    expect(after.version).not.toBe(first.version);
    expect(after.items[0].answer).toBe('Yes');
    // A token only downloads; the answers are changed on the Profile page.
    await request().put(`/api/profiles/${b}/questions/answer`).set('authorization', bearer).send({ key: 'rule:needsSponsorship', answer: 'No' }).expect(403);
    await request().get(`/api/profiles/${b}/questions/betar`).expect(401);
  });

  it('refuses an answer for a Technical or from-the-Profile group, and a group that does not exist', async () => {
    const { admin, b, list } = await setup();
    const kafka = (await list(b)).groups.find((item) => /kafka/i.test(item.title))!;
    await admin.agent.put(`/api/profiles/${b}/questions/answer`).send({ key: kafka.key, answer: '5' }).expect(400);
    await admin.agent.put(`/api/profiles/${b}/questions/answer`).send({ key: 'profile:email', answer: 'x@example.com' }).expect(400);
    await admin.agent.put(`/api/profiles/${b}/questions/answer`).send({ key: 'q:nothing like this', answer: 'Yes' }).expect(404);
  });
});
