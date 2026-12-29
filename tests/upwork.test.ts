import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { prisma } from '../src/prisma.js';
import { purgeExpired } from '../src/upwork/upwork.service.js';
import { TOKEN_LIMITS } from '../src/upwork/token-limits.js';
import { agent, createAdmin, createUser, request, type TestUser } from './helpers.js';

/** Signs the account in again, so its session carries the access it has now. */
async function relogin(user: TestUser): Promise<void> {
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
}

/** A user of the Upwork area only (no Remote). */
async function upworkUser(level: 'USER' | 'ADMIN' = 'USER'): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: level } });
  await relogin(user);
  return user;
}

function job(id: string, overrides: Record<string, unknown> = {}) {
  return {
    upworkId: `~01${id.padStart(16, '0')}`,
    url: `https://www.upwork.com/jobs/~01${id.padStart(16, '0')}`,
    title: `React developer ${id}`,
    description: 'Build a dashboard.',
    skills: ['React', 'TypeScript'],
    payType: 'hourly',
    hourlyMin: 30,
    hourlyMax: 50,
    clientCountry: 'United States',
    clientPaymentVerified: true,
    proposals: '5 to 10',
    ...overrides,
  };
}

describe('sign-up and access per area', () => {
  it('signs up with no access, tells the admins, and keeps the Remote API closed', async () => {
    const admin = await createAdmin();
    const session = agent();
    const res = await session
      .post('/api/auth/signup')
      .send({ name: 'Nia Park', email: 'Nia@Example.test', password: 'a-long-enough-password' })
      .expect(201);
    expect(res.body.user).toMatchObject({ email: 'nia@example.test', remote: 'none', upwork: 'none', role: 'user' });

    const me = await session.get('/api/auth/me').expect(200);
    expect(me.body.user ?? me.body).toMatchObject({ remote: 'none', upwork: 'none' });
    await session.get('/api/bids').expect(403);
    await session.get('/api/upwork/jobs').expect(403);

    const notes = await admin.agent.get('/api/notifications').expect(200);
    expect(notes.body.items.some((n: { title: string }) => n.title === 'New sign-up')).toBe(true);

    await request()
      .post('/api/auth/signup')
      .send({ name: 'Again', email: 'nia@example.test', password: 'a-long-enough-password' })
      .expect(409);
  });

  it('lets a Remote Admin give Remote User, but not Upwork access or Admin', async () => {
    const admin = await createAdmin();
    const signup = await request()
      .post('/api/auth/signup')
      .send({ name: 'Waiting One', email: 'wait1@example.test', password: 'a-long-enough-password' })
      .expect(201);
    const id = signup.body.user.id as string;

    const list = await admin.agent.get('/api/admin/users').expect(200);
    expect(list.body.find((u: { id: string }) => u.id === id)).toMatchObject({ remote: 'none', upwork: 'none' });

    await admin.agent.patch(`/api/admin/users/${id}`).send({ upwork: 'user' }).expect(403);
    await admin.agent.patch(`/api/admin/users/${id}`).send({ remote: 'admin' }).expect(403);
    const ok = await admin.agent.patch(`/api/admin/users/${id}`).send({ remote: 'user' }).expect(200);
    expect(ok.body).toMatchObject({ remote: 'user', upwork: 'none' });
  });

  it('lets an Upwork Admin see and manage only Upwork accounts and sign-ups', async () => {
    const upAdmin = await upworkUser('ADMIN');
    const remoteOnly = await createUser();
    const bidder = await upworkUser();

    const list = await upAdmin.agent.get('/api/admin/users').expect(200);
    const ids = list.body.map((u: { id: string }) => u.id);
    expect(ids).toContain(bidder.id);
    expect(ids).not.toContain(remoteOnly.id);

    await upAdmin.agent.get(`/api/admin/users/${remoteOnly.id}`).expect(404);
    await upAdmin.agent.patch(`/api/admin/users/${remoteOnly.id}`).send({ password: 'another-long-password' }).expect(404);
    // Remote-only parts of an account stay with Remote Admins.
    await upAdmin.agent.get(`/api/admin/users/${bidder.id}/shared-profiles`).expect(403);

    const created = await upAdmin.agent
      .post('/api/admin/users')
      .send({ email: 'new-bidder@example.test', password: 'a-long-enough-password' })
      .expect(201);
    expect(created.body).toMatchObject({ remote: 'none', upwork: 'user' });

    await upAdmin.agent.patch(`/api/admin/users/${bidder.id}`).send({ upwork: 'none' }).expect(200);
    await upAdmin.agent.patch(`/api/admin/users/${bidder.id}`).send({ upwork: 'admin' }).expect(403);
    await upAdmin.agent.patch(`/api/admin/users/${bidder.id}`).send({ remote: 'user' }).expect(403);
  });

  it('closes the Remote API to an Upwork-only account', async () => {
    const bidder = await upworkUser();
    await bidder.agent.get('/api/bids').expect(403);
    await bidder.agent.get('/api/profiles').expect(403);
    await bidder.agent.get('/api/profile').expect(200);
    await bidder.agent.get('/api/upwork/jobs').expect(200);
    await bidder.agent.get('/api/admin/users').expect(403);
  });
});

