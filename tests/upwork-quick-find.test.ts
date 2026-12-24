import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { BadGatewayError } from '../src/http/errors.js';
import { providers, type SearchLevel, type Turn } from '../src/ai/web-search/index.js';
import { web } from '../src/upwork/contact-sources.js';
import { findWithoutAi, quickFind } from '../src/upwork/linkedin.service.js';
import { missedFacts } from '../src/upwork/study.js';
import { RULES_VERSION } from '../src/upwork/client-rules.js';
import { jobHooks, type SavedExtra } from '../src/upwork/upwork.service.js';
import { EMPTY_CONTACT, linkedinUrl, samePhone, withAll } from '../src/upwork/contact-text.js';
import { linkedinQuestion, parseContactAnswer, parseLinkedinAnswer, questionData } from '../src/upwork/questions.js';
import { addPeople, peopleOf, samePerson } from '../src/upwork/people.js';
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
  const id = `~05${String(n).padStart(16, '0')}`;
  return {
    upworkId: id,
    url: `https://www.upwork.com/jobs/${id}`,
    title: 'React developer for Apps Built With AI',
    description: 'Apps Built With AI builds apps. Our site: https://appsbuiltwithai.com/ — Justin, CEO',
    clientName: 'Justin',
    clientCity: 'Atlanta',
    clientCountry: 'United States',
    ...overrides,
  };
}

const TEAM_PAGE = `<html><head><meta property="og:site_name" content="Apps Built With AI"></head>
  <body><p>Write to hello@appsbuiltwithai.com</p>
  <div class="team"><div><h3>Maria Lopez</h3><p>Co-Founder &amp; CTO</p><a href="https://www.linkedin.com/in/marialopez/">in</a></div></div></body></html>`;

const answer = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    client_name: 'Justin',
    company: { name: 'Apps Built With AI', website: 'appsbuiltwithai.com' },
    people: [
      {
        name: 'Justin Reed',
        title: 'CEO',
        role: 'ceo',
        company: 'Apps Built With AI',
        location: 'Atlanta',
        linkedin: 'https://www.linkedin.com/in/justin-reed-1a2b',
        email: 'justin@appsbuiltwithai.com',
        phone: null,
        match: 'strong',
        reason: 'CEO of the company named in the job',
        source: 'https://appsbuiltwithai.com/about',
      },
    ],
    ...extra,
  });

