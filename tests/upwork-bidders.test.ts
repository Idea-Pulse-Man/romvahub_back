/** Bidder profiles (2026-12-23): each user's own, with several mailboxes, used on jobs and by the CV template. */
import { beforeEach, describe, expect, it } from 'vitest';
import { Document, Packer, Paragraph } from 'docx';
import mammoth from 'mammoth';
import { prisma } from '../src/prisma.js';
import { cvDetailsOf, cvFile, cvQuestion, type CvTemplate } from '../src/upwork/proposal-cv.js';
import { listBidders } from '../src/upwork/bidders.js';
import { keepTemplateVersion } from '../src/resume/store/template-versions.js';
import { signatureFor, signaturesOf } from '../src/upwork/mail-signature.js';
import { createUser, type TestUser } from './helpers.js';

const newUser = async (): Promise<TestUser> => {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  return user;
};

describe('bidder profiles', () => {
  let user: TestUser;
  beforeEach(async () => {
    user = await newUser();
    const box = { userId: user.id, kind: 'browser', provider: 'gmail', secret: '' };
    await prisma.upworkMailbox.createMany({ data: ['a@gmail.com', 'b@gmail.com'].map((address) => ({ ...box, address })) });
  });
  const save = (body: object, status = 200) => user.agent.put('/api/upwork/me/bidders').send(body).expect(status);

  it('keeps several per user with shared mailboxes; a job does not change a saved one; a rename takes the signature along', async () => {
    const jhun = { name: 'Jhun', birth: '1990-04-12', country: 'Philippines', address: '1 Main St', whatsapp: '+63 900 111 2222', rate: '35', mailboxes: ['A@gmail.com', 'b@gmail.com', 'not-mine@x.com'] };
    const first = (await save(jhun)).body.bidders;
    expect(first).toMatchObject([{ name: 'Jhun', rate: '$35/hr', profile: { birth: '1990-04-12', whatsapp: '+63 900 111 2222', mailboxes: ['a@gmail.com', 'b@gmail.com'] } }]);
    expect((await save({ name: 'Maria', mailboxes: ['a@gmail.com'] })).body.bidders.map((one: { name: string }) => one.name)).toEqual(['Jhun', 'Maria']);
    await save({ name: 'jhun' }, 400);
    await save({ name: 'X', birth: '2001-02-30' }, 400);
    await save({ name: 'X', whatsapp: 'call me' }, 400);
    expect((await (await newUser()).agent.get('/api/upwork/me/bidders').expect(200)).body.bidders).toEqual([]);

    const n = Date.now();
    const job = { upworkId: `~04${n}`, url: `https://www.upwork.com/jobs/~04${n}`, title: 'T', description: 'D' };
    const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job] }).expect(200)).body.jobs[0].id as string;
    const seen = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Maria', country: 'Spain', address: null }).expect(200)).body;
    expect(seen.bidders).toMatchObject([{ name: 'Maria', country: null, profile: { mailboxes: ['a@gmail.com'] } }, { name: 'Jhun' }]);
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Jhun', country: 'Japan', address: 'Other' }).expect(200);
    expect((await listBidders(user.id))[0]).toMatchObject({ name: 'Jhun', country: 'Philippines', address: '1 Main St' });

    // WhatsApp (2026-12-29): the job's own, kept when left out; another bidder starts without one.
    const put = async (body: object, status = 200) => (await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ country: null, ...body }).expect(status)).body;
    expect((await put({ name: 'Jhun' })).bidder.whatsapp).toBeNull();
    await put({ name: 'Jhun', whatsapp: 'call me' }, 400);
    expect((await put({ name: 'Jhun', whatsapp: ' +63 999 000 0000 ' })).bidder.whatsapp).toBe('+63 999 000 0000');
    expect((await put({ name: 'Jhun' })).bidder.whatsapp).toBe('+63 999 000 0000');
    expect((await put({ name: 'Typed', whatsapp: '+1 555 000 1111' })).bidders[0]).toMatchObject({ name: 'Typed', whatsapp: '+1 555 000 1111' });
    expect((await put({ name: 'Jhun' })).bidder.whatsapp).toBeNull();
    expect((await put({ name: 'Typed' })).bidders[0].whatsapp).toBe('+1 555 000 1111');
    expect((await put({ name: 'Jhun', whatsapp: '' })).bidder.whatsapp).toBe('');
    expect((await listBidders(user.id))[0]).toMatchObject({ name: 'Jhun', whatsapp: '+63 900 111 2222' });

    await user.agent.put('/api/upwork/me/signature').send({ bidder: 'Jhun', title: 'Developer' }).expect(200);
    await save({ ...jhun, oldName: 'Jhun', name: 'Jhun Cruz' });
    expect((await user.agent.get('/api/upwork/me/mail').expect(200)).body.signatures).toMatchObject([{ bidder: 'Jhun Cruz', title: 'Developer' }]);
    // No title in the signature: the profile's.
    const signatures = signaturesOf([{ bidder: 'Jhun Cruz' }]);
    expect(signatureFor({ signatures, bidders: [{ name: 'jhun cruz', title: 'Web Developer' }] }, 'Jhun Cruz')?.title).toBe('Web Developer');
  });

  it('fills the contact places of a CV template itself, and does not ask the AI for them', async () => {
    await save({ name: 'Jhun', whatsapp: '+63 900 111 2222', email: 'jhun@gmail.com', birth: '1990-04-12' });
    const bytes = await Packer.toBuffer(new Document({ sections: [{ children: ['<Name>', '<Email> | <WhatsApp> | <Date-of-Birth>', '<Summary>'].map((text) => new Paragraph(text)) }] }));
    const sha256 = await keepTemplateVersion({ id: 'cv.docx', bytes });
    const details = cvDetailsOf((await listBidders(user.id))[0]!);
    const question = await cvQuestion({ sha256, bidder: 'Jhun', facts: 'F' } as CvTemplate, { title: 'T', description: 'D', skills: [] }, details);
    expect(question).toContain('["Summary"]');
    expect(question).not.toMatch(/jhun@gmail|900 111|1990/);
    const { content } = await cvFile({ json: '{"Summary":"S."}', sha256, name: 'Jhun', details }, 'docx');
    expect((await mammoth.extractRawText({ buffer: content })).value).toContain('jhun@gmail.com | +63 900 111 2222 | 1990-04-12');
  });
});
