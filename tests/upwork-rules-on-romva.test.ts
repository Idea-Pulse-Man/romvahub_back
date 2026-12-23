import { describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { healCompanies, healNames, rereadJobs } from '../src/upwork/client-reread.js';
import { RULES_VERSION } from '../src/upwork/client-rules.js';
import { checkPage, pageHooks } from '../src/upwork/page-check.js';
import { createUser, type TestUser } from './helpers.js';

// PLAN.md §3 B (2026-12-18): betaU 2.6.0+ sends what the page shows; romva's rules read the client and decide the skips.

async function upworkUser(): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  return user;
}

let n = 0;
function job(overrides: Record<string, unknown> = {}) {
  n += 1;
  const id = `~02${String(9_000 + n).padStart(16, '0')}`;
  return { upworkId: id, url: `https://www.upwork.com/jobs/${id}`, title: 'Website redesign', description: 'Redesign our site.', skills: [], clientCountry: 'United States', ...overrides };
}

const HISTORY = `Client's recent history (1)
Logo design
5.0 Mar 2025 - Apr 2025
It was a pleasure working with Sofia! Sofia is a great client.
To freelancer: Leo K. 5.0 Thanks Leo.`;

describe('betaU 2.6.0: the client read on romva', () => {
  it('reads the people from the raw history and the company from the description, and stamps the rules version', async () => {
    const user = await upworkUser();
    const saved = await user.agent
      .post('/api/upwork/jobs')
      .set('x-betau-version', '2.6.0')
      .send({ jobs: [job({ description: 'I run Fieldbook, a home services platform in Dallas.', context: { history: HISTORY } })] })
      .expect(200);
    const view = (await user.agent.get(`/api/upwork/jobs/${saved.body.jobs[0].id}`).expect(200)).body;
    expect(view.client).toMatchObject({ name: 'Sofia', company: 'Fieldbook' });
    const row = await prisma.upworkJob.findFirstOrThrow({ where: { upworkId: saved.body.jobs[0].upworkId } });
    expect(row).toMatchObject({ rulesVersion: RULES_VERSION, clientHistory: HISTORY, clientNames: ['Sofia'] });
  });

  it('skips a watch’s job known only by its country, and one whose quick find found nothing; a hand save always saves', async () => {
    const user = await upworkUser();
    const bare = job({ clientCity: null, clientReviews: 0 });
    const asked = await user.agent.post('/api/upwork/quick-find/question').send({ job: bare, source: 'watch' }).expect(200);
    expect(asked.body).toMatchObject({ ask: null, why: 'skip', skip: expect.stringContaining('known only by their country') });
    // The switch off on betaU's dashboard, or a hand save: no skip.
    expect((await user.agent.post('/api/upwork/quick-find/question').send({ job: bare, source: 'watch', knownClients: false }).expect(200)).body.skip).toBeUndefined();
    expect((await user.agent.post('/api/upwork/quick-find/question').send({ job: bare, source: 'page' }).expect(200)).body.skip).toBeUndefined();

    const nothing = { site: 'gemini', answer: '{"client_name": null, "company": {"name": "Individual"}, "people": []}' };
    const watched = job({ clientUpworkId: '4242', clientCity: 'Austin', source: 'watch', quickFind: nothing });
    await user.agent.post('/api/upwork/quick-find/question').send({ job: watched, source: 'watch' }).expect(200);
    const res = await user.agent.post('/api/upwork/jobs').set('x-betau-version', '2.6.0').send({ jobs: [watched] }).expect(200);
    expect(res.body).toMatchObject({ created: 0, jobs: [], skipped: [{ upworkId: watched.upworkId, why: 'Gemini found nothing about the client' }] });
    expect(await prisma.upworkClient.findFirst({ where: { upworkId: '4242' } })).toMatchObject({ peopleStatus: 'not_found' });
    // An older betaU decides that itself: romva saves what it sends.
    expect((await user.agent.post('/api/upwork/jobs').set('x-betau-version', '2.5.0').send({ jobs: [{ ...watched, upworkId: job().upworkId }] }).expect(200)).body.created).toBe(1);
  });

  it('reads old jobs again: fills what they lack, and replaces only what older rules wrote', async () => {
    const old = await prisma.upworkJob.create({ data: { upworkId: job().upworkId, url: 'https://www.upwork.com/jobs/x1', title: 'Logo', description: 'THS Concepts Ltd is scanning plasterwork.' } });
    const byRules = await prisma.upworkJob.create({
      data: { upworkId: job().upworkId, url: 'https://www.upwork.com/jobs/x2', title: 'Logo', description: 'I run AFK Algo.', clientCompany: 'Algo', rulesVersion: 0, rulesFacts: { clientCompany: 'Algo' } },
    });
    const byAi = await prisma.upworkJob.create({
      data: { upworkId: job().upworkId, url: 'https://www.upwork.com/jobs/x3', title: 'Logo', description: 'I run AFK Algo.', clientCompany: 'AFK Trading', rulesVersion: 0, rulesFacts: { clientCompany: 'Algo' } },
    });
    while ((await rereadJobs(10)) > 0);
    const after = async (id: string) => prisma.upworkJob.findUniqueOrThrow({ where: { id } });
    expect(await after(old.id)).toMatchObject({ clientCompany: 'THS Concepts Ltd', rulesVersion: RULES_VERSION });
    expect(await after(byRules.id)).toMatchObject({ clientCompany: 'AFK Algo', rulesVersion: RULES_VERSION });
    expect(await after(byAi.id)).toMatchObject({ clientCompany: 'AFK Trading', rulesVersion: RULES_VERSION });
  });
});

