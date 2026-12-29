import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { AiKeyError, providers, type Turn } from '../src/ai/web-search/index.js';
import { startLinkedin } from '../src/upwork/linkedin.service.js';
import { checkSilentWatches, watchHooks } from '../src/upwork/watch.js';
import { tokenHooks } from '../src/upwork/upwork-tokens.js';
import { englishOfAnswer, forgetEnglish, translator } from '../src/upwork/translate.js';
import { parseLinkedinAnswer, questionData, realProfile } from '../src/upwork/questions.js';
import { realCompany } from '../src/upwork/contact-text.js';
import { createUser, keyOn, request, type TestUser } from './helpers.js';

async function upworkUser(level: 'USER' | 'ADMIN' = 'USER'): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: level } });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  return user;
}

const DESCRIPTION = 'Apps Built With AI (https://appsbuiltwithai.com/) builds apps. About us: https://appsbuiltwithai.com/';

let n = 0;
function job(overrides: Record<string, unknown> = {}) {
  n += 1;
  return {
    upworkId: `~02${String(n).padStart(16, '0')}`,
    url: `https://www.upwork.com/jobs/~02${String(n).padStart(16, '0')}`,
    title: 'React developer',
    description: DESCRIPTION,
    clientName: 'Justin',
    clientCity: 'Atlanta',
    clientCountry: 'United States',
    ...overrides,
  };
}

const person = (name: string, linkedin: string, extra: Record<string, unknown> = {}) => ({
  name,
  title: 'Founder & CEO',
  company: 'Apps Built With AI',
  location: 'Atlanta',
  linkedin,
  match: 'strong',
  reason: 'same company and city',
  source: 'https://appsbuiltwithai.com/about',
  ...extra,
});

const answerWith = (people: unknown[]) => JSON.stringify({ people });

describe('reading an AI’s answer', () => {
  it('keeps real profiles (without a reason: possible), and drops made-up ones', () => {
    expect(realProfile('https://www.linkedin.com/in/...')).toBeNull();
    expect(realProfile('https://www.linkedin.com/in/username')).toBeNull();
    expect(realProfile('https://linkedin.com/in/jane-doe-1a2b?trk=x')).toBe('https://www.linkedin.com/in/jane-doe-1a2b');
    expect(realProfile('https://www.linkedin.com/company/acme')).toBeNull();
    const found = parseLinkedinAnswer(
      'Here you go:\n```json\n' +
        answerWith([
          person('Jane Doe', 'https://www.linkedin.com/in/jane-doe-4b2a1c'),
          person('Made Up', 'https://www.linkedin.com/in/...'),
          person('No Reason', 'https://www.linkedin.com/in/noreason', { reason: '' }),
          person('Sam Poe', 'linkedin.com/in/sampoe', { match: 'maybe', source: 'not a page' }),
        ]) +
        '\n```',
    )?.people;
    // A made-up profile is dropped, but the person stays when a page names them.
    expect(found).toEqual([
      expect.objectContaining({ name: 'Jane Doe', match: 'strong', linkedin: 'https://www.linkedin.com/in/jane-doe-4b2a1c' }),
      expect.objectContaining({ name: 'Made Up', linkedin: null, source: 'https://appsbuiltwithai.com/about' }),
      // A real profile without a reason is kept, as a possible match.
      expect.objectContaining({ name: 'No Reason', match: 'possible', reason: 'LinkedIn profile found', linkedin: 'https://www.linkedin.com/in/noreason' }),
      expect.objectContaining({ name: 'Sam Poe', match: 'possible', source: null, linkedin: 'https://www.linkedin.com/in/sampoe' }),
    ]);
    expect(parseLinkedinAnswer('I could not find anyone.')).toBeNull();
    expect(parseLinkedinAnswer('{"people": []}')?.people).toEqual([]);
    // Gemini's wrapper (2026-12-14): the answer inside is taken.
    expect(parseLinkedinAnswer('Gemini said { "answer_format": { "people": [] } }')?.people).toEqual([]);
  });
});

