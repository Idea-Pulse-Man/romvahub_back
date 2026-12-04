import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { BadGatewayError } from '../src/http/errors.js';
import { providers, type SearchLevel, type Turn } from '../src/ai/web-search/index.js';
import { web } from '../src/upwork/contact-sources.js';
import { findWithoutAi, quickFind } from '../src/upwork/linkedin.service.js';
import { missedFacts } from '../src/upwork/study.js';
import { createUser, request, type TestUser } from './helpers.js';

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
  const giveGeminiKey = () =>
    prisma.userServiceKey.create({ data: { userId: user.id, service: 'gemini', keyEncrypted: encryptSecret('gm-key-1234'), last4: '1234' } });

  it('without AI: the poster from the job page and the people on the client’s website', async () => {
    const jobId = await save(user);
    await findWithoutAi(jobId);
    const seen = await viewOf(jobId);
    expect(seen.people).toEqual([
      expect.objectContaining({ name: 'Justin', role: 'poster', foundBy: 'Job page' }),
      expect.objectContaining({ name: 'Maria Lopez', role: 'cofounder', foundBy: 'Website', linkedin: 'https://www.linkedin.com/in/marialopez' }),
    ]);
    expect(seen.contact.info).toMatchObject({ companyEmail: 'hello@appsbuiltwithai.com' });
    // The list's icons: the person with the most found (Maria's LinkedIn), with the company's email.
    expect(seen.reach).toMatchObject({ person: 'Maria Lopez', linkedin: 'https://www.linkedin.com/in/marialopez', email: 'hello@appsbuiltwithai.com', phone: null });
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

  it('asks Gemini at the light level with the user’s key (the default), and keeps what it found', async () => {
    await giveGeminiKey();
    const jobId = await save(user);
    await (await quickFind(user.id, jobId)).done;
    expect(levels).toEqual(['light']);
    expect(JSON.parse(questions[0]![0]!.text)).toMatchObject({ task: 'find_people' });
    const seen = await viewOf(jobId);
    expect(seen.linkedin).toMatchObject({ status: 'found', service: 'gemini', via: 'api' });
    const justin = seen.people.find((p: { name: string }) => p.name === 'Justin Reed');
    expect(justin).toMatchObject({ role: 'ceo', foundBy: 'Gemini', linkedin: 'https://www.linkedin.com/in/justin-reed-1a2b' });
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
    const read = await request().get(`/api/upwork/ai-tasks/${next.id}`).set(bearer).expect(200);
    expect(read.body).toMatchObject({ level: 'light', auto: true });

    // 3 hours later (the task's time is its search's start).
    const old = new Date(Date.now() - 3 * 60 * 60_000);
    await prisma.upworkAiTask.update({ where: { id: next.id }, data: { createdAt: old } });
    await prisma.upworkJob.update({ where: { id: jobId }, data: { linkedinAt: old } });
    expect((await request().get('/api/upwork/ai-tasks/next').set(bearer).expect(200)).body).toEqual({ task: null });
    expect((await viewOf(jobId)).linkedin.status).toBe('failed');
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

  it('is saved when the AI found what the rules missed, and only admins download it (new cases once)', async () => {
    const user = await upworkUser();
    const admin = await upworkUser('ADMIN');
    await prisma.upworkStudyCase.deleteMany();
    vi.spyOn(web, 'page').mockRejectedValue(new BadGatewayError('no page'));
    providers.gemini = { ask: async () => answer(), check: async () => ({}) };
    try {
      await prisma.userServiceKey.create({ data: { userId: user.id, service: 'gemini', keyEncrypted: encryptSecret('gm-key-1234'), last4: '1234' } });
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
    expect(first.body.cases[0]).toMatchObject({ betaUVersion: '1.4.0', foundBy: 'Gemini', missed: expect.arrayContaining(['company', 'name']) });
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
