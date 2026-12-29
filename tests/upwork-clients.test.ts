import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { providers, type Turn } from '../src/ai/web-search/index.js';
import { quickFind, startLinkedin } from '../src/upwork/linkedin.service.js';
import { FOUND_BEFORE, NOBODY_BEFORE, relinkRecent } from '../src/upwork/clients.js';
import { spreadAll } from '../src/upwork/client-share.js';
import { EMPTY_CONTACT } from '../src/upwork/contact-text.js';
import { NO_CONTACT, peopleJson, peopleOf, withJobLock } from '../src/upwork/people.js';
import { createUser, keyOn, type TestUser } from './helpers.js';

/** 2026-12-09, the user: "ban the same client posted job again search… just save the client contact info and city and company". */

async function upworkUser(): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  return user;
}

let n = 0;
function job(overrides: Record<string, unknown> = {}) {
  n += 1;
  const id = `~07${String(n).padStart(16, '0')}`;
  return {
    upworkId: id,
    url: `https://www.upwork.com/jobs/${id}`,
    title: 'React developer',
    description: 'We build apps for restaurants.',
    clientName: 'Justin',
    clientCity: 'Atlanta',
    clientCountry: 'United States',
    clientMemberSince: 'Mar 2021',
    clientUpworkId: '1234567890123456789',
    ...overrides,
  };
}

const answer = (people: unknown[], company: Record<string, unknown> | null = { name: 'Tasty Apps', website: 'tastyapps.com' }) =>
  JSON.stringify({
    client_name: 'Justin',
    ...(company ? { company } : {}),
    people,
  });
const JUSTIN = {
  name: 'Justin Reed',
  title: 'CEO',
  role: 'ceo',
  company: 'Tasty Apps',
  location: 'Atlanta',
  linkedin: 'https://www.linkedin.com/in/justin-reed-1a2b',
  match: 'strong',
  reason: 'CEO of the company that posted the job',
  source: 'https://tastyapps.com/about',
};