describe('the quick find', () => {
  let user: TestUser;
  let levels: SearchLevel[];
  let questions: Turn[][];
  let pages: Map<string, string>;

  beforeEach(async () => {
    levels = [];
    questions = [];
    pages = new Map([['https://appsbuiltwithai.com/', TEAM_PAGE]]);
    vi.spyOn(web, 'page').mockImplementation(async (url) => {
      const html = pages.get(url);
      if (!html) throw new BadGatewayError('no page');
      return { finalUrl: url, html };
    });
    vi.spyOn(web, 'rendered').mockResolvedValue(null);
    providers.gemini = {
      ask: async (_key, turns, level = 'deep') => {
        levels.push(level);
        questions.push(turns);
        return answer();
      },
      check: async () => ({}),
    };
    user = await upworkUser();
  });
  afterEach(() => {
    delete providers.gemini;
    vi.restoreAllMocks();
  });

  const save = async (who: TestUser, data: Record<string, unknown> = {}) => {
    const id = (await who.agent.post('/api/upwork/jobs').send({ jobs: [job(data)] }).expect(200)).body.jobs[0].id as string;
    return (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
  };
  const viewOf = async (jobId: string, who: TestUser = user) => {
    const link = await prisma.upworkJobUser.findFirstOrThrow({ where: { jobId, userId: who.id } });
    return (await who.agent.get(`/api/upwork/jobs/${link.id}`).expect(200)).body;
  };
  const giveGeminiKey = async () => {
    await prisma.userServiceKey.create({ data: { userId: user.id, service: 'gemini', keyEncrypted: encryptSecret('gm-key-1234'), last4: '1234' } });
    await keyOn(user.id, 'gemini', ['quickFind', 'findPeople']);
  };

  it('without AI: the poster from the job page and the people on the client’s website', async () => {
    const jobId = await save(user);
    await findWithoutAi(jobId);
    const seen = await viewOf(jobId);
    expect(seen.people).toEqual([
      expect.objectContaining({ name: 'Justin', role: 'poster', foundBy: 'Job page' }),
      expect.objectContaining({ name: 'Maria Lopez', role: 'cofounder', foundBy: 'Website', linkedin: 'https://www.linkedin.com/in/marialopez' }),
    ]);
    expect(seen.contact.info).toMatchObject({ companyEmail: 'hello@appsbuiltwithai.com' });
    // The list's icons: one person, the first (the poster), with only their own details: never the company's email.
    expect(seen.reach).toMatchObject({ person: 'Justin', personId: seen.people[0].id, linkedin: null, email: null, phone: null, emails: [] });
    // Maria picked: her LinkedIn.
    const link = await prisma.upworkJobUser.findFirstOrThrow({ where: { jobId, userId: user.id } });
    const picked = (await user.agent.patch(`/api/upwork/jobs/${link.id}/people/${seen.people[1].id}`).send({ right: true }).expect(200)).body;
    expect(picked.reach).toMatchObject({ person: 'Maria Lopez', personId: seen.people[1].id, linkedin: 'https://www.linkedin.com/in/marialopez', email: null });
  });

  it('the client’s people (newest first, up to 3): the newest is shown, another can be picked', async () => {
    const jobId = await save(user, { clientName: 'Jorge', clientNames: ['Jorge', 'Carlos', 'Sofia'] });
    await findWithoutAi(jobId);
    let seen = await viewOf(jobId);
    expect(seen.client).toMatchObject({ name: 'Jorge', names: ['Jorge', 'Carlos', 'Sofia'] });
    const posters = seen.people.filter((p: { role: string }) => p.role === 'poster');
    expect(posters.map((p: { name: string }) => p.name)).toEqual(['Jorge', 'Carlos', 'Sofia']);

    const link = await prisma.upworkJobUser.findFirstOrThrow({ where: { jobId, userId: user.id } });
    // Carlos was removed by hand: picking him brings him back.
    await user.agent.delete(`/api/upwork/jobs/${link.id}/people/${posters[1].id}`).expect(200);
    seen = (await user.agent.put(`/api/upwork/jobs/${link.id}/client-person`).send({ name: 'carlos' }).expect(200)).body;
    expect(seen.client).toMatchObject({ name: 'Carlos', names: ['Jorge', 'Carlos', 'Sofia'] });
    expect(seen.people.find((p: { right: boolean }) => p.right)).toMatchObject({ name: 'Carlos', role: 'poster' });
    expect(seen.reach.person).toBe('Carlos');
    await user.agent.put(`/api/upwork/jobs/${link.id}/client-person`).send({ name: 'Maria' }).expect(404);

    // A save from an older betaU ("Jorge and Carlos" in the name): two people too.
    const old = await save(user, { upworkId: '~01oldbetau123', url: 'https://www.upwork.com/jobs/~01oldbetau123', clientName: 'Jorge and Carlos' });
    expect((await viewOf(old)).client).toMatchObject({ names: ['Jorge', 'Carlos'] });
  });

  it('the Client card corrected by hand (12-21): "iPhone" is no company; typed facts stay and are searched with', async () => {
    const description = 'I need one app for iPhone and Android, reusing the screens we have. Sign up by phone with OTP and Google sign in, please.';
    const jobId = await save(user, { title: 'Mobile app developer', description, clientName: 'Oakbridge', clientCity: 'Dubai', clientCountry: 'United Arab Emirates' });
    let seen = await viewOf(jobId);
    expect(seen.client.company).toBeNull();
    const link = await prisma.upworkJobUser.findFirstOrThrow({ where: { jobId, userId: user.id } });
    seen = (
      await user.agent
        .put(`/api/upwork/jobs/${link.id}/client`)
        .send({ name: 'Shahid', company: 'Oakbridge Developments', website: 'oakbridgedubai.com', city: 'Dubai', country: 'United Arab Emirates' })
        .expect(200)
    ).body;
    expect(seen.client).toMatchObject({ name: 'Shahid', names: ['Shahid'], company: 'Oakbridge Developments', website: 'oakbridgedubai.com' });
    const row = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.clientKey).toBe('d:oakbridgedubai.com');
    expect((await prisma.upworkClient.findUniqueOrThrow({ where: { id: row.clientId! } })).company).toBe('Oakbridge Developments');
    // betaU saves it again: what was typed stays.
    await save(user, { upworkId: row.upworkId, url: row.url, title: 'Mobile app developer', description, clientName: 'Oakbridge', clientCompany: 'iPhone' });
    expect((await viewOf(jobId)).client).toMatchObject({ name: 'Shahid', company: 'Oakbridge Developments', website: 'oakbridgedubai.com' });
  });

  it('asks Gemini at the light level with the user’s key (the default), and keeps what it found', async () => {
    await giveGeminiKey();
    const jobId = await save(user);
    await (await quickFind(user.id, jobId)).done;
    expect(levels).toEqual(['light']);
    expect(questionData(questions[0]![0]!.text)).toMatchObject({ task: 'find_people' });
    const seen = await viewOf(jobId);
    expect(seen.linkedin).toMatchObject({ status: 'found', service: 'gemini', via: 'api' });
    const justin = seen.people.find((p: { name: string }) => p.name === 'Justin Reed');
    // The job page's poster "Justin" and Gemini's CEO "Justin Reed" are one card.
    expect(justin).toMatchObject({ role: 'poster', title: 'CEO', linkedin: 'https://www.linkedin.com/in/justin-reed-1a2b' });
    expect(seen.people.filter((p: { name: string }) => p.name.startsWith('Justin'))).toHaveLength(1);
    expect(justin.contact.info).toMatchObject({ email: 'justin@appsbuiltwithai.com' });

    // Saved again (another user): already searched, nobody asks again.
    const other = await upworkUser();
    await save(other, { upworkId: seen.upworkId, url: seen.url });
    await (await quickFind(other.id, jobId)).done;
    expect(levels).toHaveLength(1);
  });

  it('is off when the user turned it off', async () => {
    await giveGeminiKey();
    await user.agent.put('/api/upwork/me').send({ quickFind: 'off' }).expect(200);
    const jobId = await save(user);
    const started = await quickFind(user.id, jobId);
    await started.done;
    expect(started.task).toBeNull();
    expect(levels).toEqual([]);
    expect((await viewOf(jobId)).linkedin.status).toBe('none');
  });

  it('with no key: waits for betaU (light, on its own), which takes it from /ai-tasks/next; old ones are given up', async () => {
    const admin = await upworkUser('ADMIN');
    const token = (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body.token as string;
    const bearer = { Authorization: `Bearer ${token}` };
    expect((await request().get('/api/upwork/ai-tasks/next').set(bearer).expect(200)).body).toEqual({ task: null });

    const jobId = await save(user);
    const started = await quickFind(user.id, jobId);
    expect(started.task).toMatchObject({ site: 'gemini' });
    expect((await viewOf(jobId)).linkedin).toMatchObject({ status: 'finding', via: 'tab', queued: true });
    const next = (await request().get('/api/upwork/ai-tasks/next').set(bearer).expect(200)).body.task;
    expect(next).toEqual({ id: started.task!.id, site: 'gemini', auto: true });
    // betaU has a Gemini window open: Gemini's searches wait; another AI's would come.
    expect((await request().get('/api/upwork/ai-tasks/next?busy=gemini,nope').set(bearer).expect(200)).body).toEqual({ task: null });
    expect((await request().get('/api/upwork/ai-tasks/next?busy=chatgpt').set(bearer).expect(200)).body.task).toEqual(next);
    // A peek says which AI, and leaves the search waiting.
    const peek = await request().get(`/api/upwork/ai-tasks/${next.id}?peek=1`).set(bearer).expect(200);
    expect(peek.body).toEqual({ id: next.id, site: 'gemini', auto: true, status: 'waiting' });
    expect((await request().get('/api/upwork/ai-tasks/next').set(bearer).expect(200)).body.task).toEqual(next);
    const read = await request().get(`/api/upwork/ai-tasks/${next.id}`).set(bearer).expect(200);
    expect(read.body).toMatchObject({ level: 'light', auto: true });

    // 3 hours later (the task's time is its search's start).
    const old = new Date(Date.now() - 3 * 60 * 60_000);
    await prisma.upworkAiTask.update({ where: { id: next.id }, data: { createdAt: old } });
    await prisma.upworkJob.update({ where: { id: jobId }, data: { linkedinAt: old } });
    expect((await request().get('/api/upwork/ai-tasks/next').set(bearer).expect(200)).body).toEqual({ task: null });
    expect((await viewOf(jobId)).linkedin.status).toBe('failed');
  });

  it('found nobody: the status says so and nothing runs by itself; Find people clicked searches again, deep', async () => {
    await giveGeminiKey();
    providers.gemini!.ask = async (_key, turns, level = 'deep') => {
      levels.push(level);
      questions.push(turns);
      return level === 'light' ? JSON.stringify({ client_name: null, people: [] }) : answer();
    };
    const jobId = await save(user, { clientName: null, description: 'A React app for a startup.' });
    pages.clear();
    await (await quickFind(user.id, jobId)).done;
    expect(levels).toEqual(['light']);
    expect((await viewOf(jobId)).linkedin).toMatchObject({ status: 'not_found', message: 'No strong match was found.', service: 'gemini' });

    const link = await prisma.upworkJobUser.findFirstOrThrow({ where: { jobId, userId: user.id } });
    await user.agent.post(`/api/upwork/jobs/${link.id}/linkedin/find`).send({ ai: 'gemini', again: true }).expect(202);
    for (let i = 0; i < 50 && (await viewOf(jobId)).linkedin.status === 'finding'; i += 1) await new Promise((r) => setTimeout(r, 20));
    expect(levels).toEqual(['light', 'deep']);
    expect((await viewOf(jobId)).people.map((p: { name: string }) => p.name)).toContain('Justin Reed');
  });

  describe('betaU 1.5.0: reads the page, asks the AI, then saves once', () => {
    let bearer: { Authorization: string };
    let captured: Array<{ jobIds: string[]; extras: Record<string, SavedExtra> }>;
    let before: typeof jobHooks.saved;

    beforeEach(async () => {
      const admin = await upworkUser('ADMIN');
      const token = (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body.token as string;
      bearer = { Authorization: `Bearer ${token}` };
      captured = [];
      before = jobHooks.saved;
      jobHooks.saved = (_userId, jobIds, extras) => void captured.push({ jobIds, extras });
    });
    afterEach(() => {
      jobHooks.saved = before;
    });

    const context = {
      about: 'Payment method verified\n5.0 4.99 of 5 reviews\nUnited States\nJacksonville 10:00 PM\n19 jobs posted\n90% hire rate, 2 open jobs\n$23K total spent\n21 hires, 8 active\n$17.56 /hr avg hourly rate paid\n1,294 hours\nMid-sized company (10-99 people)\nMember since Mar 9, 2020',
      reviews: 'Client’s recent history (12)\nLanding page\nMar 2025 - Apr 2025\n"Working with Anna was great."\nTo freelancer: Bob Smith\nGreat work, Bob.',
      freelancerReviews: 'Freelancers’ reviews of the client (1)\n\nLanding page · Mar 2025 - Apr 2025\nFrom Bob Smith · Rating 5 of 5\nWorking with Anna was great.',
    };
    const rich = (extra: Record<string, unknown> = {}) =>
      job({ clientName: null, clientCity: null, clientSpent: 23000, clientHires: 21, clientHireRate: 90, clientAvgHourly: 17.56, clientHours: 1294, clientPaymentVerified: true, context, ...extra });

    it('the question has the title, description, client box, numbers and reviews', async () => {
      const { body } = await request().post('/api/upwork/quick-find/question').set(bearer).send({ job: rich() }).expect(200);
      expect(body).toMatchObject({ why: null, ask: { site: 'gemini', level: 'light' } });
      // A written prompt: the job's data in its first JSON block, the answer's shape after it.
      const question = questionData(body.ask.question) as { job: Record<string, string>; client: Record<string, unknown> };
      expect(question.job).toMatchObject({ title: 'React developer for Apps Built With AI', client_reviews: context.reviews.split('\nTo freelancer:')[0] });
      expect(question.job.description).toContain('Apps Built With AI builds apps');
      expect(question.client).toMatchObject({
        about_the_client: context.about,
        upwork_stats: { payment_verified: true, total_spent_usd: 23000, hires: 21, hire_rate_percent: 90, avg_hourly_rate_paid_usd: 17.56, hours_paid: 1294 },
      });
      for (const key of ['poster_name', 'client_city', 'client_country']) expect(body.ask.question).toContain(`"${key}": ""`);
      expect(body.ask.retry).toContain(body.ask.question);
    });

    it('asks nothing when romva will: the user’s key, quick find off', async () => {
      await giveGeminiKey();
      expect((await request().post('/api/upwork/quick-find/question').set(bearer).send({ job: rich() }).expect(200)).body).toEqual({ ask: null, why: 'key' });
      await user.agent.put('/api/upwork/me').send({ quickFind: 'off' }).expect(200);
      expect((await request().post('/api/upwork/quick-find/question').set(bearer).send({ job: rich() }).expect(200)).body).toEqual({ ask: null, why: 'off' });
    });

    it('betaU 1.6.7, with the user’s key: romva asks before the save, betaU asks for the answer, then one save via the API', async () => {
      // No key: betaU's window asks, romva runs nothing.
      expect((await request().post('/api/upwork/quick-find/run').set(bearer).send({ job: rich() }).expect(200)).body).toEqual({ run: null, why: 'window' });
      await giveGeminiKey();
      const started = (await request().post('/api/upwork/quick-find/run').set(bearer).send({ job: rich() }).expect(200)).body;
      expect(started).toMatchObject({ why: null, run: { site: 'gemini' } });
      let run = (await request().get(`/api/upwork/quick-find/run/${started.run.id}`).set(bearer).expect(200)).body;
      for (let i = 0; i < 50 && run.status === 'running'; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        run = (await request().get(`/api/upwork/quick-find/run/${started.run.id}`).set(bearer).expect(200)).body;
      }
      expect(run).toMatchObject({ status: 'done', site: 'gemini' });
      expect(JSON.parse(run.answer).people.length).toBeGreaterThan(0);
      expect(levels).toEqual(['light']);
      // Asked again (a reply betaU missed): the same answer, no second search.
      expect((await request().get(`/api/upwork/quick-find/run/${started.run.id}`).set(bearer).expect(200)).body).toEqual(run);
      // An unknown id (or one gone after 15 minutes) is a 404.
      await request().get('/api/upwork/quick-find/run/00000000-0000-0000-0000-000000000000').set(bearer).expect(404);

      const sent = rich({ quickFind: { site: 'gemini', answer: run.answer, via: 'api' } });
      const id = (await request().post('/api/upwork/jobs').set(bearer).send({ jobs: [sent] }).expect(200)).body.jobs[0].id as string;
      const jobId = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
      await (await quickFind(user.id, jobId, captured[0]!.extras[jobId]!)).done;
      expect(levels).toEqual(['light']);
      expect((await viewOf(jobId)).linkedin).toMatchObject({ status: 'found', service: 'gemini', via: 'api' });
    });

    it('betaU 2.1.0: the quick find’s backup — off until set; another AI’s window, or a key romva asks with', async () => {
      const question = async () => (await request().post('/api/upwork/quick-find/question').set(bearer).send({ job: rich() }).expect(200)).body;
      const methods = (body: Record<string, unknown>) => user.agent.put('/api/upwork/me/methods').send(body);
      expect((await user.agent.get('/api/upwork/me/methods').expect(200)).body.methods.quickFindBackup).toMatchObject({ site: 'off', via: 'window', name: 'Quick find · backup' });
      expect((await question()).backup).toBeUndefined();
      // Another AI's window: the same question, asked there.
      await methods({ quickFindBackup: { site: 'chatgpt' } }).expect(200);
      const withWindow = await question();
      expect(withWindow).toMatchObject({ why: null, ask: { site: 'gemini' }, backup: { site: 'chatgpt', via: 'window', level: 'light' } });
      expect(withWindow.backup.choice).toBeTypeOf('object');
      // A key on the backup: romva asks with it (betaU's `backup`), never without it.
      expect((await request().post('/api/upwork/quick-find/run').set(bearer).send({ job: rich(), backup: true }).expect(200)).body).toEqual({ run: null, why: 'window' });
      // The quick find's own AI in its own window is one lane: no backup.
      await methods({ quickFindBackup: { site: 'gemini' } }).expect(200);
      expect((await question()).backup).toBeUndefined();
      await prisma.userServiceKey.create({ data: { userId: user.id, service: 'gemini', keyEncrypted: encryptSecret('gm-key-1234'), last4: '1234' } });
      await keyOn(user.id, 'gemini', ['quickFindBackup']);
      expect((await question()).backup).toEqual({ site: 'gemini', via: 'key' });
      // The quick find itself still asks in betaU's window (the key is on the backup only).
      expect((await request().post('/api/upwork/quick-find/run').set(bearer).send({ job: rich() }).expect(200)).body).toEqual({ run: null, why: 'window' });
      const started = (await request().post('/api/upwork/quick-find/run').set(bearer).send({ job: rich(), backup: true }).expect(200)).body;
      expect(started).toMatchObject({ why: null, run: { site: 'gemini' } });
      let run = (await request().get(`/api/upwork/quick-find/run/${started.run.id}`).set(bearer).expect(200)).body;
      for (let i = 0; i < 50 && run.status === 'running'; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        run = (await request().get(`/api/upwork/quick-find/run/${started.run.id}`).set(bearer).expect(200)).body;
      }
      expect(run).toMatchObject({ status: 'done', site: 'gemini' });
      expect(levels).toEqual(['light']);
      // Counted on the backup's own line (My profile → Keys).
      expect(await prisma.upworkKeyUse.findMany({ where: { userId: user.id }, select: { method: true, runs: true } })).toEqual([{ method: 'quickFindBackup', runs: 1 }]);
      // Off again: no backup.
      await methods({ quickFindBackup: { site: 'off' } }).expect(200);
      expect((await question()).backup).toBeUndefined();
      // Only the quick find and its backup may be off.
      await methods({ findPeople: { site: 'off' } }).expect(400);
    });

    it('betaU 1.6.7: the key’s search failed: the job saved with the reason, no second search', async () => {
      await giveGeminiKey();
      providers.gemini!.ask = async () => {
        throw new Error('boom');
      };
      const started = (await request().post('/api/upwork/quick-find/run').set(bearer).send({ job: rich() }).expect(200)).body;
      let run = (await request().get(`/api/upwork/quick-find/run/${started.run.id}`).set(bearer).expect(200)).body;
      for (let i = 0; i < 50 && run.status === 'running'; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        run = (await request().get(`/api/upwork/quick-find/run/${started.run.id}`).set(bearer).expect(200)).body;
      }
      expect(run).toEqual({ status: 'done', site: 'gemini', failed: 'The search failed.' });
      const sent = rich({ quickFind: { site: 'gemini', failed: run.failed, via: 'api' } });
      const id = (await request().post('/api/upwork/jobs').set(bearer).send({ jobs: [sent] }).expect(200)).body.jobs[0].id as string;
      const jobId = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
      await (await quickFind(user.id, jobId, captured[0]!.extras[jobId]!)).done;
      expect((await viewOf(jobId)).linkedin).toMatchObject({ status: 'failed', service: 'gemini', via: 'api' });
    });

    it('one save with the answer: people found, the poster’s name and city filled, nothing queued', async () => {
      const sent = rich({ quickFind: { site: 'gemini', answer: answer({ poster_name: 'Anna Reed', client_city: 'Jacksonville', client_country: 'United States' }) } });
      const id = (await request().post('/api/upwork/jobs').set(bearer).send({ jobs: [sent] }).expect(200)).body.jobs[0].id as string;
      const jobId = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
      expect(captured[0]!.extras[jobId]).toMatchObject({ context, quickFind: { site: 'gemini' } });
      await (await quickFind(user.id, jobId, captured[0]!.extras[jobId]!)).done;

      expect(levels).toEqual([]);
      expect(await prisma.upworkAiTask.count({ where: { jobId } })).toBe(0);
      const seen = await viewOf(jobId);
      expect(seen.linkedin).toMatchObject({ status: 'found', service: 'gemini', via: 'tab' });
      expect(seen.people.map((p: { name: string }) => p.name)).toContain('Justin Reed');
      const row = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
      // romva's rules read Anna in the reviews (PLAN.md §3 B); the AI fills only what is still empty: the city.
      expect(row).toMatchObject({ clientName: 'Anna', clientNames: ['Anna'], clientCity: 'Jacksonville', clientCountry: 'United States' });
    });

    it('keeps the client’s reviews; Copy reviews gives only the freelancers’ reviews of the client; a save without them keeps them', async () => {
      const id = (await request().post('/api/upwork/jobs').set(bearer).send({ jobs: [rich()] }).expect(200)).body.jobs[0].id as string;
      const jobId = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
      expect(await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({ clientAbout: context.about, clientReviewText: context.reviews, freelancerReviewText: context.freelancerReviews });
      const again = await request().post('/api/upwork/jobs').set(bearer).send({ jobs: [{ ...rich(), upworkId: (await viewOf(jobId)).upworkId, context: undefined }] }).expect(200);
      expect(again.body.jobs[0].created).toBe(false);
      const seen = await viewOf(jobId);
      expect(seen.reviewText).toBe(context.freelancerReviews);
      expect(seen.reviewText).not.toContain('Great work, Bob');
      const list = (await user.agent.get('/api/upwork/jobs').expect(200)).body.items[0];
      expect(list).not.toHaveProperty('reviewText');
    });

    it('a job saved before betaU 2.3.1: Copy reviews takes the freelancers’ reviews from the kept history; an old betaU’s client reviews are not kept', async () => {
      const old = rich({ context: { about: context.about, reviews: context.reviews, clientReviews: 'Client’s reviews of freelancers (1)\n\nLanding page\nTo Bob Smith\nGreat work, Bob.' } });
      const id = (await request().post('/api/upwork/jobs').set(bearer).send({ jobs: [old] }).expect(200)).body.jobs[0].id as string;
      const jobId = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
      expect((await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } })).freelancerReviewText).toBeNull();
      const seen = await viewOf(jobId);
      expect(seen.reviewText).toBe('Freelancers’ reviews of the client (1)\n\nLanding page · Mar 2025 - Apr 2025\nFrom Bob Smith\n"Working with Anna was great."');
    });

    it('betaU’s quick find found nobody: no second search by itself; Find people clicked asks with the kept reviews', async () => {
      await user.agent.put('/api/upwork/me').send({ preferredAi: 'chatgpt' }).expect(200);
      // Reviews that name nobody: romva's rules read no one either (PLAN.md §3 B).
      const quiet = {
        ...context,
        reviews: context.reviews.replace('Working with Anna was great.', 'Great work.'),
        freelancerReviews: context.freelancerReviews.replace('Working with Anna was great.', 'Great work.'),
      };
      const sent = rich({ context: quiet, quickFind: { site: 'gemini', answer: JSON.stringify({ client_name: null, people: [] }) } });
      const id = (await request().post('/api/upwork/jobs').set(bearer).send({ jobs: [sent] }).expect(200)).body.jobs[0].id as string;
      const jobId = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
      pages.clear();
      await (await quickFind(user.id, jobId, captured[0]!.extras[jobId]!)).done;
      expect(await prisma.upworkAiTask.count({ where: { jobId } })).toBe(0);
      expect((await viewOf(jobId)).linkedin).toMatchObject({ status: 'not_found', service: 'gemini' });

      // Clicked: ChatGPT in betaU's window, deep, with the reviews kept from the save.
      await user.agent.post(`/api/upwork/jobs/${id}/linkedin/find`).send({ again: true }).expect(202);
      const task = await prisma.upworkAiTask.findFirstOrThrow({ where: { jobId } });
      expect(task).toMatchObject({ site: 'chatgpt', level: 'deep', auto: false, kind: 'linkedin' });
      expect((questionData(task.question)?.['job'] as { client_reviews?: string }).client_reviews).toBe(quiet.reviews.split('\nTo freelancer:')[0]);
    });

    it('what the rules found stays; a failed ask is the job’s failure, not a second search', async () => {
      const sent = rich({ clientName: 'Justin', clientCity: 'Atlanta', quickFind: { site: 'gemini', answer: answer({ poster_name: 'Someone Else', client_city: 'Miami' }) } });
      const id = (await request().post('/api/upwork/jobs').set(bearer).send({ jobs: [sent] }).expect(200)).body.jobs[0].id as string;
      const jobId = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
      await (await quickFind(user.id, jobId, captured[0]!.extras[jobId]!)).done;
      expect(await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({ clientName: 'Justin', clientCity: 'Atlanta' });

      // Another client (the first one's people would come from its record: `upwork-clients.test.ts`).
      const failed = rich({ description: 'A bakery needs a React app.', quickFind: { site: 'gemini', failed: 'Gemini did not answer in 5 minutes.' } });
      const id2 = (await request().post('/api/upwork/jobs').set(bearer).send({ jobs: [failed] }).expect(200)).body.jobs[0].id as string;
      const jobId2 = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id: id2 } })).jobId;
      await (await quickFind(user.id, jobId2, captured[1]!.extras[jobId2]!)).done;
      expect((await viewOf(jobId2)).linkedin).toMatchObject({ status: 'failed', message: 'Gemini did not answer in 5 minutes.' });
      expect(await prisma.upworkAiTask.count({ where: { jobId: jobId2 } })).toBe(0);
      expect(levels).toEqual([]);
    });
  });
});

