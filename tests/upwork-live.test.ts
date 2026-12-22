import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import supertest from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/prisma.js';
import { listenerCount } from '../src/upwork/live.js';
import { createUser, request, type TestUser } from './helpers.js';

/**
 * Plan 1.6: new Upwork jobs reach the open Jobs pages live (Server-Sent
 * Events), like Vollna. A real server, so the stream is read as a browser
 * reads it.
 */

let server: http.Server;
let port = 0;

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function job(id: string) {
  return {
    upworkId: `~02${id.padStart(16, '0')}`,
    url: `https://www.upwork.com/jobs/~02${id.padStart(16, '0')}`,
    title: `Live job ${id}`,
    description: 'Build it.',
    payType: 'hourly',
    hourlyMin: 30,
    hourlyMax: 50,
  };
}

/** An Upwork user, and the access cookie a page would send. */
async function upwork(level: 'USER' | 'ADMIN' = 'USER'): Promise<TestUser & { cookie: string }> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: level } });
  const login = await supertest(server).post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  const cookies = ([] as string[]).concat(login.headers['set-cookie'] ?? []);
  const cookie = cookies.map((c) => c.split(';')[0]).join('; ');
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  return { ...user, cookie };
}

interface Stream {
  events: Array<{ kind: string; id: string; userId: string }>;
  status: number;
  close: () => void;
  /** Resolves when `count` events have arrived (or rejects after 5 seconds). */
  waitFor: (count: number) => Promise<void>;
}

function open(cookie: string, headers: Record<string, string> = {}): Promise<Stream> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/upwork/jobs/live', headers: { cookie, ...headers } }, (res) => {
      const stream: Stream = {
        events: [],
        status: res.statusCode ?? 0,
        close: () => req.destroy(),
        waitFor: (count) =>
          new Promise((done, fail) => {
            const started = Date.now();
            const tick = () => {
              if (stream.events.length >= count) return done();
              if (Date.now() - started > 5000) return fail(new Error(`only ${stream.events.length} events`));
              setTimeout(tick, 20);
            };
            tick();
          }),
      };
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        let end = buffer.indexOf('\n\n');
        while (end !== -1) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = frame.split('\n').find((line) => line.startsWith('data: '));
          if (frame.includes('event: jobs') && data) stream.events.push(...JSON.parse(data.slice(6)).events);
          end = buffer.indexOf('\n\n');
        }
      });
      res.on('error', () => undefined);
      // Answered at once, before any job: the page knows it is connected.
      if (res.statusCode === 200) res.once('data', () => resolve(stream));
      else resolve(stream);
    });
    req.on('error', reject);
  });
}

describe('GET /api/upwork/jobs/live', () => {
  it('tells a user’s open page about their new jobs, and the Upwork Admin about everyone’s', async () => {
    const anna = await upwork();
    const ben = await upwork();
    const admin = await upwork('ADMIN');

    const annas = await open(anna.cookie);
    const bens = await open(ben.cookie);
    const admins = await open(admin.cookie);
    expect(annas.status).toBe(200);
    expect(listenerCount()).toBe(3);

    const saved = await anna.agent.post('/api/upwork/jobs').send({ jobs: [job('1'), job('2')] }).expect(200);
    await annas.waitFor(2);
    await admins.waitFor(2);
    expect(annas.events).toEqual(
      saved.body.jobs.map((j: { id: string }) => ({ kind: 'new', id: j.id, userId: anna.id })),
    );
    expect(admins.events).toHaveLength(2);

    // Saved again: an update, in place. Trashed and put back: said too.
    await anna.agent.post('/api/upwork/jobs').send({ jobs: [job('1')] }).expect(200);
    await annas.waitFor(3);
    expect(annas.events[2]).toMatchObject({ kind: 'updated', id: saved.body.jobs[0].id });
    await anna.agent.delete(`/api/upwork/jobs/${saved.body.jobs[0].id}`).expect(204);
    await annas.waitFor(4);
    expect(annas.events[3]).toMatchObject({ kind: 'trashed' });
    await anna.agent.post('/api/upwork/jobs/restore').send({ ids: [saved.body.jobs[0].id] }).expect(200);
    await annas.waitFor(5);
    expect(annas.events[4]).toMatchObject({ kind: 'restored' });

    // Ben saw nothing of Anna's jobs.
    expect(bens.events).toEqual([]);

    annas.close();
    bens.close();
    admins.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(listenerCount()).toBe(0);
  });

  it('keeps each user’s own status; a card change tells the others who changed it, except a restricted user', async () => {
    const anna = await upwork();
    const ben = await upwork();
    const [annaJob] = (await anna.agent.post('/api/upwork/jobs').send({ jobs: [job('9')] }).expect(200)).body.jobs;
    const [benJob] = (await ben.agent.post('/api/upwork/jobs').send({ jobs: [job('9')] }).expect(200)).body.jobs;
    await new Promise((resolve) => setTimeout(resolve, 600));

    const bens = await open(ben.cookie);
    // The status is each user's own (2026-12-21): Ben's stays New.
    await anna.agent.patch(`/api/upwork/jobs/${annaJob.id}`).send({ status: 'applied' }).expect(200);
    expect((await ben.agent.get(`/api/upwork/jobs/${benJob.id}`).expect(200)).body.status).toBe('new');
    // The job's card is shared: Ben hears Anna changed it.
    await anna.agent.put(`/api/upwork/jobs/${annaJob.id}/contact`).send({ email: 'sales@acme.com' }).expect(200);
    await bens.waitFor(1);
    expect(bens.events).toContainEqual(expect.objectContaining({ kind: 'updated', id: benJob.id, userId: ben.id, by: anna.id }));
    bens.close();

    // Restricted, Ben hears nothing of Anna's changes.
    await prisma.user.update({ where: { id: ben.id }, data: { upworkRestricted: true } });
    const again = await open(ben.cookie);
    await anna.agent.put(`/api/upwork/jobs/${annaJob.id}/contact`).send({ email: 'info@acme.com' }).expect(200);
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(again.events).toHaveLength(0);
    again.close();
  });

  it('is closed to accounts without Upwork access and to betaU’s token', async () => {
    const remoteOnly = await createUser();
    await request().get('/api/upwork/jobs/live').expect(401);
    await remoteOnly.agent.get('/api/upwork/jobs/live').expect(403);

    const admin = await upwork('ADMIN');
    const user = await upwork();
    const { body } = await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201);
    const stream = await open('', { authorization: `Bearer ${body.token}` });
    expect(stream.status).toBe(403);
    stream.close();
  });
});
