import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/auth/actor.js';
import { nextTask } from '../src/maker/engine.js';
import { prisma } from '../src/prisma.js';
import { createBid, createUser } from './helpers.js';

/** "Resumes at once": a computer's browser gets up to that many tasks, one per application. */
describe('Resume maker: several Resumes at once', () => {
  async function setup(parallel?: number) {
    const user = await createUser();
    const actor: Actor = { id: user.id, role: 'user' as Actor['role'] };
    const base = { status: 'Draft', bidDate: new Date().toISOString().slice(0, 10), jobDescription: 'Build things.' };
    const made = [await createBid(user, base), await createBid(user, base), await createBid(user, base)];
    const bids = made.map((bid) => ({ id: String(bid?.id) }));
    // Each test its own computer: the computers' table outlives a test.
    const worker = `pc-${crypto.randomUUID().slice(0, 8)}`;
    await user.agent
      .put(`/api/auto-make/computers/${worker}`)
      .send({ running: false, order: 'up', choices: { method: 'one', ai: 'chatgpt', letterAi: 'chatgpt', ...(parallel ? { parallel } : {}) } })
      .expect(200);
    const task = (bidId: string, status: 'waiting' | 'taken') =>
      prisma.makerTask.create({
        data: {
          worker,
          userId: user.id,
          bidId,
          step: 'resume',
          site: 'chatgpt',
          message: 'Write the Resume.',
          attempt: 1,
          context: { method: 'one' },
          options: { webSearch: false, temporary: true, choice: {} },
          status,
          ...(status === 'taken' ? { takenAt: new Date() } : {}),
        },
      });
    return { user, actor, bids: bids as [{ id: string }, { id: string }, { id: string }], task, worker };
  }

  it('gives an older browser (no busy list) the task it holds, one at a time', async () => {
    const { actor, bids, task, worker } = await setup(3);
    const held = await task(bids[0].id, 'taken');
    await task(bids[1].id, 'waiting');
    const reply = await nextTask(actor, worker);
    expect(reply.task?.id).toBe(held.id);
    expect(reply.parallel).toBe(1);
  });

  it('at 1, gives nothing more while the browser works on one', async () => {
    const { actor, bids, task, worker } = await setup();
    const held = await task(bids[0].id, 'taken');
    await task(bids[1].id, 'waiting');
    const reply = await nextTask(actor, worker, [held.id]);
    expect(reply.task).toBeNull();
    expect(reply.parallel).toBe(1);
  });

  it('at 2, gives a second application while the first is being made, then stops', async () => {
    const { actor, bids, task, worker } = await setup(2);
    const held = await task(bids[0].id, 'taken');
    const waiting = await task(bids[1].id, 'waiting');
    await task(bids[2].id, 'waiting');
    const second = await nextTask(actor, worker, [held.id]);
    expect(second.task?.id).toBe(waiting.id);
    expect(second.parallel).toBe(2);
    expect((await prisma.makerTask.findUnique({ where: { id: waiting.id } }))?.status).toBe('taken');
    // Two running: the third waits.
    expect((await nextTask(actor, worker, [held.id, waiting.id])).task).toBeNull();
  });

  it('gives back a task the browser lost track of (its tab was closed) before anything new', async () => {
    const { actor, bids, task, worker } = await setup(3);
    const kept = await task(bids[0].id, 'taken');
    const lost = await task(bids[1].id, 'taken');
    await task(bids[2].id, 'waiting');
    expect((await nextTask(actor, worker, [kept.id])).task?.id).toBe(lost.id);
  });

  it('refuses more than 3 at once in the Start window', async () => {
    const user = await createUser();
    await user.agent
      .put(`/api/auto-make/computers/pc-${crypto.randomUUID().slice(0, 8)}`)
      .send({ running: false, order: 'up', choices: { method: 'one', ai: 'chatgpt', letterAi: 'chatgpt', parallel: 4 } })
      .expect(400);
  });

  it('reads the busy list from the link', async () => {
    const { user, bids, task, worker } = await setup(2);
    const held = await task(bids[0].id, 'taken');
    const waiting = await task(bids[1].id, 'waiting');
    const response = await user.agent.get(`/api/maker/next?worker=${worker}&busy=${held.id}`).expect(200);
    expect(response.body.task?.id).toBe(waiting.id);
    expect(response.body.parallel).toBe(2);
    // An empty list is a browser working on nothing: it is given the task it holds.
    const empty = await user.agent.get(`/api/maker/next?worker=${worker}&busy=`).expect(200);
    expect([held.id, waiting.id]).toContain(empty.body.task?.id);
  });
});
