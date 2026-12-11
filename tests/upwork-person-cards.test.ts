import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { icypeasWait } from '../src/upwork/contact-sources.js';
import { findCardContact } from '../src/upwork/person-cards.js';
import { createUser, type TestUser } from './helpers.js';

describe('Upwork → Person cards', () => {
  let user: TestUser;
  let asked: string[];
  let answers: Record<string, { status?: number; body: unknown }>;

  beforeEach(async () => {
    Object.assign(icypeasWait, { everyMs: 1, maxMs: 2_000 });
    asked = [];
    answers = {};
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      const path = url.hostname + url.pathname;
      if (url.hostname !== 'ipwho.is' && !/\/(account|usage|account-information|subscription-information|credits)$/.test(url.pathname)) asked.push(path);
      const answer = answers[path] ?? { body: {} };
      return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
    });
    user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Object.assign(icypeasWait, { everyMs: 3_000, maxMs: 60_000 });
  });

  const giveKey = (userId: string, service: string, key = 'test-key-1234') =>
    prisma.userServiceKey.create({ data: { userId, service, keyEncrypted: encryptSecret(key), last4: key.slice(-4) } });

  const linkedin = 'https://www.linkedin.com/in/darnellcameron';

  it('makes a card from a LinkedIn alone, then Icypeas finds the name and email', async () => {
    const made = await user.agent.post('/api/upwork/person-cards').send({ linkedin: 'linkedin.com/in/darnellcameron/' }).expect(201);
    expect(made.body).toMatchObject({ kind: 'card', name: '', linkedin, contact: { status: 'none', info: null } });

    await giveKey(user.id, 'icypeas');
    answers['app.icypeas.com/api/scrape/profile'] = {
      body: {
        success: true,
        status: 'FOUND',
        result: {
          firstname: 'Darnell',
          lastname: 'Cameron',
          url: linkedin,
          worksFor: [{ name: 'IcyPace', jobTitle: 'Sales Manager', endDate: '0000-01-01T00:00:00.000Z', company: { name: 'IcyPace', website: 'https://www.icypace.com' } }],
        },
      },
    };
    answers['app.icypeas.com/api/email-search'] = { body: { success: true, item: { _id: 'abc', status: 'NONE' } } };
    answers['app.icypeas.com/api/bulk-single-searchs/read'] = {
      body: { success: true, items: [{ status: 'FOUND', results: { emails: [{ email: 'darnell@icypace.com', certainty: 'ultra_sure' }] } }] },
    };
    const started = await findCardContact(user.id, made.body.id, { service: 'icypeas' });
    expect(started.card.contact.status).toBe('finding');
    await started.done;
    expect(asked).toEqual(['app.icypeas.com/api/scrape/profile', 'app.icypeas.com/api/email-search', 'app.icypeas.com/api/bulk-single-searchs/read']);

    const list = (await user.agent.get('/api/upwork/person-cards').expect(200)).body;
    expect(list.cards).toHaveLength(1);
    expect(list.cards[0]).toMatchObject({
      name: 'Darnell Cameron',
      title: 'Sales Manager',
      linkedin,
      contact: { status: 'found', service: 'icypeas', info: { email: 'darnell@icypace.com' } },
    });
  });

  it('needs a name, a LinkedIn, an email or a phone; a card is its owner’s only', async () => {
    await user.agent.post('/api/upwork/person-cards').send({ company: 'Acme' }).expect(400);
    await user.agent.post('/api/upwork/person-cards').send({ linkedin: 'https://example.com/me' }).expect(400);
    const made = await user.agent.post('/api/upwork/person-cards').send({ name: 'Jane Doe', company: 'Acme' }).expect(201);

    const other = await createUser();
    await prisma.user.update({ where: { id: other.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await other.agent.post('/api/auth/login').send({ email: other.email, password: other.password }).expect(200);
    expect((await other.agent.get('/api/upwork/person-cards').expect(200)).body.cards).toEqual([]);
    await other.agent.put(`/api/upwork/person-cards/${made.body.id}`).send({ name: 'Taken' }).expect(404);
    await other.agent.post(`/api/upwork/person-cards/${made.body.id}/contact/find`).send({ service: 'hunter' }).expect(404);
    await other.agent.post('/api/upwork/person-cards/delete').send({ ids: [made.body.id] }).expect(200);
    expect((await user.agent.get('/api/upwork/person-cards').expect(200)).body.cards).toHaveLength(1);

    await user.agent.post('/api/upwork/person-cards/delete').send({ ids: [made.body.id] }).expect(200);
    expect((await user.agent.get('/api/upwork/person-cards').expect(200)).body.cards).toEqual([]);
  });

  it('keeps an email typed by hand; a search without a key says so and spends nothing', async () => {
    const made = await user.agent.post('/api/upwork/person-cards').send({ name: 'Jane Doe', email: 'jane@acme.com' }).expect(201);
    expect(made.body.contact).toMatchObject({ status: 'found', info: { email: 'jane@acme.com', mode: 'manual', sources: ['By hand'] } });

    const started = await findCardContact(user.id, made.body.id, { service: 'hunter' });
    await started.done;
    const card = (await user.agent.get('/api/upwork/person-cards').expect(200)).body.cards[0];
    expect(card.contact).toMatchObject({ status: 'found', message: 'Add your Hunter key on My profile.', info: { email: 'jane@acme.com' } });
    expect(asked).toEqual([]);

    // Edited: a new phone, the email cleared.
    const edited = await user.agent.put(`/api/upwork/person-cards/${made.body.id}`).send({ name: 'Jane Doe', phone: '+1 404 555 0134' }).expect(200);
    expect(edited.body.contact.info).toMatchObject({ email: null, phone: '+1 404 555 0134', emails: [] });
  });

  it('lists the people of the user’s jobs and copies one to a card', async () => {
    const job = await prisma.upworkJob.create({
      data: {
        upworkId: '~01card',
        url: 'https://www.upwork.com/jobs/~01card',
        title: 'Build a landing page',
        clientCity: 'Dallas',
        clientCountry: 'USA',
        people: [
          {
            id: 'p1',
            name: 'Traci Smith',
            title: 'Owner',
            company: 'Dealer Co',
            linkedin: 'https://www.linkedin.com/in/tracismith',
            match: 'strong',
            reason: 'Owner of Dealer Co',
            foundBy: 'ChatGPT',
            right: true,
            addedAt: new Date().toISOString(),
            contact: { status: 'found', info: { name: 'Traci Smith', email: 'traci@dealer.co', sources: ['Prospeo'] } },
          },
        ],
      },
    });
    const link = await prisma.upworkJobUser.create({ data: { userId: user.id, jobId: job.id } });

    const list = (await user.agent.get('/api/upwork/person-cards').expect(200)).body;
    expect(list.fromJobs).toEqual([
      expect.objectContaining({ kind: 'job', jobId: link.id, personId: 'p1', jobTitle: 'Build a landing page', name: 'Traci Smith', location: 'Dallas, USA' }),
    ]);
    expect(list.fromJobs[0].contact).toMatchObject({ status: 'found', info: { email: 'traci@dealer.co' } });

    const copied = await user.agent
      .post('/api/upwork/person-cards')
      .send({ name: 'Traci Smith', company: 'Dealer Co', linkedin: 'https://www.linkedin.com/in/tracismith', from: { jobId: link.id, personId: 'p1' } })
      .expect(201);
    expect(copied.body).toMatchObject({ name: 'Traci Smith', contact: { status: 'found', info: { email: 'traci@dealer.co', sources: ['Prospeo'] } } });

    // In the Trash: its people are not listed.
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { deletedAt: new Date() } });
    expect((await user.agent.get('/api/upwork/person-cards').expect(200)).body.fromJobs).toEqual([]);
  });
});
