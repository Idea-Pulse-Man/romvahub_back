import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { growth } from '../src/upwork/client-match.js';
import { createUser, type TestUser } from './helpers.js';

/** 2026-12-23, the user: "client can spend money daily, so grow the spend and reviews… user can select without AI search". */

const REVIEW = 'Ryan explained the booking system clearly and always paid the milestones on the same day.';
const PEOPLE = [
  { id: 'p1', name: 'Ryan Hale', title: 'Owner', role: 'owner', company: 'Paws & Play', linkedin: 'https://www.linkedin.com/in/ryan-hale-77', match: 'strong', reason: 'Owner', foundBy: 'ChatGPT', contact: { status: 'none' } },
];
const RYAN = {
  clientName: 'Ryan',
  clientCity: 'Tyldesley',
  clientCountry: 'United Kingdom',
  clientMemberSince: 'Jul 2017',
  clientSpent: 48_000,
  clientReviews: 61,
  clientHires: 84,
  clientJobsPosted: 158,
  clientHours: 1_900,
};
const GREW = { ...RYAN, clientSpent: 55_751, clientReviews: 67, clientHires: 90, clientJobsPosted: 168, clientHours: 2_080 };

let n = 0;
describe('Find same client', () => {
  let user: TestUser;
  beforeEach(async () => {
    user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  });
  /** A job as it stands in the database, its client not known again by any key. */
  const add = async (data: Record<string, unknown>) => {
    n += 1;
    const upworkId = `~09${String(n).padStart(16, '0')}`;
    const job = await prisma.upworkJob.create({ data: { upworkId, url: `https://www.upwork.com/jobs/${upworkId}`, title: `Job ${n}`, ...data } });
    const link = await prisma.upworkJobUser.create({ data: { userId: user.id, jobId: job.id } });
    return { id: link.id, jobId: job.id };
  };
  const matches = async (id: string) => (await user.agent.get(`/api/upwork/jobs/${id}/client-matches`).expect(200)).body;

  it('numbers that only grew fit; one up and another down do not', () => {
    const of = (clientSpent: number, clientReviews: number) => ({ clientSpent, clientReviews, clientHires: null, clientJobsPosted: null, clientHours: null });
    expect(growth(of(55_751, 67), of(48_000, 61))).toBe('close');
    expect(growth(of(56_000, 67), of(55_751, 67))).toBe('close');
    expect(growth(of(55_751, 67), of(9_000, 12))).toBe('grown');
    expect(growth(of(55_751, 40), of(48_000, 61))).toBe('no');
  });

  it('finds the client whose numbers grew, by LinkedIn alone too, and puts the picked person on the job', async () => {
    const theirs = await prisma.upworkClient.create({ data: { name: 'Ryan', country: 'United Kingdom', people: PEOPLE, peopleStatus: 'found' } });
    const old = await add({ ...RYAN, clientName: null, clientId: theirs.id, people: PEOPLE, linkedinStatus: 'found', freelancerReviewText: `Booking site · Mar 2026 - Apr 2026\nFrom Ana\n${REVIEW}` });
    // Another account: the same place and month, but fewer reviews with more spent; and another join month.
    await add({ ...RYAN, clientName: null, clientSpent: 90_000, clientReviews: 12, people: PEOPLE, linkedinStatus: 'found' });
    await add({ ...RYAN, clientMemberSince: 'Jan 2020', people: PEOPLE, linkedinStatus: 'found' });
    const mine = { id: 'own', name: 'Ryan', role: 'poster', match: 'strong', reason: 'Posted this job', foundBy: 'Job page', contact: { status: 'finding', at: new Date().toISOString(), by: 'chatgpt:api' } };
    const now = await add({ ...GREW, people: [mine], linkedinStatus: 'found', clientHistory: `Client's recent history\nBooking site\nMar 2026 - Apr 2026\n${REVIEW}\nTo freelancer: Ana` });

    const seen = await matches(now.id);
    expect(seen.matches).toHaveLength(1);
    expect(seen.matches[0]).toMatchObject({ id: theirs.id, strength: 'sure', sharedCount: 2, client: { spent: 48_000, reviews: 61 }, jobs: [{ id: old.id }] });
    expect(seen.matches[0].people).toEqual([expect.objectContaining({ name: 'Ryan Hale', linkedin: PEOPLE[0]!.linkedin })]);

    const body = { matchId: theirs.id, personIds: [seen.matches[0].people[0].id] };
    const job = (await user.agent.post(`/api/upwork/jobs/${now.id}/client-matches/use`).send(body).expect(200)).body;
    // The poster's own card has it all now, and its running search ended.
    expect(job.people).toEqual([expect.objectContaining({ name: 'Ryan Hale', role: 'poster', linkedin: PEOPLE[0]!.linkedin, contact: expect.objectContaining({ status: 'found' }) })]);
    expect((await prisma.upworkJob.findUniqueOrThrow({ where: { id: now.jobId } })).clientId).toBe(theirs.id);
    expect((await matches(now.id)).matches).toEqual([]);
  });

  it('a restricted user is not shown what others found', async () => {
    await add({ ...RYAN, people: PEOPLE, linkedinStatus: 'found' });
    const now = await add(GREW);
    expect((await matches(now.id)).matches).toHaveLength(1);
    await prisma.user.update({ where: { id: user.id }, data: { upworkRestricted: true } });
    expect(await matches(now.id)).toMatchObject({ matches: [], message: expect.stringContaining('own searches') });
  });
});
