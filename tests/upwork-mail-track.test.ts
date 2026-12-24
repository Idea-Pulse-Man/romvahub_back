/** PLAN.md §16: Upwork → Mail → Tracking, the emails romva sent and everyone they went to. */
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { createUser, type TestUser } from './helpers.js';

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);

describe('PLAN.md §16: tracking', () => {
  let user: TestUser;
  let jobId: string;

  beforeEach(async () => {
    user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
    const box = await prisma.upworkMailbox.create({ data: { userId: user.id, kind: 'browser', provider: 'gmail', address: 'alex@gmail.com', secret: '' } });
    const job = await prisma.upworkJob.create({
      data: { upworkId: '~01track', url: 'https://www.upwork.com/jobs/~01track', title: 'Python backend', clientCompany: 'Acme', contact: { name: 'Danny Ross', email: 'danny@acme.com' } },
    });
    jobId = (await prisma.upworkJobUser.create({ data: { userId: user.id, jobId: job.id, autoFollowState: 'waiting', autoFollowAt: ago(-24) } })).id;
    const sent = { fromAddress: 'alex@gmail.com', mailboxId: box.id };
    await prisma.upworkMailSent.createMany({
      data: [
        { ...sent, jobUserId: jobId, toAddress: 'danny@acme.com, info@acme.com', subject: 'Your backend', sentAt: ago(48) },
        { ...sent, jobUserId: jobId, toAddress: 'danny@acme.com', subject: 'Re: Your backend', kind: 'followup', sentAt: ago(1) },
        { ...sent, toAddress: 'gone@old.com', subject: 'Hello', kind: 'reply', sentAt: ago(30) },
      ],
    });
    await prisma.upworkMailQueue.create({ data: { userId: user.id, mailboxId: box.id, toEmail: 'sophia@new.com', toName: 'Sophia Lee', subject: 'Intro', html: '', text: '' } });
    const mark = { userId: user.id, mailbox: 'alex@gmail.com', via: 'betam' };
    await prisma.upworkMailMark.createMany({
      data: [
        { ...mark, key: 'a', email: 'danny@acme.com', kind: 'replied', jobUserId: jobId, at: ago(24) },
        { ...mark, key: 'b', email: 'gone@old.com', kind: 'bounced', at: ago(29) },
      ],
    });
  });

  const get = async (path: string, query: Record<string, string> = {}, who = user) => (await who.agent.get(`/api/upwork/mail/track/${path}`).query(query).expect(200)).body;

  it('says what came of each email; an answer counts only for the emails before it', async () => {
    const all = await get('mails');
    expect(all.mails.map((mail: { subject: string; kind: string; status: string }) => `${mail.kind} ${mail.status}: ${mail.subject}`)).toEqual([
      'email waiting: Intro',
      'followup sent: Re: Your backend',
      'reply bounced: Hello',
      'proposal replied: Your backend',
    ]);
    expect(all).toMatchObject({ total: 4, froms: ['alex@gmail.com'], counts: { all: 4, waiting: 1, sent: 1, replied: 1, bounced: 1, unsubscribed: 0, failed: 0 } });
    expect(all.mails[3]).toMatchObject({ to: [{ email: 'danny@acme.com', name: 'Danny Ross', status: 'replied' }, { email: 'info@acme.com', status: 'sent' }], job: { id: jobId } });
    const some = await get('mails', { q: 'danny ross', kind: 'proposal', days: '7' });
    expect(some.mails.map((mail: { subject: string }) => mail.subject)).toEqual(['Your backend']);
  });

  it('has one line per person, and their history; nothing of another user', async () => {
    const { contacts, counts } = await get('contacts');
    expect(contacts.map((one: { email: string; status: string; sent: number }) => `${one.email} ${one.status} ${one.sent}`)).toEqual([
      'sophia@new.com waiting 0',
      'danny@acme.com replied 2',
      'gone@old.com bounced 1',
      'info@acme.com sent 1',
    ]);
    expect(contacts[1]).toMatchObject({ name: 'Danny Ross', company: 'Acme', jobs: [{ title: 'Python backend' }], lastSubject: 'Re: Your backend', followUpAt: expect.any(String) });
    expect(counts.all).toBe(4);
    const person = await get('person', { email: 'Danny@acme.com' });
    expect([person.mails.length, person.marks.length, person.banned, person.links.jobs.length]).toEqual([2, 1, null, 1]);
    expect((await get('person', { email: 'gone@old.com' })).banned).toBe('bounced');

    const other = await createUser();
    await prisma.user.update({ where: { id: other.id }, data: { upworkRole: 'ADMIN' } });
    await other.agent.post('/api/auth/login').send({ email: other.email, password: other.password }).expect(200);
    expect((await get('mails', {}, other)).total).toBe(0);
    await other.agent.get('/api/upwork/mail/track/person').query({ email: 'danny@acme.com' }).expect(404);
  });
});