describe('the study log', () => {
  it('notes the facts in the job’s text the rules missed, nothing else', () => {
    const people = [{ name: 'Justin Reed', title: 'CEO', role: 'ceo' as const, company: null, location: null, linkedin: null, email: null, phone: null, match: 'strong' as const, reason: 'x', source: 'x' }];
    const client = { name: 'Justin', company: 'Apps Built With AI', website: 'appsbuiltwithai.com', companyLinkedin: null, companyEmail: null, companyPhone: null };
    const text = { title: 'React developer for Apps Built With AI', description: 'Our site: https://appsbuiltwithai.com/ — Justin' };
    expect(missedFacts({ ...text, clientName: null, clientCompany: null }, { people, client }).missed).toEqual(['company', 'name']);
    // The rules had them (the website is read from "Our site:"): nothing to learn.
    expect(missedFacts({ ...text, clientName: 'Justin R.', clientCompany: 'Apps Built With AI' }, { people, client }).missed).toEqual([]);
    // Not in the job's text (the AI found it on the web): nothing to learn.
    expect(missedFacts({ title: 'React developer', description: 'Build an app.', clientName: null, clientCompany: null }, { people, client }).missed).toEqual([]);
    // Two people on one account: the AI naming either one is what the rules found.
    expect(missedFacts({ ...text, clientName: 'Maria and Justin', clientCompany: 'Apps Built With AI' }, { people, client }).missed).toEqual([]);
  });

  it('checks the reviews too, and keeps only a little part around what was missed', () => {
    const client = { name: 'Sarah', company: null, website: null, companyLinkedin: null, companyEmail: null, companyPhone: null };
    const job = {
      title: 'Logo design',
      description: 'We need a logo. '.repeat(40),
      clientName: null,
      clientCompany: null,
      clientReviewText: `${'Mobile app build. '.repeat(20)}Great client, thank you Sarah for the clear brief!${' Billed: $1,200.'.repeat(20)}`,
    };
    const { missed, parts } = missedFacts(job, { people: [], client });
    expect(missed).toEqual(['name']);
    expect(parts).toEqual([{ fact: 'name', where: 'reviews', text: expect.stringContaining('thank you Sarah for the clear brief!') }]);
    expect(parts[0]!.text.length).toBeLessThan(300);
  });

  it('does not count the company given as the name as a missed name', () => {
    const job = { title: 'Base44 developer', description: 'Company: Instructo Ltd\nProject: a driving lesson marketplace.', clientName: null, clientCompany: 'Instructo Ltd' };
    const client = { name: 'Instructo Ltd', company: 'INSTRUCTO LTD (Company No. 17142218)', website: null, companyLinkedin: null, companyEmail: null, companyPhone: null };
    expect(missedFacts(job, { people: [], client }).missed).toEqual([]);
    const wattstar = { title: 'Python engineer', description: 'WattStar Electric is a 7-person residential electrical contractor.', clientName: null, clientCompany: null };
    expect(missedFacts(wattstar, { people: [], client: { ...client, name: 'WattStar Electric', company: 'WattStar Electric, LLC' } }).missed).toEqual([]);
  });

  it('is saved when the AI found what the rules missed, and only admins download it (new cases once)', async () => {
    const user = await upworkUser();
    const admin = await upworkUser('ADMIN');
    await prisma.upworkStudyCase.deleteMany();
    vi.spyOn(web, 'page').mockRejectedValue(new BadGatewayError('no page'));
    providers.gemini = { ask: async () => answer(), check: async () => ({}) };
    try {
      await prisma.userServiceKey.create({ data: { userId: user.id, service: 'gemini', keyEncrypted: encryptSecret('gm-key-1234'), last4: '1234' } });
      await keyOn(user.id, 'gemini', ['quickFind']);
      const id = (await user.agent.post('/api/upwork/jobs').set('x-betau-version', '1.4.0').send({ jobs: [job({ clientName: null })] }).expect(200)).body.jobs[0].id;
      const jobId = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
      await (await quickFind(user.id, jobId)).done;
    } finally {
      delete providers.gemini;
      vi.restoreAllMocks();
    }

    await user.agent.get('/api/upwork/study').expect(403);
    await user.agent.get('/api/upwork/study/download').expect(403);
    expect((await admin.agent.get('/api/upwork/study').expect(200)).body).toEqual({ total: 1, new: 1 });
    const first = await admin.agent.get('/api/upwork/study/download').expect(200);
    expect(first.headers['content-disposition']).toMatch(/attachment; filename="betaU-study-\d{4}-\d\d-\d\d\.json"/);
    expect(first.body).toMatchObject({ kind: 'betaU study log', count: 1 });
    // romva's rules read the company ("Apps Built With AI builds apps", PLAN.md §3 B): only the name is missed.
    expect(first.body.cases[0]).toMatchObject({ betaUVersion: '1.4.0', rulesVersion: RULES_VERSION, foundBy: 'Gemini', missed: ['name'] });
    expect(first.body.cases[0].parts.map((part: { fact: string }) => part.fact)).toEqual(['name']);
    expect(first.body.cases[0]).not.toHaveProperty('description');
    expect((await admin.agent.get('/api/upwork/study/download').expect(200)).body.count).toBe(0);
    expect((await admin.agent.get('/api/upwork/study/download?all=1').expect(200)).body.count).toBe(1);
  });
});