describe('Find LinkedIn', () => {
  let user: TestUser;
  let questions: Turn[][];
  let replies: string[];

  beforeEach(async () => {
    questions = [];
    replies = [];
    providers.chatgpt = {
      ask: async (_key, turns) => {
        questions.push(turns);
        return replies.shift() ?? answerWith([]);
      },
      check: async () => ({}),
    };
    user = await upworkUser();
  });
  afterEach(() => {
    delete providers.chatgpt;
    vi.restoreAllMocks();
  });

  // The key, put on the searches (a key runs only where the user puts it).
  const giveKey = async (userId: string) => {
    const key = await prisma.userServiceKey.create({ data: { userId, service: 'openai', keyEncrypted: encryptSecret('sk-test-1234'), last4: '1234' } });
    await keyOn(userId, 'chatgpt', ['findPeople', 'contactAi']);
    return key;
  };
  const save = async (who: TestUser, data: Record<string, unknown> = {}) =>
    (await who.agent.post('/api/upwork/jobs').send({ jobs: [job(data)] }).expect(200)).body.jobs[0].id as string;
  const jobOf = async (id: string) => (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
  const view = async (id: string, who: TestUser = user) => (await who.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body;
  const find = async (id: string, input = {}) => {
    await (await startLinkedin(user.id, await jobOf(id), { ai: 'chatgpt', ...input })).done;
    return view(id);
  };

  it('asks the preferred AI with the user’s key, and shows the people to the job’s users only', async () => {
    await giveKey(user.id);
    await user.agent.put('/api/upwork/me').send({ preferredAi: 'chatgpt' }).expect(200);
    const id = await save(user);
    replies.push(answerWith([person('Jane Doe', 'https://www.linkedin.com/in/jane-doe-4b2a1c'), person('Invented', 'https://www.linkedin.com/in/...')]));
    const started = await user.agent.post(`/api/upwork/jobs/${id}/linkedin/find`).send({}).expect(202);
    expect(started.body.linkedin).toMatchObject({ service: 'chatgpt', via: 'api' });
    expect(['finding', 'found']).toContain(started.body.linkedin.status);
    await vi.waitFor(async () => expect((await view(id)).linkedin.status).toBe('found'));
    const seen = await view(id);
    expect(seen.people).toEqual([
      // What the AI found is on the person's card at once, "not checked".
      expect.objectContaining({ name: 'Jane Doe', match: 'strong', foundBy: 'ChatGPT', right: false, contact: expect.objectContaining({ status: 'found' }) }),
      expect.objectContaining({ name: 'Invented', linkedin: null, contact: expect.objectContaining({ status: 'none' }) }),
    ]);
    expect(seen.people[0].contact.info.sources).toEqual(['ChatGPT (not checked)']);
    // The question is a written prompt with the job’s text in it as JSON data (the user’s notes only when they wrote some).
    const question = questionData(questions[0]![0]!.text);
    expect(question).toMatchObject({ task: 'find_people', client: { name: 'Justin', city: 'Atlanta', company: 'Apps Built With AI', website: 'appsbuiltwithai.com' } });

    const other = await upworkUser();
    const otherId = await save(other, { upworkId: seen.upworkId, url: seen.url });
    expect((await view(otherId, other)).people).toHaveLength(2);
    const stranger = await upworkUser();
    expect(JSON.stringify((await stranger.agent.get('/api/upwork/jobs').expect(200)).body)).not.toContain('jane-doe-4b2a1c');
  });

  it('a Find people the user clicks takes their own notes on the job; the quick find after a save never does (2026-12-09)', async () => {
    await giveKey(user.id);
    await keyOn(user.id, 'chatgpt', ['quickFind']);
    const id = await save(user);
    await user.agent.patch(`/api/upwork/jobs/${id}`).send({ notes: 'Poster is Justin Burns, see miestro.com' }).expect(200);

    await find(id, { again: true });
    const asked = questions[0]![0]!.text;
    expect(questionData(asked)).toMatchObject({ my_notes: 'Poster is Justin Burns, see miestro.com' });
    expect(asked).toContain('Start from "my_notes"');

    await find(id, { again: true, level: 'light', auto: true });
    const quick = questions[1]![0]!.text;
    expect(quick).not.toContain('my_notes');
    expect(quick).not.toContain('Justin Burns, see');
  });

  it('shows a Chinese answer in English (romva translates it), keeps the original, and asks Google once', async () => {
    forgetEnglish();
    const asked: string[] = [];
    const words: Record<string, string> = { 王忻怡: 'Wang Xinyi', 董事: 'Director', 溧阳市蓝橡网络信息科技有限公司: 'Liyang Lanxiang Network Information Technology Co., Ltd.' };
    const real = translator.english;
    translator.english = async (text) => {
      asked.push(text);
      return words[text] ?? null;
    };
    try {
      await giveKey(user.id);
      const id = await save(user);
      replies.push(answerWith([person('王忻怡', 'https://www.linkedin.com/in/wang-xinyi-1a2b', { title: '董事', company: '溧阳市蓝橡网络信息科技有限公司' })]));
      const seen = await find(id);
      expect(seen.people[0]).toMatchObject({
        name: 'Wang Xinyi',
        title: 'Director',
        company: 'Liyang Lanxiang Network Information Technology Co., Ltd.',
        reason: 'same company and city',
        original: { name: '王忻怡', title: '董事', company: '溧阳市蓝橡网络信息科技有限公司' },
      });
      // The list shows the English too; English text is never sent to Google.
      const list = (await user.agent.get('/api/upwork/jobs').expect(200)).body.items[0];
      expect(list.reach.person).toBe('Wang Xinyi');
      expect(asked.sort()).toEqual(Object.keys(words).sort());
      // Saved: Google is not asked again, even after a restart.
      forgetEnglish();
      expect((await view(id)).people[0].name).toBe('Wang Xinyi');
      expect(asked).toHaveLength(3);
      // The original stays saved: the searches use it.
      const row = await prisma.upworkJob.findUniqueOrThrow({ where: { id: await jobOf(id) } });
      expect((row.people as Array<{ name: string }>)[0]!.name).toBe('王忻怡');
      // The Jobs list does not wait for Google: the original first, the English the next time it is read.
      forgetEnglish();
      await prisma.textTranslation.deleteMany();
      let answer = () => {};
      const slow = new Promise<void>((resolve) => (answer = resolve));
      translator.english = async (text) => (await slow, words[text] ?? null);
      const early = (await user.agent.get('/api/upwork/jobs').expect(200)).body;
      expect(early).toMatchObject({ translating: true, items: [{ reach: { person: '王忻怡' } }] });
      answer();
      await expect.poll(async () => (await user.agent.get('/api/upwork/jobs')).body.translating).toBeUndefined();
      expect((await user.agent.get('/api/upwork/jobs')).body.items[0].reach.person).toBe('Wang Xinyi');
    } finally {
      translator.english = real;
    }
    expect(englishOfAnswer([[['Wang Xinyi', '王忻怡'], [' (Director)', '（董事）']], null, 'zh-CN'])).toBe('Wang Xinyi (Director)');
    expect(englishOfAnswer(null)).toBeNull();
  });

  it('a job with only a name and a place: whoever the AI finds is "possible"', async () => {
    await giveKey(user.id);
    const id = await save(user, { description: 'Build a dashboard for our sales team.' });
    replies.push(
      answerWith([
        person('Justin Reed', 'https://www.linkedin.com/in/justin-reed-9f8e7d', { company: null, reason: 'same name and city' }),
        person('Mary Poe', 'https://www.linkedin.com/in/mary-poe-1a2b3c', { company: null }),
        // The client hires: a developer who only shares the name is left out; a founder who codes is not.
        person('Justin Coder', 'https://www.linkedin.com/in/justin-coder-5c4b3a', { company: null, title: 'Full Stack Developer' }),
        person('Justin Lead', 'https://www.linkedin.com/in/justin-lead-7d6e5f', { company: 'Lead Labs', title: 'Founder & Lead Developer' }),
      ]),
    );
    const seen = await find(id);
    expect(seen.people.length).toBeGreaterThanOrEqual(3);
    for (const p of seen.people) expect(p).toMatchObject({ match: 'possible', reason: expect.stringContaining('the job shows only a name and a place') });
    const names = seen.people.map((p: { name: string }) => p.name);
    expect(names).toEqual(expect.arrayContaining(['Justin Reed', 'Mary Poe', 'Justin Lead']));
    expect(names).not.toContain('Justin Coder');
    // The person's role at their company is kept for the card.
    expect(seen.people.find((p: { name: string }) => p.name === 'Justin Lead')).toMatchObject({ title: 'Founder & Lead Developer', company: 'Lead Labs' });
    // The question says the client is a business person, and asks for each person's role at their company.
    const prompt = questions.at(-1)![0]!.text;
    expect(prompt).toMatch(/business person .*not a developer/);
    expect(prompt).toContain('The job shows NO company and NO website');
    expect(prompt).toMatch(/role at the company exactly as their profile or a page shows it .* in "title"/);

    // With the company's website in the job, the AI's "strong" stands.
    const sure = await save(user);
    replies.push(answerWith([person('Jane Doe', 'https://www.linkedin.com/in/jane-doe-4b2a1c')]));
    expect((await find(sure)).people).toEqual([expect.objectContaining({ name: 'Jane Doe', match: 'strong' })]);
  });

  it('a click searches the job’s clues one by one, and replaces a wrong name and company a program read, never typed ones (2026-12-23, "IC")', async () => {
    await giveKey(user.id);
    const reviews = "Client's recent history\nApp design\nJan 2026 - Feb 2026\nDana from Harbor Deals was great to work with.\nTo freelancer: Maria N.\nGreat work.\nBilled: $100";
    const id = await save(user, { description: 'We are Bluefin Tools and need an app.', clientName: null, clientCity: 'Santa Rosa Beach', context: { reviews } });
    const jobId = await jobOf(id);
    // As a program read them.
    const read = { clientName: 'Working', clientNames: ['Working'], clientCompany: 'Bluefin Tools' };
    await prisma.upworkJob.update({ where: { id: jobId }, data: { ...read, rulesFacts: read } });

    const wrong = (poster: string) =>
      JSON.stringify({ poster_name: poster, name_check: 'wrong', company_check: 'wrong', company: { name: 'Harbor Deals', website: 'harbordeals.com' }, people: [] });
    // One of the freelancers is not the client.
    replies.push(wrong('Maria'));
    expect((await find(id, { again: true })).client).toMatchObject({ name: 'Working', company: 'Harbor Deals' });
    const asked = questions[0]![0]!.text;
    expect(questionData(asked)).toMatchObject({ client: { city: 'Santa Rosa Beach', not_checked: ['name', 'company'] }, job: { client_reviews: expect.stringContaining('Dana from Harbor Deals') } });
    expect(asked).toContain('one clue at a time');
    expect(asked).not.toContain('The client’s company is known');

    replies.push(wrong('Dana'));
    expect((await find(id, { again: true })).client).toMatchObject({ name: 'Dana', company: 'Harbor Deals' });

    // Typed on the Client card: the user's word.
    await user.agent.put(`/api/upwork/jobs/${id}/client`).send({ name: 'Lee', company: 'Typed Homes', website: null, city: 'Santa Rosa Beach', country: 'United States' }).expect(200);
    replies.push(wrong('Dana'));
    expect((await find(id, { again: true })).client).toMatchObject({ name: 'Lee', company: 'Typed Homes' });
    expect(realCompany('IC')).toBeNull();
  });

  it('"Base info only" tells the AI the job, reviews, place and industry alone; another company it finds stays off the client (2026-12-28)', async () => {
    const reviews = "Client's recent history\nApp design\nJan 2026 - Feb 2026\nDana was great to work with.\nBilled: $100";
    const id = await save(user, { clientName: 'Chris', clientCompany: 'Scour Design', clientCity: 'Milpitas', clientIndustry: 'Tech & IT', context: { reviews } });
    await user.agent.patch(`/api/upwork/jobs/${id}`).send({ notes: 'Maybe Zenofix' }).expect(200);
    const answer = JSON.stringify({ company: { name: 'Harbor Deals', website: 'harbordeals.com', email: { value: 'info@harbordeals.com', source: 'https://harbordeals.com' } }, people: [person('Dana Reed', 'https://www.linkedin.com/in/dana-reed-1a2b')] });
    const check = (asked: string, seen: { client: unknown; people: Array<{ name: string }>; contact: unknown }) => {
      const data = questionData(asked) as { client: object; job: object };
      expect(Object.keys(data)).toEqual(['task', 'client', 'job']);
      expect(data.client).toEqual({ city: 'Milpitas', country: 'United States', industry: 'Tech & IT' });
      expect(data.job).toMatchObject({ client_reviews: expect.stringContaining('Dana was great') });
      expect(asked).not.toMatch(/Chris|Scour|Zenofix|not_checked|name_check/);
      expect(seen.client).toMatchObject({ name: 'Chris', company: 'Scour Design' });
      expect(seen.people.map((one) => one.name)).toContain('Dana Reed');
      expect(JSON.stringify(seen.contact ?? null)).not.toContain('harbordeals');
    };

    // In betaU's window.
    const admin = await upworkUser('ADMIN');
    const bearer = { Authorization: `Bearer ${(await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body.token as string}` };
    const started = await user.agent.post(`/api/upwork/jobs/${id}/linkedin/find`).send({ ai: 'gemini', base: true }).expect(202);
    const url = `/api/upwork/ai-tasks/${started.body.task.id}`;
    const question = (await request().get(url).set(bearer).expect(200)).body.question as string;
    await request().post(`${url}/answer`).set(bearer).send({ answer }).expect(200);
    check(question, await view(id));

    // On an API key.
    await giveKey(user.id);
    replies.push(answer);
    const seen = await find(id, { again: true, base: true });
    check(questions[0]![0]!.text, seen);
  });

  it('asks once more for an answer that is not JSON, then says the search failed', async () => {
    await giveKey(user.id);
    const id = await save(user);
    replies.push('Sorry, here is what I found: Jane.', answerWith([person('Jane Doe', 'https://www.linkedin.com/in/jane-doe-4b2a1c')]));
    expect((await find(id)).linkedin.status).toBe('found');
    expect(questions[1]!.map((turn) => turn.role)).toEqual(['user', 'assistant', 'user']);

    replies.push('no json', 'still no json');
    const failed = await find(id, { again: true });
    expect(failed.linkedin).toMatchObject({ status: 'failed', message: 'ChatGPT’s answer was not the JSON asked for. Try again.' });
    expect(failed.people).toHaveLength(1);
  });

  it('offers a new tab when the key fails, and notes it on My profile', async () => {
    await giveKey(user.id);
    providers.chatgpt = { ask: async () => { throw new AiKeyError('The OpenAI API account has no credit left.'); }, check: async () => ({}) };
    const seen = await find(await save(user));
    expect(seen.linkedin).toMatchObject({ status: 'failed', message: 'The OpenAI API account has no credit left.', retryInTab: true });
    const me = await user.agent.get('/api/upwork/me').expect(200);
    expect(me.body.keys.find((k: { service: string }) => k.service === 'openai').problem).toBe('The OpenAI API account has no credit left.');
  });

  it('goes on with the next key when one has no credit or too many requests, and that key is the default after', async () => {
    const first = await giveKey(user.id);
    const second = await prisma.userServiceKey.create({
      data: { userId: user.id, service: 'openai', keyEncrypted: encryptSecret('sk-test-5678'), last4: '5678', position: 1 },
    });
    const tried: string[] = [];
    providers.chatgpt = {
      ask: async (key) => {
        tried.push(key.slice(-4));
        if (key.endsWith('1234')) throw new AiKeyError('The OpenAI API account has no credit left.', 'credits');
        return answerWith([person('Jane Doe', 'https://www.linkedin.com/in/jane-doe-4b2a1c')]);
      },
      check: async () => ({}),
    };
    const id = await save(user);
    const seen = await find(id);
    expect(seen.linkedin).toMatchObject({ status: 'found' });
    expect(tried).toEqual(['1234', '5678']);
    // The failed key went to the end: the next search starts with the one that worked.
    const keys = await prisma.userServiceKey.findMany({ where: { userId: user.id, service: 'openai' }, orderBy: { position: 'asc' } });
    expect(keys.map((k) => k.id)).toEqual([second.id, first.id]);
    expect(keys[1]!.problem).toBe('The OpenAI API account has no credit left.');
    const me = await user.agent.get('/api/upwork/me').expect(200);
    const openai = me.body.keys.find((k: { service: string }) => k.service === 'openai');
    expect(openai).toMatchObject({ id: second.id, last4: '5678' });
    expect(openai.backups).toEqual([expect.objectContaining({ id: first.id, last4: '1234', problem: 'The OpenAI API account has no credit left.' })]);

    // Every key failing: the last one's reason, and each noted.
    providers.chatgpt = { ask: async () => { throw new AiKeyError('Too many requests to OpenAI now.', 'limited'); }, check: async () => ({}) };
    const failed = await find(id, { again: true });
    expect(failed.linkedin).toMatchObject({ status: 'failed', message: 'Too many requests to OpenAI now.' });
  });

  it('uses the people found for another job of the same client, with no AI asked', async () => {
    await giveKey(user.id);
    replies.push(answerWith([person('Jane Doe', 'https://www.linkedin.com/in/jane-doe-4b2a1c')]));
    await find(await save(user));
    const second = await find(await save(user));
    // Copied from the client's record when it was saved (`clients.ts`).
    expect(second.linkedin).toMatchObject({ status: 'found', message: 'Saved for this client: found for another job of theirs.' });
    expect(second.people).toHaveLength(1);
    expect(questions).toHaveLength(1);
  });

  it('with no key on the method: asks in the window; and needs something to look for', async () => {
    const id = await save(user);
    const started = await user.agent.post(`/api/upwork/jobs/${id}/linkedin/find`).send({}).expect(202);
    expect(started.body.linkedin).toMatchObject({ service: 'chatgpt', via: 'tab' });
    expect(questions).toHaveLength(0);
    const empty = await save(user, { description: '', clientName: null, clientCity: null, clientCountry: null });
    const seen = await find(empty);
    expect(seen.linkedin).toMatchObject({ status: 'need_info' });
    expect(questions).toHaveLength(0);
  });
});

describe('an AI in a new tab (betaU)', () => {
  const tokenFor = async (admin: TestUser, user: TestUser) =>
    (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body.token as string;

  it('gives betaU the question by its id, and takes the answer in', async () => {
    const admin = await upworkUser('ADMIN');
    const user = await upworkUser();
    const other = await upworkUser();
    const bearer = { Authorization: `Bearer ${await tokenFor(admin, user)}` };
    const otherBearer = { Authorization: `Bearer ${await tokenFor(admin, other)}` };
    const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job()] }).expect(200)).body.jobs[0].id as string;

    // No key for Gemini: a new tab.
    const started = await user.agent.post(`/api/upwork/jobs/${id}/linkedin/find`).send({ ai: 'gemini' }).expect(202);
    expect(started.body.linkedin).toMatchObject({ status: 'finding', service: 'gemini', via: 'tab' });
    const task = started.body.task as { id: string; site: string };
    expect(task.site).toBe('gemini');

    await request().get(`/api/upwork/ai-tasks/${task.id}`).set(otherBearer).expect(404);
    const read = await request().get(`/api/upwork/ai-tasks/${task.id}`).set(bearer).expect(200);
    expect(read.body).toMatchObject({ id: task.id, site: 'gemini', kind: 'linkedin', attempt: 1 });
    expect(questionData(read.body.question)).toMatchObject({ task: 'find_people' });
    expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.linkedin.message).toBe('Asking Gemini in a new window…');

    const again = await request().post(`/api/upwork/ai-tasks/${task.id}/answer`).set(bearer).send({ answer: 'not json' }).expect(200);
    expect(again.body).toMatchObject({ again: true });
    const done = await request()
      .post(`/api/upwork/ai-tasks/${task.id}/answer`)
      .set(bearer)
      .send({ answer: answerWith([person('Jane Doe', 'https://www.linkedin.com/in/jane-doe-4b2a1c')]) })
      .expect(200);
    expect(done.body).toEqual({ done: true, status: 'found' });
    const seen = (await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body;
    expect(seen.linkedin).toMatchObject({ status: 'found', service: 'gemini', via: 'tab' });
    expect(seen.people[0]).toMatchObject({ name: 'Jane Doe', foundBy: 'Gemini' });
    await request().post(`/api/upwork/ai-tasks/${task.id}/answer`).set(bearer).send({ answer: '{}' }).expect(409);
  });

  it('stops a running search: the window’s answer is refused after, and what was found before stays', async () => {
    const admin = await upworkUser('ADMIN');
    const user = await upworkUser();
    const bearer = { Authorization: `Bearer ${await tokenFor(admin, user)}` };
    const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job()] }).expect(200)).body.jobs[0].id as string;

    // Find people in a window, stopped: nothing found before, so "failed: Stopped.", and no task for betaU.
    const people = await user.agent.post(`/api/upwork/jobs/${id}/linkedin/find`).send({ ai: 'gemini' }).expect(202);
    const stopped = await user.agent.post(`/api/upwork/jobs/${id}/search/stop`).send({ kind: 'linkedin' }).expect(200);
    expect(stopped.body.linkedin).toMatchObject({ status: 'failed', message: 'Stopped.' });
    expect((await request().get('/api/upwork/ai-tasks/next').set(bearer).expect(200)).body.task).toBeNull();
    await request().post(`/api/upwork/ai-tasks/${people.body.task.id}/answer`).set(bearer).send({ answer: answerWith([person('Jane Doe', 'https://www.linkedin.com/in/jane-doe')]) }).expect(409);
    expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.people).toEqual([]);

    // A person's contact info, with an email found before: stopped, the email stays and it says "found".
    const jobId = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
    await prisma.upworkJob.update({
      where: { id: jobId },
      data: {
        people: [
          {
            id: 'sam', name: 'Sam Leon', title: 'Founder', company: null, linkedin: null, match: 'possible', foundBy: 'Gemini', right: false,
            contact: { status: 'found', message: null, at: new Date().toISOString(), by: 'gemini:tab', info: { name: 'Sam Leon', email: 'hello@millennialcpa.tax', sources: ['Gemini'] } },
          },
        ],
      },
    });
    const finding = await user.agent.post(`/api/upwork/jobs/${id}/contact/find`).send({ service: 'chatgpt', personId: 'sam' }).expect(202);
    expect(finding.body.people[0].contact).toMatchObject({ status: 'finding', service: 'chatgpt', via: 'tab' });
    const after = await user.agent.post(`/api/upwork/jobs/${id}/search/stop`).send({ kind: 'contact', personId: 'sam' }).expect(200);
    expect(after.body.people[0].contact).toMatchObject({ status: 'found', message: 'Stopped.', info: { email: 'hello@millennialcpa.tax' } });
    await request().post(`/api/upwork/ai-tasks/${finding.body.task.id}/answer`).set(bearer).send({ answer: '{}' }).expect(409);
    // Nothing running: nothing to stop.
    await user.agent.post(`/api/upwork/jobs/${id}/search/stop`).send({ kind: 'contact', personId: 'sam' }).expect(200);
    await user.agent.post(`/api/upwork/jobs/${id}/search/stop`).send({ kind: 'contact', personId: 'nobody' }).expect(404);
  });

  it('says why the tab could not ask, and gives the search up when betaU never takes it', async () => {
    const user = await upworkUser();
    const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job()] }).expect(200)).body.jobs[0].id as string;
    const started = await user.agent.post(`/api/upwork/jobs/${id}/contact/find`).send({ service: 'claude' }).expect(202);
    expect(started.body.contact).toMatchObject({ status: 'finding', via: 'tab' });
    // The page without betaU gives it up.
    await user.agent.post(`/api/upwork/ai-tasks/${started.body.task.id}/failed`).send({ reason: 'Claude is not signed in. Sign in at https://claude.ai/login' }).expect(204);
    const seen = (await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body;
    expect(seen.contact).toMatchObject({ status: 'failed', message: 'Claude is not signed in. Sign in at (link)' });

    // betaU never took this one: after 2 minutes it shows as given up.
    const next = await user.agent.post(`/api/upwork/jobs/${id}/linkedin/find`).send({ ai: 'deepseek' }).expect(202);
    expect(next.body.task).toBeTruthy();
    await prisma.upworkJob.update({ where: { id: await (async () => (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId)() }, data: { linkedinAt: new Date(Date.now() - 3 * 60_000) } });
    const later = (await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body;
    expect(later.linkedin).toMatchObject({ status: 'failed', message: 'betaU did not take the search. Is betaU signed in, with its Chrome open?' });
  });

  it('lets betaU’s token reach only its routes', async () => {
    const admin = await upworkUser('ADMIN');
    const user = await upworkUser();
    const bearer = { Authorization: `Bearer ${await tokenFor(admin, user)}` };
    const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job()] }).expect(200)).body.jobs[0].id as string;
    await request().get(`/api/upwork/jobs/${id}`).set(bearer).expect(403);
    await request().post(`/api/upwork/jobs/${id}/linkedin/find`).set(bearer).send({ ai: 'gemini' }).expect(403);
    await request().post('/api/upwork/watch').set(bearer).send({ watching: true }).expect(204);
    await user.agent.post('/api/upwork/watch').send({ watching: true }).expect(400);
  });
});