describe('Upwork jobs', () => {
  it('saves a batch, updates a job scraped again, and keeps status and notes', async () => {
    const bidder = await upworkUser();
    const first = await bidder.agent.post('/api/upwork/jobs').send({ jobs: [job('1'), job('2')] }).expect(200);
    expect(first.body).toMatchObject({ created: 2, updated: 0 });

    const id = first.body.jobs[0].id as string;
    await bidder.agent.patch(`/api/upwork/jobs/${id}`).send({ status: 'applied', notes: 'Sent' }).expect(200);

    // PLAN.md §3 A.1: the job's words and its client are filled once; numbers that change still update.
    const again = await bidder.agent
      .post('/api/upwork/jobs')
      .send({ jobs: [job('1', { title: 'React developer (updated)', clientCountry: 'Canada', proposals: '10 to 15' })] })
      .expect(200);
    expect(again.body).toMatchObject({ created: 0, updated: 1 });

    const one = await bidder.agent.get(`/api/upwork/jobs/${id}`).expect(200);
    expect(one.body).toMatchObject({ title: 'React developer 1', proposals: '10 to 15', status: 'applied', notes: 'Sent' });
    expect(one.body.client).toMatchObject({ country: 'United States' });
    expect(one.body.upworkId).toBe('~010000000000000001');

    const ids = await bidder.agent.get('/api/upwork/jobs/ids').expect(200);
    expect(ids.body.ids.sort()).toEqual(['~010000000000000001', '~010000000000000002']);
  });

  it('keeps the client details and finds a job by the client', async () => {
    const bidder = await upworkUser();
    const client = { clientName: 'Allan', clientCompany: 'Acme LLC', clientCity: 'San Francisco', clientAvgHourly: 17.25, clientHours: 7578, clientIndustry: 'Sales & Marketing', clientCompanySize: 'Small company (2-9 people)' };
    await bidder.agent.post('/api/upwork/jobs').send({ jobs: [job('1', client), job('2')] }).expect(200);
    for (const q of ['allan', 'acme', 'san fran', 'marketing']) {
      const found = await bidder.agent.get('/api/upwork/jobs').query({ q }).expect(200);
      expect(found.body.items).toHaveLength(1);
      expect(found.body.items[0].client).toMatchObject({
        name: 'Allan', company: 'Acme LLC', city: 'San Francisco', avgHourly: 17.25, hours: 7578, industry: 'Sales & Marketing', companySize: 'Small company (2-9 people)',
      });
    }
  });

  it('reads the company from the description when betaU found none', async () => {
    const bidder = await upworkUser();
    const description = 'Apps Built With AI (https://appsbuiltwithai.com/) builds web and mobile apps.';
    await bidder.agent.post('/api/upwork/jobs').send({ jobs: [job('1', { description }), job('2')] }).expect(200);
    const list = await bidder.agent.get('/api/upwork/jobs').query({ sort: 'oldest' }).expect(200);
    expect(list.body.items[0].client).toMatchObject({ company: 'Apps Built With AI', website: 'appsbuiltwithai.com' });
    expect(list.body.items[1].client).toMatchObject({ company: null, website: null });
  });

  it('shows each user only their own jobs, and the Upwork Admin all of them', async () => {
    const a = await upworkUser();
    const b = await upworkUser();
    const admin = await upworkUser('ADMIN');
    const saved = await a.agent.post('/api/upwork/jobs').send({ jobs: [job('7')] }).expect(200);
    await b.agent.post('/api/upwork/jobs').send({ jobs: [job('7'), job('8')] }).expect(200);

    const listA = await a.agent.get('/api/upwork/jobs').expect(200);
    expect(listA.body.total).toBe(1);
    const listB = await b.agent.get('/api/upwork/jobs').expect(200);
    expect(listB.body.total).toBe(2);
    await b.agent.get(`/api/upwork/jobs/${saved.body.jobs[0].id}`).expect(404);
    await b.agent.delete(`/api/upwork/jobs/${saved.body.jobs[0].id}`).expect(404);

    const all = await admin.agent.get('/api/upwork/jobs').expect(200);
    expect(all.body.total).toBe(3);
    const onlyA = await admin.agent.get(`/api/upwork/jobs?userId=${a.id}`).expect(200);
    expect(onlyA.body.total).toBe(1);

    const search = await b.agent.get('/api/upwork/jobs?q=dashboard').expect(200);
    expect(search.body.total).toBe(2);

    // The admin's User box: every Upwork user with the jobs on their list (the Trash not counted).
    await b.agent.delete(`/api/upwork/jobs/${listB.body.items[0].id}`).expect(204);
    const users = await admin.agent.get('/api/upwork/users').expect(200);
    const count = (id: string) => users.body.find((u: { id: string }) => u.id === id)?.jobs;
    expect([count(a.id), count(b.id), count(admin.id)]).toEqual([1, 1, 0]);
    await a.agent.get('/api/upwork/users').expect(403);
  });

  it('finds a job by its proposal, and by a reply: the sender, the title and the text the inbox shows', async () => {
    const bidder = await upworkUser();
    const other = await upworkUser();
    const saved = await bidder.agent.post('/api/upwork/jobs').send({ jobs: [job('21'), job('22')] }).expect(200);
    await other.agent.post('/api/upwork/jobs').send({ jobs: [job('21')] }).expect(200);
    const id = saved.body.jobs[0].id as string;
    const { jobId } = await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } });
    await prisma.upworkJob.update({ where: { id: jobId }, data: { people: [{ id: 'p1', name: 'Marta Oliveira' }] } });
    await prisma.upworkProposalStep.create({
      data: { jobUserId: id, step: 4, subject: 'Warehouse stock screens', text: 'Hi Marta,\n\nI’ve built Shopify inventory tools for a grocer.' },
    });
    await prisma.upworkMailSent.create({ data: { jobUserId: id, fromAddress: 'me@x.com', toAddress: 'marta@acme.com', subject: 'Warehouse stock screens' } });
    await prisma.upworkMailMark.create({
      data: { userId: bidder.id, email: 'marta@acme.com', kind: 'replied', mailbox: 'me@x.com', jobUserId: id, subject: 'Re: Warehouse stock screens', snippet: 'Sounds good,\ncan we talk Tuesday?', via: 'imap', key: 'k1' },
    });
    const find = async (user: TestUser, q: string) =>
      (await user.agent.get('/api/upwork/jobs').query({ q }).expect(200)).body.items.map((one: { id: string }) => one.id);
    const words = ['inventory shopify', "Hi Marta, I've built Shopify inv…", 'RE: Warehouse stock screens', 'Oliveira', 'marta@acme.com', 'Sounds good, can we talk Tuesday?'];
    for (const q of words) {
      expect(await find(bidder, q), q).toEqual([id]);
      // Another user's copy of the same job: not their proposal or emails.
      expect(await find(other, q), q).toEqual([]);
    }
    expect(await find(bidder, 'shopify payroll')).toEqual([]);
    expect(await find(bidder, 'React developer')).toHaveLength(2);
  });

  it('moves an applied job from the Jobs tab to the Applied tab, and back', async () => {
    const bidder = await upworkUser();
    const saved = await bidder.agent.post('/api/upwork/jobs').send({ jobs: [job('11'), job('12')] }).expect(200);
    const [x] = saved.body.jobs.map((j: { id: string }) => j.id);

    await bidder.agent.patch(`/api/upwork/jobs/${x}`).send({ status: 'applied' }).expect(200);
    const jobsTab = await bidder.agent.get('/api/upwork/jobs?applied=false').expect(200);
    expect(jobsTab.body).toMatchObject({ total: 1, appliedCount: 1 });
    expect(jobsTab.body.items[0].id).not.toBe(x);
    const appliedTab = await bidder.agent.get('/api/upwork/jobs?applied=true').expect(200);
    expect(appliedTab.body.total).toBe(1);
    expect(appliedTab.body.items[0].id).toBe(x);
    // A status picked in the Filter wins over the Jobs tab; no tab: every status.
    expect((await bidder.agent.get('/api/upwork/jobs?applied=false&status=applied').expect(200)).body.total).toBe(1);
    expect((await bidder.agent.get('/api/upwork/jobs').expect(200)).body.total).toBe(2);
    // An applied job in the Trash is in the Trash only.
    await bidder.agent.delete(`/api/upwork/jobs/${x}`).expect(204);
    const after = await bidder.agent.get('/api/upwork/jobs?applied=true').expect(200);
    expect(after.body).toMatchObject({ total: 0, appliedCount: 0, trashCount: 1 });
    expect((await bidder.agent.get('/api/upwork/jobs?trash=true&applied=true').expect(200)).body.total).toBe(1);
    await bidder.agent.post('/api/upwork/jobs/restore').send({ ids: [x] }).expect(200);

    await bidder.agent.patch(`/api/upwork/jobs/${x}`).send({ status: 'new' }).expect(200);
    expect((await bidder.agent.get('/api/upwork/jobs?applied=false').expect(200)).body.total).toBe(2);
  });

  it('keeps a Reply job off the Jobs tab, with its own number, and counts it on the dashboard', async () => {
    const bidder = await upworkUser();
    const saved = await bidder.agent.post('/api/upwork/jobs').send({ jobs: [job('21'), job('22'), job('23')] }).expect(200);
    const [x, y] = saved.body.jobs.map((j: { id: string }) => j.id);
    await bidder.agent.patch(`/api/upwork/jobs/${x}`).send({ status: 'applied' }).expect(200);
    const replied = await bidder.agent.patch(`/api/upwork/jobs/${y}`).send({ status: 'reply' }).expect(200);
    expect(replied.body.status).toBe('reply');

    const jobsTab = await bidder.agent.get('/api/upwork/jobs?applied=false').expect(200);
    expect(jobsTab.body).toMatchObject({ total: 1, appliedCount: 1, replyCount: 1, warmCount: 0 });
    expect((await bidder.agent.get('/api/upwork/jobs?applied=true').expect(200)).body.total).toBe(2);
    const replyOnly = await bidder.agent.get('/api/upwork/jobs?applied=true&status=reply').expect(200);
    expect(replyOnly.body.items.map((j: { id: string }) => j.id)).toEqual([y]);
    expect((await bidder.agent.get('/api/upwork/jobs?applied=true&status=applied').expect(200)).body.total).toBe(1);

    const dashboard = await bidder.agent.get('/api/upwork/dashboard').expect(200);
    expect(dashboard.body.statuses).toMatchObject({ applied: 1, reply: 1, new: 1, flagged: 0 });

    // Flagged (12-21): stays on the Jobs tab.
    const z = saved.body.jobs[2].id as string;
    expect((await bidder.agent.patch(`/api/upwork/jobs/${z}`).send({ status: 'flagged' }).expect(200)).body.status).toBe('flagged');
    expect((await bidder.agent.get('/api/upwork/jobs?applied=false&status=flagged').expect(200)).body.total).toBe(1);

    // Warm (12-23): its own tab and count (12-29).
    await bidder.agent.patch(`/api/upwork/jobs/${y}`).send({ status: 'warm' }).expect(200);
    const warm = await bidder.agent.get('/api/upwork/jobs?applied=true&status=warm').expect(200);
    expect(warm.body).toMatchObject({ total: 1, appliedCount: 1, replyCount: 0, warmCount: 1 });
    expect((await bidder.agent.get('/api/upwork/dashboard').expect(200)).body.statuses).toMatchObject({ reply: 0, warm: 1 });
  });

  it('moves deleted jobs to the Trash, puts them back, and deletes them for good', async () => {
    const bidder = await upworkUser();
    const saved = await bidder.agent.post('/api/upwork/jobs').send({ jobs: [job('3'), job('4'), job('5')] }).expect(200);
    const [x, y, z] = saved.body.jobs.map((j: { id: string }) => j.id);

    await bidder.agent.delete(`/api/upwork/jobs/${x}`).expect(204);
    const bulk = await bidder.agent.post('/api/upwork/jobs/delete').send({ ids: [y, z] }).expect(200);
    expect(bulk.body).toEqual({ trashed: 2, trashDays: 10 });

    const list = await bidder.agent.get('/api/upwork/jobs').expect(200);
    expect(list.body).toMatchObject({ total: 0, trashCount: 3 });
    const trash = await bidder.agent.get('/api/upwork/jobs?trash=true').expect(200);
    expect(trash.body.total).toBe(3);
    const item = trash.body.items[0];
    expect(Date.parse(item.purgeAt) - Date.parse(item.deletedAt)).toBe(10 * 86_400_000);
    const dash = await bidder.agent.get('/api/upwork/dashboard?tz=UTC').expect(200);
    expect(dash.body.totals.all).toBe(0);
    // Still skipped by the extension while in the Trash.
    const ids = await bidder.agent.get('/api/upwork/jobs/ids').expect(200);
    expect(ids.body.ids).toHaveLength(3);

    // A watched page leaves a trashed job in the Trash; saving it by hand brings it back.
    await bidder.agent.post('/api/upwork/jobs').send({ jobs: [{ ...job('3'), source: 'watch' }] }).expect(200);
    expect((await bidder.agent.get('/api/upwork/jobs').expect(200)).body.total).toBe(0);
    const manual = await bidder.agent.post('/api/upwork/jobs').send({ jobs: [{ ...job('3'), source: 'page' }] }).expect(200);
    expect(manual.body.restored).toBe(1);

    const back = await bidder.agent.post('/api/upwork/jobs/restore').send({ ids: [y] }).expect(200);
    expect(back.body.restored).toBe(1);
    expect((await bidder.agent.get('/api/upwork/jobs').expect(200)).body.total).toBe(2);

    // Delete for good works only from the Trash.
    const notInTrash = await bidder.agent.post('/api/upwork/jobs/purge').send({ ids: [y] }).expect(200);
    expect(notInTrash.body.deleted).toBe(0);
    const purged = await bidder.agent.post('/api/upwork/jobs/purge').send({ ids: [z] }).expect(200);
    expect(purged.body.deleted).toBe(1);
    expect(await prisma.upworkJobUser.count({ where: { id: z } })).toBe(0);
    // The job went with its last user; the others stay.
    expect(await prisma.upworkJob.count({ where: { upworkId: job('5').upworkId } })).toBe(0);
    expect(await prisma.upworkJob.count({ where: { upworkId: job('4').upworkId } })).toBe(1);

    // Delete forever: for good, now, without the Trash.
    const forever = await bidder.agent.post('/api/upwork/jobs/delete-forever').send({ ids: [y] }).expect(200);
    expect(forever.body.deleted).toBe(1);
    expect(await prisma.upworkJobUser.count({ where: { id: y } })).toBe(0);
  });

  it('removes jobs from the Trash for good after 10 days', async () => {
    const bidder = await upworkUser();
    const saved = await bidder.agent.post('/api/upwork/jobs').send({ jobs: [job('21'), job('22')] }).expect(200);
    const [old, recent] = saved.body.jobs.map((j: { id: string }) => j.id);
    const now = Date.now();
    await prisma.upworkJobUser.update({ where: { id: old }, data: { deletedAt: new Date(now - 10 * 86_400_000 - 60_000) } });
    await prisma.upworkJobUser.update({ where: { id: recent }, data: { deletedAt: new Date(now - 9 * 86_400_000) } });

    expect(await purgeExpired(new Date(now))).toBe(1);
    expect(await prisma.upworkJobUser.count({ where: { id: old } })).toBe(0);
    expect(await prisma.upworkJobUser.count({ where: { id: recent } })).toBe(1);
    expect(await prisma.upworkJob.count()).toBe(1);
  });

  it('counts the dashboard', async () => {
    const bidder = await upworkUser();
    await bidder.agent
      .post('/api/upwork/jobs')
      .send({
        jobs: [
          job('11'),
          job('12', { payType: 'fixed', fixedBudget: 500, hourlyMin: null, hourlyMax: null, skills: ['React'] }),
        ],
      })
      .expect(200);
    const res = await bidder.agent.get('/api/upwork/dashboard?days=7&tz=UTC').expect(200);
    expect(res.body.totals).toMatchObject({ all: 2, today: 2, last7: 2, last30: 2 });
    expect(res.body.pay).toMatchObject({ hourly: 1, fixed: 1, avgHourly: 40, avgFixed: 500 });
    expect(res.body.topSkills[0]).toEqual({ name: 'React', count: 2 });
    expect(res.body.perDay).toHaveLength(7);
    expect(res.body.perDay.at(-1).count).toBe(2);
    expect(res.body.statuses).toMatchObject({ new: 2 });
    expect(res.body.perUser).toBeUndefined();

    await bidder.agent.get('/api/upwork/dashboard?tz=Not/AZone').expect(400);
  });

  it('refuses a job without an Upwork id', async () => {
    const bidder = await upworkUser();
    await bidder.agent.post('/api/upwork/jobs').send({ jobs: [job('1', { upworkId: 'bad id!' })] }).expect(400);
  });
});