describe('Find contact info for every person', () => {
  it('starts one search per person; an AI without a key waits in betaU’s queue, one after another', async () => {
    const user = await upworkUser();
    vi.spyOn(web, 'page').mockRejectedValue(new BadGatewayError('no page'));
    try {
      const saved = await user.agent.put('/api/upwork/me').send({ contactScope: 'one' }).expect(200);
      expect(saved.body).toMatchObject({ contactScope: 'one', quickFind: 'gemini' });
      await user.agent.put('/api/upwork/me').send({ contactScope: 'everyone' }).expect(400);

      const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job()] }).expect(200)).body.jobs[0].id as string;
      const jobId = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
      // No people yet: the company's (one search).
      const first = await user.agent.post(`/api/upwork/jobs/${id}/contact/find-all`).send({ service: 'gemini' }).expect(202);
      expect(first.body.task).toMatchObject({ site: 'gemini' });
      expect(await prisma.upworkAiTask.count({ where: { jobId } })).toBe(1);
      await prisma.upworkAiTask.deleteMany({ where: { jobId } });
      await prisma.upworkJob.update({ where: { id: jobId }, data: { contactStatus: null } });

      await findWithoutAi(jobId); // the poster
      await prisma.upworkJob.update({
        where: { id: jobId },
        data: {
          people: [
            ...((await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } })).people as object[]),
            { id: 'p2', name: 'Maria Lopez', title: 'CTO', role: 'cofounder', company: null, location: null, linkedin: null, match: 'strong', reason: 'x', source: null, foundBy: 'Website', right: false, addedAt: new Date().toISOString(), contact: null },
          ],
        },
      });
      const all = await user.agent.post(`/api/upwork/jobs/${id}/contact/find-all`).send({ service: 'gemini' }).expect(202);
      const tasks = await prisma.upworkAiTask.findMany({ where: { jobId }, orderBy: { createdAt: 'asc' } });
      expect(tasks).toHaveLength(2);
      expect(tasks.every((task) => task.auto && task.kind === 'contact')).toBe(true);
      expect(all.body.task.id).toBe(tasks[0]!.id);
      expect(all.body.people.map((p: { contact: { status: string } }) => p.contact.status)).toEqual(['finding', 'finding']);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('every email and phone (5 each at most)', () => {
  it('keeps the main ones first, each once', () => {
    const contact = withAll({ ...EMPTY_CONTACT, email: 'anna@acme.com', companyEmail: 'hello@acme.com', phone: '+1 (833) 932-7383', sources: [] }, {
      emails: ['ANNA@acme.com', 'sales@acme.com', 'jobs@acme.com', 'press@acme.com', 'billing@acme.com', 'more@acme.com'],
      phones: ['+18339327383', '+1 904 555 0101'],
    });
    expect(contact.emails).toEqual(['anna@acme.com', 'hello@acme.com', 'sales@acme.com', 'jobs@acme.com', 'press@acme.com']);
    expect(contact.phones).toEqual(['+1 (833) 932-7383', '+1 904 555 0101']);
  });

  it('keeps a phone once with or without its country code or trunk 0', () => {
    const contact = withAll({ ...EMPTY_CONTACT, sources: [] }, {
      phones: ['+1 470-712-4625', '470-712-4625', '(470) 712 4625', '+44 20 7946 0018', '020 7946 0018', '712-4625'],
    });
    expect(contact.phones).toEqual(['+1 470-712-4625', '+44 20 7946 0018', '712-4625']);
    expect(samePhone('+1 470-712-4625', '470-712-4625')).toBe(true);
    expect(samePhone('470-712-4625', '470-712-4626')).toBe(false);
    expect(samePhone('712-4625', '+1 470-712-4625')).toBe(false);
    expect(samePhone(null, '')).toBe(false);
  });

  it('reads the AI’s other emails and phones (the company’s only with a source page)', () => {
    const found = parseLinkedinAnswer(
      JSON.stringify({
        client_name: 'Anna',
        company: {
          name: 'Acme',
          email: { value: 'hello@acme.com', source: 'https://acme.com/contact' },
          more_emails: [{ value: 'sales@acme.com', source: 'https://acme.com/contact' }, { value: 'nosource@acme.com', source: '' }],
          more_phones: [{ value: '+1 904 555 0101', source: 'https://acme.com/contact' }],
        },
        people: [
          {
            name: 'Anna Reed',
            role: 'poster',
            email: 'anna@acme.com',
            more_emails: ['anna.reed@gmail.com', 'not an email'],
            more_phones: ['+1 904 555 0199'],
            match: 'strong',
            reason: 'Same company',
            source: 'https://acme.com/team',
          },
        ],
      }),
    )!;
    expect(found.people[0]).toMatchObject({ email: 'anna@acme.com', moreEmails: ['anna.reed@gmail.com'], morePhones: ['+1 904 555 0199'] });
    expect(found.client).toMatchObject({ companyEmails: ['sales@acme.com'], companyPhones: ['+1 904 555 0101'] });
  });

  it('a website with many emails: all kept on the job (5), shown on hover', async () => {
    const user = await upworkUser();
    const page = `<html><head><meta property="og:site_name" content="Many Mail Co"></head><body>
      <p>hello@manymail.com sales@manymail.com jobs@manymail.com press@manymail.com billing@manymail.com support@manymail.com</p></body></html>`;
    vi.spyOn(web, 'page').mockImplementation(async (url) => {
      if (url !== 'https://manymail.com/') throw new BadGatewayError('no page');
      return { finalUrl: url, html: page };
    });
    vi.spyOn(web, 'rendered').mockResolvedValue(null);
    try {
      const sent = job({ description: 'Many Mail Co. Our site: https://manymail.com/', clientName: 'Justin' });
      const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [sent] }).expect(200)).body.jobs[0].id as string;
      const jobId = (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
      await findWithoutAi(jobId);
      const seen = (await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body;
      expect(seen.contact.info.emails).toHaveLength(5);
      expect(seen.contact.info.emails).toEqual(expect.arrayContaining(['hello@manymail.com', 'sales@manymail.com']));
      // The company's emails are not the poster's: the list's icons stay grey for them.
      expect(seen.reach).toMatchObject({ person: 'Justin', email: null, emails: [] });
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('each person once', () => {
  const profile = (name: string, role: 'poster' | 'ceo' | 'founder', extra: Record<string, unknown> = {}) => ({
    name,
    title: null,
    role,
    company: null,
    location: null,
    linkedin: null,
    email: null,
    phone: null,
    match: 'strong' as const,
    reason: 'x',
    source: 'https://example.com',
    ...extra,
  });

  it('a first name and a full name starting with it are one person', () => {
    expect(samePerson('Jorge', 'Jorge Conde-Berrocal')).toBe(true);
    expect(samePerson('Justin T.', 'Justin Reed')).toBe(false);
    expect(samePerson('Justin R.', 'Justin Reed')).toBe(true);
    expect(samePerson('jorge', 'JORGE')).toBe(true);
    expect(samePerson('Jorge', 'Carlos Conde')).toBe(false);
    expect(samePerson('Jorge Smith', 'Jorge Conde')).toBe(false);
    // 2026-12-15: the poster "Roger" and "Rogers" on one job: one card, named "Roger".
    expect(samePerson('Roger', 'Rogers')).toBe(true);
    expect(addPeople([], [profile('Rogers', 'poster'), profile('Roger', 'poster')], 'Job page').map((p) => p.name)).toEqual(['Roger']);
  });

  it('the job page’s poster and the AI’s CEO are one card: full name, poster, CEO title, the AI’s contact', () => {
    let people = addPeople([], [profile('Jorge', 'poster'), profile('Carlos', 'poster')], 'Job page');
    people = addPeople(
      people,
      [
        profile('Jorge Conde-Berrocal', 'ceo', { title: 'CEO', linkedin: 'https://www.linkedin.com/in/jorge-conde', email: 'jorge@v3cyber.com' }),
        profile('Carlos Conde', 'founder'),
      ],
      'Gemini',
    );
    expect(people).toHaveLength(2);
    expect(people[0]).toMatchObject({ name: 'Jorge Conde-Berrocal', role: 'poster', title: 'CEO', linkedin: 'https://www.linkedin.com/in/jorge-conde' });
    expect(people[0]!.contact.info).toMatchObject({ email: 'jorge@v3cyber.com' });
    expect(people[1]).toMatchObject({ name: 'Carlos Conde', role: 'poster', title: 'Founder' });
  });

  it('cards saved twice before are read as one', () => {
    const twice = [...addPeople([], [profile('Jorge', 'poster')], 'Job page'), ...addPeople([], [profile('Jorge Conde-Berrocal', 'ceo', { title: 'CEO' })], 'Gemini')];
    const read = peopleOf(JSON.parse(JSON.stringify(twice)));
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ id: twice[0]!.id, name: 'Jorge Conde-Berrocal', role: 'poster', title: 'CEO' });
  });

  it('the poster "Cameron" (LinkedIn from a contact search) and the AI’s "Darnell Cameron" with that LinkedIn are one card', () => {
    const linkedin = 'https://www.linkedin.com/in/darnellcameron';
    const poster = addPeople([], [profile('Cameron', 'poster')], 'Job page')[0]!;
    poster.contact = { status: 'found', message: 'Prospeo has no email for Darnell Cameron.', at: null, by: null, info: { ...EMPTY_CONTACT, linkedin, sources: ['ChatGPT', 'Prospeo'] } };
    const guess = addPeople([], [profile('Darnell Cameron', 'ceo', { title: 'Sales manager', linkedin, match: 'possible', reason: 'self-described on LinkedIn' })], 'ChatGPT')[0]!;
    const read = peopleOf(JSON.parse(JSON.stringify([poster, guess])));
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ id: poster.id, name: 'Darnell Cameron', role: 'poster', title: 'Sales manager', linkedin, match: 'possible' });
    expect(read[0]!.contact.info).toMatchObject({ linkedin });
    // Another person's name on the same LinkedIn: still two cards.
    const other = { ...poster, id: 'other', name: 'Jane Cameron', role: null };
    expect(peopleOf(JSON.parse(JSON.stringify([poster, other, guess])))).toHaveLength(2);
  });

  it('the poster "Berlin" and ChatGPT’s "Daniel Berlin" on linkedin.com/in/dirtygutdan, with daniel@dirtygut.com: one card', () => {
    const linkedin = 'https://www.linkedin.com/in/dirtygutdan';
    const info = { ...EMPTY_CONTACT, linkedin, email: 'daniel@dirtygut.com', warning: 'The same LinkedIn (linkedin.com/in/dirtygutdan) is on Daniel Berlin’s card too: it can be only one person’s.', sources: ['ChatGPT'] };
    const poster = addPeople([], [profile('Berlin', 'poster', { linkedin })], 'Job page')[0]!;
    poster.contact = { status: 'found', message: null, at: null, by: null, info };
    const guess = addPeople([], [profile('Daniel Berlin', 'founder', { title: 'Founder, DIRTY GUT', linkedin, email: 'daniel@dirtygut.com', match: 'possible' })], 'ChatGPT')[0]!;
    const read = peopleOf(JSON.parse(JSON.stringify([poster, guess])));
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ id: poster.id, name: 'Daniel Berlin', role: 'poster' });
    expect(read[0]!.contact.info?.warning ?? null).toBeNull();
  });

  it('the poster "Luka" (its LinkedIn taken off as Luke Palder’s) and "Luke Palder" on that LinkedIn: one card; "Angela" stays', () => {
    const linkedin = 'https://www.linkedin.com/in/lukepalder';
    const takenOff = (name: string) => {
      const card = addPeople([], [profile(name, 'poster')], 'Job page')[0]!;
      const warning = `The LinkedIn found for ${name} (linkedin.com/in/lukepalder) is Luke Palder’s, not ${name}’s: taken off this card.`;
      card.contact = { status: 'found', message: null, at: null, by: null, info: { ...EMPTY_CONTACT, email: 'luke@memoirghostwriting.com', warning, sources: ['ChatGPT'] } };
      return { ...card, right: true };
    };
    const luke = addPeople([], [profile('Luke Palder', 'founder', { title: 'Founder and CEO', linkedin, match: 'possible' })], 'ChatGPT')[0]!;
    const luka = takenOff('Luka');
    const read = peopleOf(JSON.parse(JSON.stringify([luka, luke])));
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ id: luka.id, name: 'Luke Palder', role: 'poster', linkedin, right: true });
    expect(read[0]!.contact.info?.warning ?? null).toBeNull();
    expect(peopleOf(JSON.parse(JSON.stringify([takenOff('Angela'), luke])))).toHaveLength(2);
  });
});