describe('a wrong company saved before ("Unity", 2026-12-22)', () => {
  it('is replaced from the job’s own text, or from the client’s other job, and never keeps the right one out', async () => {
    const user = await upworkUser();
    const add = (upworkId: string, data: Record<string, unknown> = {}) =>
      prisma.upworkJob.create({ data: { upworkId, url: `https://www.upwork.com/jobs/${upworkId}`, title: 'Unity developer', description: 'Build a game in Unity.', clientCompany: 'Unity', rulesVersion: RULES_VERSION, ...data } });
    const client = await prisma.upworkClient.create({ data: { company: 'Haddad Games', keys: [] } });
    const own = await add(job().upworkId, { description: 'I run Fieldbook, a home services platform in Dallas. We need a Unity app.' });
    const shared = await add(job().upworkId, { clientId: client.id });
    const none = await add(job().upworkId);
    const emptied = await add(job().upworkId, { clientCompany: 'Individual', description: 'I run Fieldbook, a home services platform in Dallas.' });
    expect(await healCompanies()).toBe(2);
    const company = async (id: string) => (await prisma.upworkJob.findUniqueOrThrow({ where: { id } })).clientCompany;
    expect([await company(own.id), await company(shared.id), await company(none.id), await company(emptied.id)]).toEqual(['Fieldbook', 'Haddad Games', 'Unity', 'Individual']);
    // Saved again with the company known now: it takes the wrong one's place.
    await user.agent.post('/api/upwork/jobs').set('x-betau-version', '2.6.0').send({ jobs: [job({ upworkId: none.upworkId, clientCompany: 'Salim Studios' })] }).expect(200);
    expect(await company(none.id)).toBe('Salim Studios');
  });

  it('an ordinary word kept as a client’s name ("Training", 12-23) is shown nowhere, and taken off the job and the client', async () => {
    const user = await upworkUser();
    const client = await prisma.upworkClient.create({ data: { name: 'Training', names: ['Training', 'Anurag'], company: 'Cendance Systems Inc.' } });
    const card = (id: string, name: string, extra = {}) => ({ id, name, role: 'poster', match: 'strong', reason: 'Posted this job (from the job page)', foundBy: 'Job page', addedAt: new Date().toISOString(), contact: {}, ...extra });
    const one = job({ clientNames: ['Anurag', 'Training'], clientName: 'Anurag' });
    await user.agent.post('/api/upwork/jobs').send({ jobs: [one] }).expect(200);
    const saved = await prisma.upworkJob.update({
      where: { upworkId: one.upworkId },
      data: { clientName: 'Training', clientNames: ['Training', 'Anurag', 'Anu'], clientId: client.id, people: [card('a', 'Anurag Kumar'), card('t', 'Training'), card('s', 'Support', { right: true })] },
    });
    const link = await prisma.upworkJobUser.findFirstOrThrow({ where: { jobId: saved.id } });
    const shown = (await user.agent.get(`/api/upwork/jobs/${link.id}`).expect(200)).body;
    expect(shown.people.map((p: { name: string }) => p.name)).toEqual(['Anurag Kumar', 'Support']);
    expect(await healNames()).toBe(1);
    expect(await prisma.upworkJob.findUniqueOrThrow({ where: { id: saved.id } })).toMatchObject({ clientName: 'Anurag', clientNames: ['Anurag', 'Anu'] });
    expect(await prisma.upworkClient.findUniqueOrThrow({ where: { id: client.id } })).toMatchObject({ name: 'Anurag', names: ['Anurag', 'Anu'] });
    expect(await healNames()).toBe(0);
  });
});

describe('Upwork changed its page? (PLAN.md §3 D)', () => {
  it('tells the Super Admin once when a usual part is missing from the last 20 watch saves', async () => {
    const user = await upworkUser();
    const lines: string[] = [];
    const was = pageHooks.alert;
    pageHooks.alert = async (line) => {
      lines.push(line);
    };
    try {
      const add = async (i: number, country: string | null) => {
        const id = `~03${String(i).padStart(16, '0')}`;
        const row = await prisma.upworkJob.create({
          data: { upworkId: id, url: `https://www.upwork.com/jobs/${id}`, title: 'T', description: 'D', payType: 'hourly', clientCountry: country, clientAbout: 'A', clientReviewText: 'R', betaUVersion: '2.6.0' },
        });
        await prisma.upworkJobUser.create({ data: { userId: user.id, jobId: row.id, source: 'watch', createdAt: new Date(Date.now() - (100 - i) * 60_000) } });
      };
      for (let i = 0; i < 60; i += 1) await add(i, 'United States');
      for (let i = 60; i < 80; i += 1) await add(i, null);
      expect(await checkPage()).toEqual(['client country']);
      expect(await checkPage()).toEqual(['client country']);
      // Once a day per part.
      expect(lines).toEqual(['Upwork changed its page? client country is empty in the last 20 jobs (betaU 2.6.0)']);
    } finally {
      pageHooks.alert = was;
    }
  });
});