describe('one job, shared by the users who saved it', () => {
  it('saves a job once; each user keeps their own status, notes and Trash', async () => {
    const a = await upworkUser();
    const b = await upworkUser();
    const savedA = await a.agent.post('/api/upwork/jobs').send({ jobs: [job('31', { clientName: 'Allan', clientCity: 'Atlanta' })] }).expect(200);
    const savedB = await b.agent
      .post('/api/upwork/jobs')
      .send({ jobs: [job('31', { title: 'React developer (newer)', clientName: null, clientCity: '', description: '' })] })
      .expect(200);
    expect(savedB.body).toMatchObject({ created: 1 });
    const [idA, idB] = [savedA.body.jobs[0].id as string, savedB.body.jobs[0].id as string];
    expect(idA).not.toBe(idB);
    expect(await prisma.upworkJob.count()).toBe(1);

    // Another user's save never replaces the job's words or its client (PLAN.md §3 A.1); an empty value erases nothing.
    const seenByA = await a.agent.get(`/api/upwork/jobs/${idA}`).expect(200);
    expect(seenByA.body).toMatchObject({ title: 'React developer 31', description: 'Build a dashboard.', client: { name: 'Allan', city: 'Atlanta' } });

    await a.agent.patch(`/api/upwork/jobs/${idA}`).send({ status: 'applied', notes: 'A’s own note' }).expect(200);
    const seenByB = await b.agent.get(`/api/upwork/jobs/${idB}`).expect(200);
    // The status and the notes stay A's own (2026-12-21: "a bid is not same b bided").
    expect(seenByB.body).toMatchObject({ status: 'new', notes: null, scrapedBy: { id: b.id } });
    expect(JSON.stringify(seenByB.body)).not.toContain('A’s own note');
    expect(JSON.stringify(seenByB.body)).not.toContain(a.email);
    // Each sees only their own copy.
    await b.agent.get(`/api/upwork/jobs/${idA}`).expect(404);

    // A deletes it for good: B still has it.
    await a.agent.delete(`/api/upwork/jobs/${idA}`).expect(204);
    await a.agent.post('/api/upwork/jobs/purge').send({ ids: [idA] }).expect(200);
    expect((await b.agent.get('/api/upwork/jobs').expect(200)).body.total).toBe(1);
    expect(await prisma.upworkJob.count()).toBe(1);
  });

  it('sorts by client, country, company and posted, both ways, with empty ones last', async () => {
    const a = await upworkUser();
    await a.agent
      .post('/api/upwork/jobs')
      .send({
        jobs: [
          job('61', { clientName: 'Matt', clientCountry: 'Sweden', clientCompany: 'Shoperator', postedAt: '2026-12-01T10:00:00.000Z' }),
          job('62', { clientName: 'Allan', clientCountry: 'United States', clientCompany: null, postedAt: '2026-12-03T10:00:00.000Z' }),
          job('63', { clientName: null, clientCountry: 'Italy', clientCompany: 'Apps Built With AI', postedAt: '2026-12-02T10:00:00.000Z' }),
        ],
      })
      .expect(200);
    const order = async (query: string) =>
      ((await a.agent.get(`/api/upwork/jobs?${query}`).expect(200)).body.items as Array<{ upworkId: string }>).map((j) => j.upworkId);
    const [m, al, it_] = ['61', '62', '63'].map((n) => job(n).upworkId);
    expect(await order('sort=client')).toEqual([al, m, it_]);
    expect(await order('sort=client&dir=desc')).toEqual([m, al, it_]);
    expect(await order('sort=country')).toEqual([it_, m, al]);
    expect(await order('sort=company')).toEqual([it_, m, al]);
    expect(await order('sort=posted')).toEqual([al, it_, m]);
    expect(await order('sort=posted&dir=asc')).toEqual([m, it_, al]);
  });

  it('sorts by every other header too: title, city, review, hours, period, joined, #', async () => {
    const a = await upworkUser();
    await a.agent
      .post('/api/upwork/jobs')
      .send({
        jobs: [
          job('71', { title: 'Beta app', clientCity: 'Oslo', clientRating: 4.2, payType: 'hourly', workload: 'Less than 30 hrs/week', duration: '3 to 6 months', clientMemberSince: 'Mar 10, 2019' }),
          job('72', { title: 'Alpha site', clientCity: null, clientRating: 5, payType: 'hourly', workload: 'More than 30 hrs/week', duration: 'Less than 1 month', clientMemberSince: 'Jan 2, 2024' }),
          job('73', { title: 'Gamma bot', clientCity: 'Austin', clientRating: null, payType: 'fixed', workload: null, duration: 'More than 6 months', clientMemberSince: null }),
        ],
      })
      .expect(200);
    const order = async (query: string) =>
      ((await a.agent.get(`/api/upwork/jobs?${query}`).expect(200)).body.items as Array<{ upworkId: string }>).map((j) => j.upworkId);
    const [b, al, g] = ['71', '72', '73'].map((n) => job(n).upworkId);
    expect(await order('sort=title')).toEqual([al, b, g]);
    expect(await order('sort=title&dir=desc')).toEqual([g, b, al]);
    expect(await order('sort=city')).toEqual([g, b, al]);
    expect(await order('sort=review')).toEqual([al, b, g]);
    expect(await order('sort=hours')).toEqual([al, b, g]);
    expect(await order('sort=hours&dir=asc')).toEqual([b, al, g]);
    expect(await order('sort=period')).toEqual([g, b, al]);
    expect(await order('sort=joined')).toEqual([b, al, g]);
    expect(await order('sort=joined&dir=desc')).toEqual([al, b, g]);
    // Paged: the second page of a computed sort.
    expect(await order('sort=period&page=2&pageSize=2')).toEqual([al]);
    expect(await order('sort=contact')).toHaveLength(3);
    const newest = await order('sort=newest');
    expect(await order('sort=newest&dir=asc')).toEqual([...newest].reverse());
    await a.agent.get('/api/upwork/jobs?sort=nothing').expect(400);
  });

  it('marks a job read and unread again, for that user only', async () => {
    const a = await upworkUser();
    const b = await upworkUser();
    const idA = (await a.agent.post('/api/upwork/jobs').send({ jobs: [job('51')] }).expect(200)).body.jobs[0].id as string;
    const idB = (await b.agent.post('/api/upwork/jobs').send({ jobs: [job('51')] }).expect(200)).body.jobs[0].id as string;
    expect((await a.agent.get('/api/upwork/jobs').expect(200)).body.items[0].readAt).toBeNull();

    const read = await a.agent.patch(`/api/upwork/jobs/${idA}`).send({ read: true }).expect(200);
    expect(read.body.readAt).toEqual(expect.any(String));
    expect(read.body.status).toBe('new');
    expect((await a.agent.get('/api/upwork/jobs').expect(200)).body.items[0].readAt).toEqual(expect.any(String));
    expect((await b.agent.get(`/api/upwork/jobs/${idB}`).expect(200)).body.readAt).toBeNull();

    const unread = await a.agent.patch(`/api/upwork/jobs/${idA}`).send({ read: false }).expect(200);
    expect(unread.body.readAt).toBeNull();
    await a.agent.patch(`/api/upwork/jobs/${idA}`).send({}).expect(400);
  });

  it('marks a job important and not any more, for that user only', async () => {
    const a = await upworkUser();
    const b = await upworkUser();
    const idA = (await a.agent.post('/api/upwork/jobs').send({ jobs: [job('52')] }).expect(200)).body.jobs[0].id as string;
    const idB = (await b.agent.post('/api/upwork/jobs').send({ jobs: [job('52')] }).expect(200)).body.jobs[0].id as string;
    expect((await a.agent.get('/api/upwork/jobs').expect(200)).body.items[0].importantAt).toBeNull();

    const marked = await a.agent.patch(`/api/upwork/jobs/${idA}`).send({ important: true }).expect(200);
    expect(marked.body.importantAt).toEqual(expect.any(String));
    expect(marked.body.readAt).toBeNull();
    expect(marked.body.status).toBe('new');
    expect((await a.agent.get('/api/upwork/jobs').expect(200)).body.items[0].importantAt).toEqual(expect.any(String));
    expect((await b.agent.get(`/api/upwork/jobs/${idB}`).expect(200)).body.importantAt).toBeNull();

    const unmarked = await a.agent.patch(`/api/upwork/jobs/${idA}`).send({ important: false }).expect(200);
    expect(unmarked.body.importantAt).toBeNull();
  });

  it('shows Ready once proposal cards 2, 3 and 4 all have text, without changing the status', async () => {
    const a = await upworkUser();
    const id = (await a.agent.post('/api/upwork/jobs').send({ jobs: [job('53')] }).expect(200)).body.jobs[0].id as string;
    await prisma.upworkProposalStep.createMany({ data: [2, 3].map((step) => ({ jobUserId: id, step, text: 'Hi' })) });
    await prisma.upworkProposalStep.create({ data: { jobUserId: id, step: 4, text: '' } });
    expect((await a.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.readyToBid).toBe(false);

    await prisma.upworkProposalStep.updateMany({ where: { jobUserId: id, step: 4 }, data: { text: 'Hi' } });
    const list = (await a.agent.get('/api/upwork/jobs').expect(200)).body.items[0];
    expect(list.readyToBid).toBe(true);
    expect(list.status).toBe('new');
  });

  it('shows a contact found by one user to the other users of the job, and to nobody else', async () => {
    const a = await upworkUser();
    const b = await upworkUser();
    const c = await upworkUser();
    const idA = (await a.agent.post('/api/upwork/jobs').send({ jobs: [job('41')] }).expect(200)).body.jobs[0].id as string;
    await c.agent.post('/api/upwork/jobs').send({ jobs: [job('42')] }).expect(200);
    await a.agent.put(`/api/upwork/jobs/${idA}/contact`).send({ name: 'Jane Doe', email: 'jane@acme.test' }).expect(200);

    const idB = (await b.agent.post('/api/upwork/jobs').send({ jobs: [job('41')] }).expect(200)).body.jobs[0].id as string;
    const seen = await b.agent.get(`/api/upwork/jobs/${idB}`).expect(200);
    expect(seen.body.contact).toMatchObject({ status: 'found', info: { name: 'Jane Doe', email: 'jane@acme.test' } });

    const other = await c.agent.get('/api/upwork/jobs').expect(200);
    expect(JSON.stringify(other.body)).not.toContain('jane@acme.test');
    await c.agent.get(`/api/upwork/jobs/${idA}`).expect(404);
  });
});

describe('weekly backup setting', () => {
  it('leaves the Upwork jobs out by default', async () => {
    const admin = await createAdmin();
    await prisma.user.update({ where: { id: admin.id }, data: { superAdmin: true } });
    await prisma.serverSettings.deleteMany({});

    const before = await admin.agent.get('/api/admin/storage/weekly-backup').expect(200);
    expect(before.body).toEqual({ upwork: false });
    const on = await admin.agent.put('/api/admin/storage/weekly-backup').send({ upwork: true }).expect(200);
    expect(on.body).toEqual({ upwork: true });
    await prisma.serverSettings.deleteMany({});
  });
});

describe('Upwork tokens (betaU)', () => {
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  it('an Upwork Admin makes one for a user; it saves that user’s jobs and opens nothing else', async () => {
    const admin = await upworkUser('ADMIN');
    const bidder = await upworkUser();
    const made = await admin.agent
      .post('/api/upwork/tokens')
      .send({ userId: bidder.id, label: 'Office PC', expiresInDays: 30 })
      .expect(201);
    const token = made.body.token as string;
    expect(token).toMatch(/^rmu_/);
    expect(made.body.item).toMatchObject({ label: 'Office PC', user: { id: bidder.id }, createdBy: admin.email });

    const who = await request().get('/api/upwork/token').set(bearer(token)).expect(200);
    expect(who.body).toMatchObject({ label: 'Office PC', user: { email: bidder.email } });

    await request().post('/api/upwork/jobs').set(bearer(token)).send({ jobs: [job('71')] }).expect(200);
    const ids = await request().get('/api/upwork/jobs/ids').set(bearer(token)).expect(200);
    expect(ids.body.ids).toHaveLength(1);
    const own = await bidder.agent.get('/api/upwork/jobs').expect(200);
    expect(own.body.items).toHaveLength(1);

    for (const path of ['/api/upwork/jobs', '/api/upwork/tokens', '/api/upwork/users', '/api/auth/me', '/api/bids', '/api/admin/users']) {
      await request().get(path).set(bearer(token)).expect(403);
    }

    const list = await admin.agent.get('/api/upwork/tokens').expect(200);
    expect(list.body).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(token);

    await admin.agent.delete(`/api/upwork/tokens/${made.body.item.id}`).expect(204);
    await request().get('/api/upwork/jobs/ids').set(bearer(token)).expect(401);
  });

  it('limits what one token sends in an hour (PLAN.md §3 A.3)', async () => {
    const admin = await upworkUser('ADMIN');
    const { body } = await admin.agent.post('/api/upwork/tokens').send({ userId: admin.id }).expect(201);
    const was = TOKEN_LIMITS.saves;
    TOKEN_LIMITS.saves = 2;
    try {
      for (const id of ['81', '82']) await request().post('/api/upwork/jobs').set(bearer(body.token)).send({ jobs: [job(id)] }).expect(200);
      const over = await request().post('/api/upwork/jobs').set(bearer(body.token)).send({ jobs: [job('83')] }).expect(429);
      expect(over.body.error.message).toMatch(/more than 2 saves in an hour\. Wait \d+ minutes?\./);
      // The website's sign-in is not counted.
      await admin.agent.post('/api/upwork/jobs').send({ jobs: [job('84')] }).expect(200);
    } finally {
      TOKEN_LIMITS.saves = was;
    }
  });

  it('betaU from romva: an admin uploads it, users download their own copy, a token used with another’s copy shows (PLAN.md §3 C)', async () => {
    const admin = await upworkUser('ADMIN');
    const bidder = await upworkUser();
    const zip = new JSZip();
    zip.file('betaU/manifest.json', JSON.stringify({ name: 'betaU', version: '2.7.0' }));
    zip.file('betaU/background.js', 'void 0;');
    zip.file('betaU/.git/config', 'url = https://github.com/x/y.git');
    zip.file('betaU/test/a.test.mjs', 'test');
    zip.file('betaU/README.md', 'notes');
    const upload = await admin.agent.post('/api/upwork/betau').attach('zip', await zip.generateAsync({ type: 'nodebuffer' }), 'betaU.zip').expect(201);
    expect(upload.body).toMatchObject({ version: '2.7.0' });
    await bidder.agent.post('/api/upwork/betau').attach('zip', Buffer.from('x'), 'betaU.zip').expect(403);
    // upload.bat: an Upwork Admin's token uploads too (that route only); a user's token does not.
    const adminToken = (await admin.agent.post('/api/upwork/tokens').send({ userId: admin.id, expiresInDays: 30 }).expect(201)).body.token as string;
    const bidderToken = (await admin.agent.post('/api/upwork/tokens').send({ userId: bidder.id, expiresInDays: 30 }).expect(201)).body.token as string;
    await request().post('/api/upwork/betau').set(bearer(adminToken)).attach('zip', await zip.generateAsync({ type: 'nodebuffer' }), 'betaU.zip').expect(201);
    await request().post('/api/upwork/betau').set(bearer(bidderToken)).attach('zip', await zip.generateAsync({ type: 'nodebuffer' }), 'betaU.zip').expect(403);
    await request().get('/api/upwork/tokens').set(bearer(adminToken)).expect(403);
    expect((await bidder.agent.get('/api/upwork/betau').expect(200)).body.latest).toMatchObject({ version: '2.7.0' });

    const binary = (res: NodeJS.ReadableStream, done: (err: Error | null, body: Buffer) => void) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    };
    const got = await admin.agent.get('/api/upwork/betau/download').buffer(true).parse(binary as never).expect(200);
    expect(got.headers['content-disposition']).toContain('betaU-2.7.0.zip');
    const copy = await JSZip.loadAsync(got.body as Buffer);
    expect(Object.keys(copy.files).sort()).toEqual(['background.js', 'manifest.json', 'romva-copy.json']);
    const { copy: copyId } = JSON.parse(await copy.file('romva-copy.json')!.async('string')) as { copy: string };

    // The bidder's token used with the admin's copy: the Tokens page says whose copy it is.
    const { body } = await admin.agent.post('/api/upwork/tokens').send({ userId: bidder.id }).expect(201);
    const who = await request().get('/api/upwork/token').set({ ...bearer(body.token), 'X-BetaU-Copy': copyId }).expect(200);
    expect(who.body.latestBetaU).toBe('2.7.0');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await admin.agent.get('/api/upwork/tokens').expect(200)).body[0]).toMatchObject({ copyOf: admin.email });
  });

  it('an admin’s own token is still only for saving jobs', async () => {
    const admin = await upworkUser('ADMIN');
    const { body } = await admin.agent.post('/api/upwork/tokens').send({ userId: admin.id }).expect(201);
    await request().get('/api/upwork/jobs/ids').set(bearer(body.token)).expect(200);
    await request().post('/api/upwork/tokens').set(bearer(body.token)).send({ userId: admin.id }).expect(403);
  });

  it('only Upwork Admins manage tokens, and only accounts with Upwork access get one', async () => {
    const admin = await upworkUser('ADMIN');
    const bidder = await upworkUser();
    const remoteAdmin = await createAdmin();
    for (const user of [bidder, remoteAdmin]) {
      await user.agent.get('/api/upwork/tokens').expect(403);
      await user.agent.post('/api/upwork/tokens').send({ userId: bidder.id }).expect(403);
    }
    await admin.agent.post('/api/upwork/tokens').send({ userId: remoteAdmin.id }).expect(400);
    await bidder.agent.get('/api/upwork/token').expect(400);
  });

  it('stops when it expires, or when its user loses Upwork access or is suspended', async () => {
    const admin = await upworkUser('ADMIN');
    const bidder = await upworkUser();
    const { body } = await admin.agent.post('/api/upwork/tokens').send({ userId: bidder.id }).expect(201);
    const check = (status: number) => request().get('/api/upwork/token').set(bearer(body.token)).expect(status);
    await check(200);
    await prisma.user.update({ where: { id: bidder.id }, data: { upworkRole: 'NONE' } });
    await check(401);
    await prisma.user.update({ where: { id: bidder.id }, data: { upworkRole: 'USER', status: 'SUSPENDED' } });
    await check(401);
    await prisma.user.update({ where: { id: bidder.id }, data: { status: 'ACTIVE' } });
    await check(200);
    await prisma.upworkToken.update({ where: { id: body.item.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await check(401);
  });
});
