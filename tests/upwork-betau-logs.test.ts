import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/prisma.js';
import { cleanLogs } from '../src/upwork/betau-logs.js';
import { createUser, type TestUser } from './helpers.js';

async function person({ superAdmin, ...data }: { upworkRole: 'USER' | 'ADMIN'; superAdmin?: boolean }): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  // After signing in: the Super Admin's own sign-in asks for an authenticator code.
  if (superAdmin) await prisma.user.update({ where: { id: user.id }, data: { superAdmin } });
  return user;
}

describe("betaU's logs", () => {
  it('keeps each line once, and only the Super Admin downloads them', async () => {
    const boss = await person({ upworkRole: 'ADMIN', superAdmin: true });
    const admin = await person({ upworkRole: 'ADMIN' });
    const a = await person({ upworkRole: 'USER' });
    const b = await person({ upworkRole: 'USER' });
    const app = createApp();
    const send = async (user: TestUser, install: string, entries: object[]) => {
      const token = (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id, label: 'Office PC' }).expect(201)).body.token as string;
      const post = () => request(app).post('/api/upwork/betau-logs').set('Authorization', `Bearer ${token}`).set('X-BetaU-Version', '3.1.0').send({ install, entries });
      return { token, post };
    };
    const now = Date.now();
    const lines = [
      { n: 1, at: now - 2 * 86_400_000, kind: 'info', text: 'Watching two days ago' },
      { n: 2, at: now - 60_000, kind: 'error', text: 'Cloudflare\nsecond\u0000 line', url: 'https://www.upwork.com/nx/search/jobs' },
    ];
    const first = await send(a, randomUUID(), lines);
    expect((await first.post().expect(200)).body).toEqual({ saved: 2 });
    expect((await first.post().expect(200)).body).toEqual({ saved: 0 }); // sent again: kept once
    await (await send(b, randomUUID(), [{ n: 1, at: now, kind: 'saved', text: 'Saved: B job' }])).post().expect(200);

    // Reading: not a token, not a user, not an Upwork Admin.
    await request(app).get('/api/upwork/betau-logs/download').set('Authorization', `Bearer ${first.token}`).expect(403);
    await a.agent.get('/api/upwork/betau-logs').expect(403);
    await admin.agent.get('/api/upwork/betau-logs/download').expect(403);
    await a.agent.post('/api/upwork/betau-logs').send({ install: randomUUID(), entries: lines }).expect(400);

    const { body } = await boss.agent.get('/api/upwork/betau-logs').expect(200);
    expect(body.users.map((u: { email: string; lines: number }) => [u.email, u.lines])).toEqual([[b.email, 1], [a.email, 2]]);

    // Download new: each line once; what comes after it is new again.
    const fresh = async () => (await boss.agent.get('/api/upwork/betau-logs/download?new=1').expect(200)).text;
    const newLines = async () => (await boss.agent.get('/api/upwork/betau-logs').expect(200)).body.users.map((u: { new: number }) => u.new);
    expect(await newLines()).toEqual([1, 2]);
    expect(await fresh()).toContain('Saved: B job');
    expect(await newLines()).toEqual([0, 0]);
    expect(await fresh()).toContain('No new lines.');
    await (await send(b, randomUUID(), [{ n: 1, at: now, kind: 'info', text: 'After the download' }])).post().expect(200);
    const next = await fresh();
    expect(next).toContain('After the download');
    expect(next).not.toContain('B job');

    const all = (await boss.agent.get('/api/upwork/betau-logs/download?days=7').expect(200)).text;
    expect(all).toContain('| error | 3.1.0 | Cloudflare second line | https://www.upwork.com/nx/search/jobs\n');
    expect(all.indexOf('two days ago')).toBeLessThan(all.indexOf('Cloudflare second'));
    expect(all).toContain('token: Office PC');
    expect(all).toContain('Saved: B job');
    const day = (await boss.agent.get(`/api/upwork/betau-logs/download?days=1&user=${a.id}`).expect(200)).text;
    expect(day).not.toContain('two days ago');
    expect(day).not.toContain('B job');

    // Kept 30 days.
    expect(await cleanLogs(new Date(now + 29 * 86_400_000))).toBe(0);
    expect(await cleanLogs(new Date(now + 31 * 86_400_000))).toBe(4);
  });
});