describe('LinkedIn from the AI’s answer', () => {
  it('reads a link in Markdown or a Google redirect, never another site', () => {
    expect(linkedinUrl('[Jorge](https://www.linkedin.com/in/jorge-conde-123)', 'in')).toBe('https://www.linkedin.com/in/jorge-conde-123');
    expect(linkedinUrl('https://www.google.com/url?q=https%3A%2F%2Fwww.linkedin.com%2Fin%2Fjorge-conde-123&sa=U', 'in')).toBe('https://www.linkedin.com/in/jorge-conde-123');
    expect(linkedinUrl('uk.linkedin.com/company/v3-cybersecurity', 'company')).toBe('https://www.linkedin.com/company/v3-cybersecurity');
    expect(linkedinUrl('https://notlinkedin.com/in/someone', 'in')).toBeNull();
  });

  it('keeps the company page and a profile without another source page', () => {
    const found = parseLinkedinAnswer(
      JSON.stringify({
        company: { name: 'V3 Cybersecurity', linkedin: { value: 'https://www.linkedin.com/company/v3-cybersecurity', source: '' } },
        people: [{ name: 'Jorge Conde-Berrocal', role: 'ceo', linkedin: 'https://www.linkedin.com/in/jorge-conde-123', reason: '', source: '' }],
      }),
    )!;
    expect(found.client.companyLinkedin).toBe('https://www.linkedin.com/company/v3-cybersecurity');
    expect(found.people[0]).toMatchObject({ name: 'Jorge Conde-Berrocal', linkedin: 'https://www.linkedin.com/in/jorge-conde-123' });
    const plain = parseLinkedinAnswer(JSON.stringify({ company: { linkedin: 'linkedin.com/company/v3-cybersecurity' }, people: [] }))!;
    expect(plain.client.companyLinkedin).toBe('https://www.linkedin.com/company/v3-cybersecurity');

    const details = parseContactAnswer(
      JSON.stringify({ name: 'Jorge', linkedin: { value: 'https://www.linkedin.com/in/jorge-conde-123', source: '' }, company_linkedin: 'https://www.linkedin.com/company/v3-cybersecurity' }),
    )!;
    expect(details).toMatchObject({ linkedin: 'https://www.linkedin.com/in/jorge-conde-123', companyLinkedin: 'https://www.linkedin.com/company/v3-cybersecurity' });
    expect(linkedinQuestion({ title: 't', description: 'd', name: null, city: null, country: null, company: 'V3', website: null, industry: null, companySize: null, memberSince: null })).toContain('site:linkedin.com/in');
  });
});