describe('betaU’s watch', () => {
  const real = { stopped: watchHooks.stopped, signedOut: tokenHooks.signedOut };
  afterEach(() => {
    watchHooks.stopped = real.stopped;
    tokenHooks.signedOut = real.signedOut;
  });

  it('says when it stops by itself, goes quiet, or is signed out', async () => {
    const stopped = vi.fn(async () => undefined);
    const signedOut = vi.fn(async () => undefined);
    watchHooks.stopped = stopped;
    tokenHooks.signedOut = signedOut;
    const admin = await upworkUser('ADMIN');
    const user = await upworkUser();
    const made = (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body;
    const bearer = { Authorization: `Bearer ${made.token}` };

    await request().post('/api/upwork/watch').set(bearer).send({ watching: true }).expect(204);
    await request().post('/api/upwork/watch').set(bearer).send({ watching: false, byUser: true }).expect(204);
    expect(stopped).not.toHaveBeenCalled();
    await request().post('/api/upwork/watch').set(bearer).send({ watching: true }).expect(204);
    await request().post('/api/upwork/watch').set(bearer).send({ watching: false, reason: 'the watched tab was closed' }).expect(204);
    expect(stopped).toHaveBeenCalledWith({ userId: user.id, reason: 'the watched tab was closed' });

    await request().post('/api/upwork/watch').set(bearer).send({ watching: true }).expect(204);
    await prisma.upworkToken.update({ where: { id: made.item.id }, data: { watchSeenAt: new Date(Date.now() - 20 * 60_000) } });
    expect(await checkSilentWatches()).toBe(1);
    expect(await checkSilentWatches()).toBe(0);
    expect(stopped).toHaveBeenCalledTimes(2);

    await admin.agent.delete(`/api/upwork/tokens/${made.item.id}`).expect(204);
    await request().post('/api/upwork/watch').set(bearer).send({ watching: true }).expect(401);
    await request().post('/api/upwork/watch').set(bearer).send({ watching: true }).expect(401);
    await vi.waitFor(() => expect(signedOut).toHaveBeenCalledTimes(1));
    expect(signedOut).toHaveBeenCalledWith({ userId: user.id, reason: 'its token was revoked' });
  });
});
