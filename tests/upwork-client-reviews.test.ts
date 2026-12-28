import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { backfillReviews } from '../src/upwork/client-reviews.js';
import { joinClients } from '../src/upwork/clients.js';
import { contactQuestion, linkedinQuestion, type JobFacts } from '../src/upwork/questions.js';
import { pastJobsFromHistory, withoutClientsReviews } from '../src/upwork/reviews.js';
import { createUser, type TestUser } from './helpers.js';

/** 2026-12-24, the user: "implement get and save review", both sides marked apart, a copy button for each. */

const PAGE = `Client's recent history (2)
App setup
Rating is 5 out of 5.
5.0 Working with Dana was a pleasure.
To freelancer: Ivo M.
Rating is 4 out of 5.
4.0 Ivo was careful, a bit slow.
Jun 2024 - May 2025
Billed: $554.24
Logo for a bakery
No feedback given
To freelancer: Tom R. 5.0 Lovely logo, thanks Tom.
Feb 2024 - Mar 2024
Billed: $90.00`;
const DATA = `Client's recent history
Theme tweak
Mar 2025 - Apr 2025
Thanks Dana, great to work with!
To freelancer: Sam K.
Sam was quick and careful.
Logo
May 2024
No feedback given
To freelancer: Lea P.
Banner
Apr 2024
Dana knows what she wants.
To freelancer: Max O.`;
const PAST = [
  { title: 'Theme tweak', dates: 'Mar 2025 - Apr 2025', freelancer: 'Sam K.', byFreelancer: { rating: 5, review: 'Thanks Dana, great to work with!' }, byClient: { rating: 4.5, review: 'Sam was quick and careful.' } },
  { title: 'Data entry', dates: 'Jan 2024 - Feb 2024', freelancer: 'Kim T.', byFreelancer: null, byClient: { rating: 2, review: null } },
];

describe('the reviews in a kept history', () => {
  it('both sides of each past job, from the page and from Upwork’s data', () => {
    expect(pastJobsFromHistory(PAGE)).toEqual([
      { title: 'App setup', dates: 'Jun 2024 - May 2025', freelancer: 'Ivo M.', byFreelancer: { rating: 5, review: 'Working with Dana was a pleasure.' }, byClient: { rating: 4, review: 'Ivo was careful, a bit slow.' } },
      { title: 'Logo for a bakery', dates: 'Feb 2024 - Mar 2024', freelancer: 'Tom R.', byFreelancer: null, byClient: { rating: 5, review: 'Lovely logo, thanks Tom.' } },
    ]);
    expect(pastJobsFromHistory(DATA)).toEqual([
      { title: 'Theme tweak', dates: 'Mar 2025 - Apr 2025', freelancer: 'Sam K.', byFreelancer: { rating: null, review: 'Thanks Dana, great to work with!' }, byClient: { rating: null, review: 'Sam was quick and careful.' } },
      { title: 'Banner', dates: 'Apr 2024', freelancer: 'Max O.', byFreelancer: { rating: null, review: 'Dana knows what she wants.' }, byClient: null },
    ]);
  });

  it('a contact question never has the client’s reviews of freelancers', () => {
    const job = { title: 'React app', description: 'An app.', name: null, city: null, country: null, company: null, website: null } as JobFacts;
    for (const reviews of [PAGE, DATA]) {
      for (const question of [linkedinQuestion({ ...job, reviews }), contactQuestion({ ...job, reviews }, null)]) {
        expect(question).toContain('Dana');
        expect(question).not.toMatch(/Ivo|Tom R|Sam |quick and careful|Lovely logo/);
      }
    }
    expect(withoutClientsReviews(DATA)).toContain('Logo\nMay 2024');
  });
});

describe('the client’s reviews on romva', () => {
  let user: TestUser;
  let n = 0;
  beforeEach(async () => {
    user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  });
  const save = async (over: Record<string, unknown> = {}) => {
    n += 1;
    const upworkId = `~05${String(n).padStart(16, '0')}`;
    const job = { upworkId, url: `https://www.upwork.com/jobs/${upworkId}`, title: 'React app', description: 'An app.', clientUpworkId: '777', clientCountry: 'Canada', ...over };
    const { id } = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job] }).expect(200)).body.jobs[0];
    return prisma.upworkJobUser.findUniqueOrThrow({ where: { id }, include: { job: true } });
  };
  const view = async (id: string) => (await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body;

  it('each kept once, whatever job shows it; both copy buttons have the client’s reviews of all their jobs', async () => {
    const first = await save({ context: { pastJobs: PAST } });
    // The next job shows one more; an unreadable list never stops a save.
    await save({ context: { pastJobs: [{ ...PAST[0], title: 'App setup', freelancer: 'Ivo M.', dates: 'May 2025 - Jun 2025' }, ...PAST] } });
    await save({ context: { pastJobs: 'no list' } });
    const rows = await prisma.upworkClientReview.findMany({ where: { clientId: first.job.clientId! } });
    expect(rows).toHaveLength(5);
    // Stars without words are kept, not copied.
    expect(rows.find((row) => row.freelancer === 'Kim T.')).toMatchObject({ side: 'client', rating: 2, text: '' });
    const seen = await view(first.id);
    expect(seen.reviewText).toMatch(/^Freelancers’ reviews of the client \(2\)\n\nApp setup · May 2025 - Jun 2025\nFrom Ivo M\. · Rating 5 of 5\nThanks Dana/);
    expect(seen.reviewText).not.toContain('quick and careful');
    expect(seen.clientsReviewText).toMatch(/^The client’s reviews of freelancers \(2\)\n\nApp setup · May 2025 - Jun 2025\nTo Ivo M\. · Rating 4\.5 of 5\nSam was quick/);
    expect(seen.clientsReviewText).not.toContain('Thanks Dana');
  });

  it('jobs saved before: their kept texts are read once at the start; two clients made one keep each review once', async () => {
    const old = await save({ context: { reviews: DATA } });
    await prisma.upworkClientReview.deleteMany();
    expect(await backfillReviews()).toBe(1);
    expect(await prisma.upworkClientReview.count({ where: { clientId: old.job.clientId! } })).toBe(3);

    const other = await save({ clientUpworkId: null, clientName: 'Dana', clientCompany: 'Oak Bakery', context: { history: PAGE, pastJobs: PAST } });
    expect(other.job.clientId).not.toBe(old.job.clientId);
    await joinClients(other.jobId, old.job.clientId!);
    // Theme tweak's two were on both.
    const rows = await prisma.upworkClientReview.findMany();
    expect(new Set(rows.map((row) => row.clientId))).toEqual(new Set([old.job.clientId]));
    expect(rows.map((row) => `${row.side}: ${row.title}`).sort()).toEqual([
      'client: App setup', 'client: Data entry', 'client: Logo for a bakery', 'client: Theme tweak',
      'freelancer: App setup', 'freelancer: Banner', 'freelancer: Theme tweak',
    ]);
  });
});
