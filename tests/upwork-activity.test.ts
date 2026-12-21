import { describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { userHooks } from '../src/admin/users.service.js';
import { createUser, type TestUser } from './helpers.js';

/** A user of the Upwork area only. */
async function upworkUser(level: 'USER' | 'ADMIN' = 'USER'): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: level } });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  return user;
}

const JOB = {
  upworkId: '~010000000000000777',
  url: 'https://www.upwork.com/jobs/~010000000000000777',
  title: 'Shopify store build',
  description: 'Build a store.',
  skills: ['Shopify'],
  clientCountry: 'United States',
};

const person = (id: string, name: string, email: string) => ({
  id,
  name,
  title: 'CEO',
  role: 'ceo',
  company: 'Acme',
  location: null,
  linkedin: `https://www.linkedin.com/in/${id}`,
  match: 'strong',
  reason: 'AI',
  weak: null,
  source: null,
  foundBy: 'ChatGPT',
  right: false,
  addedAt: new Date().toISOString(),
  contact: { status: 'found', message: null, at: new Date().toISOString(), by: 'prospeo', info: { name, email, emails: [email], phones: [], sources: ['Prospeo'] } },
});

describe('restricted users and the Activity page', () => {
  it('a restricted user sees only their own finds; the others see theirs too', async () => {
    const admin = await upworkUser('ADMIN');
    const a = await upworkUser();
    const b = await upworkUser();
    const idA = (await a.agent.post('/api/upwork/jobs').send({ jobs: [JOB] }).expect(200)).body.jobs[0].id as string;
    const idB = (await b.agent.post('/api/upwork/jobs').send({ jobs: [JOB] }).expect(200)).body.jobs[0].id as string;
    const shared = await prisma.upworkJob.findUniqueOrThrow({ where: { upworkId: JOB.upworkId } });
    // B found Bea; A found Al (the activity log says whose find each is).
    await prisma.upworkJob.update({
      where: { id: shared.id },
      data: { people: [person('bea', 'Bea Stone', 'bea@acme.com'), person('al', 'Al Moss', 'al@acme.com')], linkedinStatus: 'found' },
    });
    await prisma.upworkActivity.create({
      data: { userId: a.id, kind: 'people', service: 'chatgpt', jobId: shared.id, people: ['al'], emails: ['al@acme.com'], linkedins: ['https://www.linkedin.com/in/al'] },
    });

    const alerts: string[] = [];
    const hook = userHooks.restrictChanged;
    userHooks.restrictChanged = async (userId, restricted) => void alerts.push(`${userId}:${restricted}`);
    await admin.agent.patch(`/api/admin/users/${a.id}`).send({ restricted: true }).expect(200);
    await admin.agent.patch(`/api/admin/users/${a.id}`).send({ restricted: true }).expect(200);
    await admin.agent.patch(`/api/admin/users/${admin.id}`).send({ restricted: true }).expect(400);
    userHooks.restrictChanged = hook;
    expect(alerts).toEqual([`${a.id}:true`]); // the user hears it once, only when it changes

    const seenByA = (await a.agent.get(`/api/upwork/jobs/${idA}`).expect(200)).body;
    expect(seenByA.people.map((p: { name: string }) => p.name)).toEqual(['Al Moss']);
    expect(JSON.stringify(seenByA)).not.toContain('bea@acme.com');

    // A types an email for the job's contact: B sees it, and A still does not see B's.
    await a.agent.put(`/api/upwork/jobs/${idA}/contact`).send({ email: 'sales@acme.com' }).expect(200);
    const seenByB = (await b.agent.get(`/api/upwork/jobs/${idB}`).expect(200)).body;
    expect(seenByB.people.map((p: { name: string }) => p.name).sort()).toEqual(['Al Moss', 'Bea Stone']);
    expect(JSON.stringify(seenByB.contact)).toContain('sales@acme.com');
    expect(JSON.stringify((await a.agent.get(`/api/upwork/jobs/${idA}`).expect(200)).body.contact)).toContain('sales@acme.com');
  });

  it('counts searches, finds and credits per user for admins only', async () => {
    const admin = await upworkUser('ADMIN');
    const user = await upworkUser();
    await prisma.upworkActivity.createMany({
      data: [
        { userId: user.id, kind: 'people', service: 'gemini', services: ['gemini'], people: ['x'], linkedins: ['https://www.linkedin.com/in/x'] },
        { userId: user.id, kind: 'contact', service: 'prospeo', services: ['prospeo', 'icypeas'], emails: ['x@acme.com'], phones: ['+1 555 0100'] },
        { userId: user.id, kind: 'credits', service: 'prospeo', credits: 10 },
      ],
    });
    await user.agent.get('/api/upwork/activity').expect(403);
    const report = (await admin.agent.get('/api/upwork/activity?days=7').expect(200)).body;
    expect(report.users.find((u: { id: string }) => u.id === user.id)).toMatchObject({
      peopleSearches: 1,
      contactSearches: 1,
      linkedins: 1,
      emails: 1,
      phones: 1,
      services: { gemini: { searches: 1 }, prospeo: { searches: 1, credits: 10 }, icypeas: { searches: 1 } },
    });
  });
});
