import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { recordSearch } from '../src/upwork/activity.js';
import { purgeJobs } from '../src/upwork/upwork.service.js';
import { cleanWork, maskText } from '../src/upwork/work-log.js';
import { createUser, type TestUser } from './helpers.js';

async function person({ superAdmin, ...data }: { upworkRole: 'USER' | 'ADMIN'; superAdmin?: boolean }): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  if (superAdmin) await prisma.user.update({ where: { id: user.id }, data: { superAdmin } });
  return user;
}

const steps = async (count: number) => {
  // Actions are noted after the answer went out.
  for (let i = 0; i < 50 && (await prisma.upworkWorkLog.count()) < count; i++) await new Promise((done) => setTimeout(done, 20));
};

describe('the users’ work log', () => {
  it('gives each job’s clicks, actions and results in order, once, to the Super Admin only', async () => {
    const boss = await person({ upworkRole: 'ADMIN', superAdmin: true });
    const user = await person({ upworkRole: 'USER' });
    const upworkId = `~01${randomUUID().replace(/\D/g, '').padEnd(18, '7').slice(0, 18)}`;
    const job = await prisma.upworkJob.create({ data: { upworkId, url: `https://www.upwork.com/jobs/${upworkId}`, title: 'Shopify store', description: 'Write to jane@shop.com', clientCompany: 'Shop' } });
    const link = await prisma.upworkJobUser.create({ data: { userId: user.id, jobId: job.id } });

    const click = { ago: 5_000, label: 'Copy jane.doe@shop.com', button: 'copy', page: '/upwork/jobs/:id', jobId: link.id };
    await user.agent.post('/api/upwork/work-log').send({ clicks: [click, { ago: 90_000, label: 'Google', page: '/upwork/jobs/:id', jobId: link.id, opens: 'google.com' }] }).expect(200);
    await user.agent.put(`/api/upwork/jobs/${link.id}/client`).send({ name: null, company: 'Shop Inc', website: null, city: null, country: null }).expect(200);
    await user.agent.patch(`/api/upwork/jobs/${link.id}`).send({ read: true }).expect(200); // opening it: no step
    await user.agent.post(`/api/upwork/jobs/${link.id}/proposal/run-all`).send({ reference: false }); // refused: no prompts yet
    await recordSearch({ userId: user.id, kind: 'contact', service: 'prospeo', jobId: job.id, status: 'found', values: { emails: ['jane@shop.com'], phones: [], linkedins: [] }, message: 'ok', startedAt: new Date(Date.now() - 3_000) });
    await steps(4);

    await user.agent.get('/api/upwork/work-log/download').expect(403);
    const { body } = await boss.agent.get('/api/upwork/work-log').expect(200);
    expect(body.users.map((u: { email: string; steps: number; new: number }) => [u.email, u.steps, u.new])).toEqual([[user.email, 5, 5]]);

    const download = async (query: string) => JSON.parse((await boss.agent.get(`/api/upwork/work-log/download?${query}`).expect(200)).text);
    const file = await download('new=1');
    const [first] = file.users;
    expect(first.user.email).toBe(user.email);
    expect(first.settings.quickFind).toBeTruthy();
    const [one] = first.jobs;
    expect(one.job).toMatchObject({ title: 'Shopify store', description: 'Write to j***@shop.com', client: { company: 'Shop Inc' }, proposal: { reference: null } });
    expect(one.steps.map((s: { what: string }) => s.what)).toEqual(['Google', 'Copy j***@shop.com', 'Client card corrected by hand', 'Run all', 'Find contact info']);
    expect(one.steps[2]).toMatchObject({ kind: 'action', company: 'Shop Inc' });
    expect(one.steps[3]).toMatchObject({ reference: false, applyByEmail: false, refused: expect.any(String) });
    expect(one.steps[4]).toMatchObject({ kind: 'result', service: 'prospeo', status: 'found', seconds: 3, brought: { emails: ['j***@shop.com'] } });
    expect(JSON.stringify(file)).not.toContain('jane');

    // Downloaded once; a new step gives the job's whole story again, also when the job is gone.
    expect((await download('new=1')).users).toEqual([]);
    await purgeJobs({ id: user.id, upwork: 'user' }, [link.id], { anywhere: true });
    const [again] = (await download('new=1')).users[0].jobs;
    expect(again).toMatchObject({ removed: true, job: { title: 'Shopify store' } });
    expect(again.steps).toHaveLength(6);
    expect((await download('days=7')).users[0].jobs).toHaveLength(1);

    expect(await cleanWork(new Date(Date.now() + 89 * 86_400_000))).toBe(0);
    expect(await cleanWork(new Date(Date.now() + 91 * 86_400_000))).toBe(5);
  });

  it('masks emails and phones', () => {
    expect(maskText('Call +1 (512) 555-0199 or bob@a.io, $4,000 budget', 200)).toBe('Call (phone) or b***@a.io, $4,000 budget');
  });
});
