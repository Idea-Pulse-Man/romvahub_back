import { describe, expect, it } from 'vitest';
import { claimNext } from '../src/local/auto-make-queue.js';
import { computerFor } from '../src/local/maker-computers.js';
import { prisma } from '../src/prisma.js';
import { createBid, createUser } from './helpers.js';

/** Start resume with the Applications page's Platform filter: only those platforms are made. */
describe('Start resume: the Platform filter', () => {
  async function threeDrafts() {
    const user = await createUser();
    const base = { status: 'Draft', bidDate: new Date().toISOString().slice(0, 10), jobDescription: 'Build things.' };
    const greenhouse = await createBid(user, { ...base, jobUrl: 'https://job-boards.greenhouse.io/acme/jobs/1' });
    const lever = await createBid(user, { ...base, jobUrl: 'https://jobs.lever.co/acme/2' });
    const company = await createBid(user, { ...base, jobUrl: 'https://careers.acme.example/3' });
    return { user, greenhouse, lever, company };
  }
  const computer = (platforms?: string[]) => ({ profileId: null, down: false, startFrom: null, platforms });

  it('takes the first application of a picked platform, skipping the others', async () => {
    const { user, lever, company } = await threeDrafts();
    const scope = { userId: user.id };
    expect((await claimNext(scope, 'pc-1', { computer: computer(['lever', 'company']) }))?.id).toBe(lever.id);
    expect((await claimNext(scope, 'pc-1', { computer: computer(['lever', 'company']) }))?.id).toBe(company.id);
    expect(await claimNext(scope, 'pc-1', { computer: computer(['lever', 'company']) })).toBeNull();
  });

  it('takes every platform when none is picked', async () => {
    const { user, greenhouse } = await threeDrafts();
    expect((await claimNext({ userId: user.id }, 'pc-1', { computer: computer([]) }))?.id).toBe(greenhouse.id);
  });

  it('still makes what someone clicked Make on, whatever its platform', async () => {
    const { user, greenhouse } = await threeDrafts();
    await prisma.autoMakeClaim.create({ data: { bidId: greenhouse.id, requestedAt: new Date() } });
    expect((await claimNext({ userId: user.id }, 'pc-1', { computer: computer(['lever']) }))?.id).toBe(greenhouse.id);
  });

  it('keeps the platforms sent with Start on the computer', async () => {
    const user = await createUser();
    await user.agent
      .put('/api/auto-make/computers/pc-2')
      .send({
        running: false,
        order: 'up',
        choices: { method: 'one', ai: 'chatgpt', letterAi: 'chatgpt', platforms: ['greenhouse', 'none'] },
      })
      .expect(200);
    expect((await computerFor('pc-2'))?.platforms).toEqual(['greenhouse', 'none']);
  });
});