describe('the Upwork client record', () => {
  let user: TestUser;
  let questions: Turn[][];
  let replies: string[];

  beforeEach(async () => {
    questions = [];
    replies = [];
    providers.chatgpt = {
      ask: async (_key, turns) => {
        questions.push(turns);
        return replies.shift() ?? answer([], null);
      },
      check: async () => ({}),
    };
    user = await upworkUser();
    await prisma.userServiceKey.create({ data: { userId: user.id, service: 'openai', keyEncrypted: encryptSecret('sk-test-1234'), last4: '1234' } });
    await keyOn(user.id, 'chatgpt', ['quickFind', 'findPeople', 'contactAi']);
  });
  afterEach(() => {
    delete providers.chatgpt;
    vi.restoreAllMocks();
  });

  const save = async (data: Record<string, unknown> = {}) => {
    const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job(data)] }).expect(200)).body.jobs[0].id as string;
    return { id, jobId: (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId };
  };
  const view = async (id: string) => (await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body;
  const find = async (jobId: string, input = {}) => (await startLinkedin(user.id, jobId, { ai: 'chatgpt', via: 'api', ...input })).done;
  const question = async (data: Record<string, unknown>) =>
    (await user.agent.post('/api/upwork/quick-find/question').send({ job: job(data) }).expect(200)).body;

  it('a new job of the same client gets the people, company and city found before, and no AI is asked again', async () => {
    replies.push(answer([JUSTIN]));
    const first = await save();
    await find(first.jobId);
    expect(questions).toHaveLength(1);
    const client = await prisma.upworkClient.findUniqueOrThrow({ where: { upworkId: '1234567890123456789' } });
    expect(client).toMatchObject({ name: 'Justin', company: 'Tasty Apps', city: 'Atlanta', country: 'United States', peopleStatus: 'found' });

    // Their next job names nobody and no place: Upwork's id of the account is enough.
    expect(await question({ clientName: null, clientCity: null })).toMatchObject({ ask: null, why: 'known' });
    const second = await save({ clientName: null, clientCity: null, description: 'Another app.' });
    const seen = await view(second.id);
    expect(seen.client).toMatchObject({ name: 'Justin', city: 'Atlanta', company: 'Tasty Apps' });
    expect(seen.linkedin).toMatchObject({ status: 'found', message: FOUND_BEFORE });
    expect(seen.people).toEqual([expect.objectContaining({ name: 'Justin Reed', linkedin: 'https://www.linkedin.com/in/justin-reed-1a2b' })]);

    // The quick find after the save and a Find people without "again": nothing asked.
    await (await quickFind(user.id, second.jobId)).done;
    await find(second.jobId);
    expect(questions).toHaveLength(1);
    // "Search again", clicked: asked.
    replies.push(answer([JUSTIN]));
    await find(second.jobId, { again: true });
    expect(questions).toHaveLength(2);
  });

  it('nobody found: the next job is not searched either, and its quick-find question says so', async () => {
    const first = await save({ clientName: null, clientNames: [] });
    await find(first.jobId);
    expect(questions).toHaveLength(1);
    expect(await prisma.upworkClient.findUniqueOrThrow({ where: { upworkId: '1234567890123456789' } })).toMatchObject({ peopleStatus: 'not_found' });

    expect(await question({ clientName: null })).toMatchObject({ ask: null, why: 'nobody' });
    const second = await save({ clientName: null, clientNames: [] });
    await (await quickFind(user.id, second.jobId)).done;
    expect((await view(second.id)).linkedin).toMatchObject({ status: 'not_found', message: NOBODY_BEFORE });
    expect(questions).toHaveLength(1);
  });

  it('a watched job skipped for "found nothing" (never saved) notes the client', async () => {
    // PLAN.md §3 A.2: only a job this user asked romva about counts.
    const skipped = job({ clientUpworkId: '999', clientName: null });
    await user.agent.post('/api/upwork/quick-find/nobody').send({ job: skipped, site: 'gemini' }).expect(200, { noted: false });
    await user.agent.post('/api/upwork/quick-find/question').send({ job: skipped }).expect(200);
    await user.agent.post('/api/upwork/quick-find/nobody').send({ job: skipped, site: 'gemini' }).expect(200, { noted: true });
    expect(await question({ clientUpworkId: '999', clientName: null })).toMatchObject({ ask: null, why: 'nobody' });
    // No Upwork id and no key: nothing to know them by.
    const none = await user.agent
      .post('/api/upwork/quick-find/nobody')
      .send({ job: job({ clientUpworkId: null, clientName: null, clientCity: null, clientCountry: null, clientMemberSince: null }), site: 'gemini' })
      .expect(200);
    expect(none.body).toEqual({ noted: false });
  });

  it('is kept when the client’s jobs are deleted', async () => {
    replies.push(answer([JUSTIN]));
    const first = await save();
    await find(first.jobId);
    await prisma.upworkJob.deleteMany({});
    const again = await save({ description: 'A third app.' });
    expect((await view(again.id)).people).toEqual([expect.objectContaining({ name: 'Justin Reed' })]);
    expect(questions).toHaveLength(1);
  });

  it('another Upwork account with the same name, place and join date is another client', async () => {
    replies.push(answer([JUSTIN]));
    const first = await save();
    await find(first.jobId);
    expect(await question({ clientUpworkId: '555', description: 'Other' })).not.toMatchObject({ why: 'known' });
    const other = await save({ clientUpworkId: '555', description: 'Other' });
    expect((await view(other.id)).linkedin.status).not.toBe('found');
    expect(await prisma.upworkClient.count()).toBe(2);
  });

  it('jobs without Upwork’s id (an older betaU) are matched by the client key', async () => {
    replies.push(answer([JUSTIN]));
    const first = await save({ clientUpworkId: null });
    await find(first.jobId);
    const second = await save({ clientUpworkId: null, description: 'Another one' });
    expect((await view(second.id)).linkedin).toMatchObject({ status: 'found', message: FOUND_BEFORE });
  });

  it('a contact typed in by hand goes to the client’s next jobs; one saved earlier gets the find when it comes', async () => {
    const first = await save();
    const earlier = await save({ description: 'Saved before anything was found.' });
    await user.agent.put(`/api/upwork/jobs/${first.id}/contact`).send({ companyEmail: 'hello@tastyapps.com', website: 'https://tastyapps.com' }).expect(200);
    const next = await save({ description: 'Saved after.' });
    expect((await view(next.id)).contact).toMatchObject({ status: 'found', info: expect.objectContaining({ companyEmail: 'hello@tastyapps.com' }) });
    expect((await view(earlier.id)).contact).toMatchObject({ status: 'found', info: expect.objectContaining({ companyEmail: 'hello@tastyapps.com' }) });

    // Find people on the first job: the earlier job, never searched, gets the people too.
    replies.push(answer([JUSTIN]));
    await find(first.jobId);
    expect((await view(earlier.id)).linkedin).toMatchObject({ status: 'found', message: FOUND_BEFORE });
  });

  it('2026-12-29 "Alper": an email found on one job later is on the client’s other jobs too; typed wins, emptied and removed stay so', async () => {
    replies.push(answer([JUSTIN]));
    const first = await save();
    const second = await save({ description: 'The same in Italian.' });
    await find(first.jobId);
    const third = await save({ description: 'The same in Russian.' });
    const card = async (one: { id: string }) => (await view(one.id)).people[0];
    const type = async (one: { id: string }, email: string | null) =>
      user.agent.put(`/api/upwork/jobs/${one.id}/people/${(await card(one)).id}/contact`).send({ title: null, email, phone: null, linkedin: null }).expect(200);
    // As a contact search writes it on one job.
    await withJobLock(second.jobId, async (tx, row) => {
      const people = peopleOf(row.people);
      people[0]!.contact = { status: 'found', message: null, at: new Date().toISOString(), by: 'prospeo', info: { ...EMPTY_CONTACT, email: 'justin@tastyapps.com', emails: ['justin@tastyapps.com'], sources: ['Prospeo'] } };
      await tx.upworkJob.update({ where: { id: row.id }, data: { people: peopleJson(people) } });
    });
    for (const one of [first, second, third]) expect((await view(one.id)).reach).toMatchObject({ email: 'justin@tastyapps.com', linkedin: JUSTIN.linkedin });
    // Kept on one job only, from before: mended at the start.
    await prisma.upworkJob.update({ where: { id: third.jobId }, data: { people: peopleJson(peopleOf((await prisma.upworkJob.findUniqueOrThrow({ where: { id: third.jobId } })).people).map((p) => ({ ...p, contact: NO_CONTACT }))) } });
    expect((await view(third.id)).reach.email).toBeNull();
    expect(await spreadAll()).toBeGreaterThan(0);
    expect((await view(third.id)).reach.email).toBe('justin@tastyapps.com');
    expect(await spreadAll()).toBe(0);

    await type(first, 'jr@tastyapps.com');
    expect((await view(third.id)).reach.email).toBe('jr@tastyapps.com');
    await type(first, null);
    await spreadAll();
    expect((await view(first.id)).reach.email).toBeNull();
    await user.agent.delete(`/api/upwork/jobs/${second.id}/people/${(await card(second)).id}`).expect(200);
    await spreadAll();
    expect((await view(second.id)).people.map((p: { name: string }) => p.name)).not.toContain('Justin Reed');
  });

  it('2026-12-29: the list shows the email the main person’s card shows, also one kept on the job’s contact, or as the company’s', async () => {
    replies.push(answer([JUSTIN]));
    const first = await save();
    await find(first.jobId);
    const second = await save({ description: 'The same in Italian.' });
    const contact = { ...EMPTY_CONTACT, name: 'Justin Reed', email: 'justin@tastyapps.com', emails: ['justin@tastyapps.com'], companyEmail: 'justin@tastyapps.com', sources: ['Website'] } as unknown as Prisma.InputJsonObject;
    await prisma.upworkJob.update({ where: { id: second.jobId }, data: { contactStatus: 'failed', contactMessage: 'Prospeo did not answer.' } });
    await prisma.upworkJob.update({ where: { id: first.jobId }, data: { contactStatus: 'found', contact } });
    await spreadAll();
    const list = (await user.agent.get('/api/upwork/jobs').expect(200)).body.items as Array<{ id: string; reach: { email: string | null } }>;
    expect(list.find((one) => one.id === second.id)!.reach.email).toBe('justin@tastyapps.com');
    expect(await view(second.id)).toMatchObject({ people: [{ contact: { info: { email: 'justin@tastyapps.com' } } }], contact: { status: 'failed' } });
    // Back onto the first job's own card, then nothing more.
    await spreadAll();
    expect(await spreadAll()).toBe(0);
  });

  it('2026-12-15: a job with no city, join date or Upwork id is known by the full name and country; one searched before takes the people', async () => {
    const belinda = { clientUpworkId: null, clientName: 'Belinda Bodmer', clientCity: null, clientMemberSince: null, clientCountry: 'Switzerland' };
    const lonely = await save({ ...belinda, description: 'Wrap a web app with Capacitor.' });
    await find(lonely.jobId);
    expect((await view(lonely.id)).linkedin.status).toBe('not_found');
    replies.push(answer([{ ...JUSTIN, name: 'Belinda Bodmer', linkedin: 'https://www.linkedin.com/in/belinda-bodmer' }]));
    const first = await save({ ...belinda, description: 'Another app.' });
    await find(first.jobId, { again: true });
    // The job searched first (nobody) now has her too, and her next job asks nothing.
    expect((await view(lonely.id)).people).toEqual([expect.objectContaining({ name: 'Belinda Bodmer' })]);
    expect(await question({ ...belinda, description: 'A third app.' })).toMatchObject({ ask: null, why: 'known' });
  });

  it('2026-12-17 "Sameem": no name or city, the same spent, hours and reviews; the job whose AI timed out gets the other job’s find', async () => {
    const sameem = { clientUpworkId: null, clientName: null, clientCity: null, clientCountry: 'United States', clientMemberSince: 'Jun 2024', clientSpent: 8012, clientHours: 129, clientReviews: 10 };
    const extra = (quick: Record<string, unknown>) => ({ context: null, quickFind: { site: 'gemini' as const, ...quick } });
    const voice = await save({ ...sameem, title: 'Voice AI & SMS Developer', description: 'Voice AI for sales calls.' });
    await (await quickFind(user.id, voice.jobId, extra({ failed: 'Gemini did not answer in 5 minutes.' }))).done;
    expect((await view(voice.id)).linkedin.status).toBe('failed');
    const portal = await save({ ...sameem, title: 'Full-Stack AI Developer', description: 'Client portals.', clientSpent: 8040 });
    await (await quickFind(user.id, portal.jobId, extra({ answer: answer([JUSTIN]) }))).done;
    expect((await view(portal.id)).linkedin.status).toBe('found');
    expect((await view(voice.id)).linkedin).toMatchObject({ status: 'found', message: FOUND_BEFORE });
  });

  it('2026-12-22 "Hayley": one company on all the client’s jobs, whatever a post’s text says; one typed on a Client card goes to them all', async () => {
    const companies = async (...jobs: Array<{ id: string }>) => Promise.all(jobs.map(async ({ id }) => (await view(id)).client.company));
    const first = await save({ description: 'Company: Automatic Gates' });
    const second = await save({ description: 'Company: Gate Drawings' });
    const third = await save({ description: 'Company: CAD' });
    expect(await companies(first, second, third)).toEqual(['Automatic Gates', 'Automatic Gates', 'Automatic Gates']);

    const card = { name: 'Justin', city: 'Atlanta', country: 'United States' };
    await user.agent.put(`/api/upwork/jobs/${second.id}/client`).send({ ...card, company: 'AGAD', website: 'agad.com.au' }).expect(200);
    const next = await save({ description: 'Company: Gate Drawings' });
    expect(await companies(first, second, third, next)).toEqual(['AGAD', 'AGAD', 'AGAD', 'AGAD']);
    expect((await view(first.id)).client.website).toBe('agad.com.au');
  });

  it('2026-12-22: a pair saved before the fix ("CAD" on the client too) is put right by the start-up relink', async () => {
    const first = await save({ description: 'Company: Automatic Gates' });
    const second = await save({ description: 'Another post.' });
    await prisma.upworkJob.update({ where: { id: second.jobId }, data: { clientCompany: 'CAD', rulesFacts: { clientCompany: 'CAD' } } });
    await prisma.upworkClient.updateMany({ data: { company: 'CAD' } });
    await relinkRecent();
    for (const { id } of [first, second]) expect((await view(id)).client.company).toBe('Automatic Gates');
  });

  it('2026-12-23 "First Call Racing LLC": a company removed on the Client card is gone, and no search or next job brings it back', async () => {
    const card = { name: 'Justin', website: null, city: 'Atlanta', country: 'United States' };
    replies.push(answer([JUSTIN]), answer([JUSTIN]), answer([], { name: 'Bistro Works', website: 'bistroworks.com' }));
    const first = await save();
    await find(first.jobId);
    expect((await view(first.id)).client.company).toBe('Tasty Apps');

    const saved = (await user.agent.put(`/api/upwork/jobs/${first.id}/client`).send({ ...card, company: null }).expect(200)).body;
    expect(saved.client).toMatchObject({ company: null, website: null });
    // The AI is told, and its same answer is not taken.
    await find(first.jobId, { again: true });
    expect(questions[1]![0]!.text).toContain('not_the_company');
    expect((await view(first.id)).client.company).toBeNull();
    const next = await save({ description: 'Company: Tasty Apps' });
    expect((await view(next.id)).client.company).toBeNull();

    // Another company is taken; the removed one typed again is the user's word.
    await find(first.jobId, { again: true });
    expect((await view(first.id)).client.company).toBe('Bistro Works');
    await user.agent.put(`/api/upwork/jobs/${first.id}/client`).send({ ...card, company: 'Tasty Apps' }).expect(200);
    for (const { id } of [first, next]) expect((await view(id)).client.company).toBe('Tasty Apps');
  });
});
