/** The CV with a proposal (2026-12-23): the bidder's Word template and facts, the AI's JSON, the file, the email. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import mammoth from 'mammoth';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { providers, type Turn } from '../src/ai/web-search/index.js';
import { exampleTemplate } from '../src/upwork/proposal-cv.js';
import { sendDue } from '../src/upwork/mail-compose.js';
import { mailSenders, type OutgoingMail } from '../src/upwork/upwork-mailboxes.js';
import { createUser, keyOn, type TestUser } from './helpers.js';

const CV = {
  Summary: 'Sitecore developer who upgrades MVC sites.',
  'Skill-Group-1': 'Sitecore',
  'Skills-1': 'Sitecore MVC, Helix',
  'Role-Title-1': 'Sitecore Developer',
  'Role-Bullet-1-1': 'Upgraded a Sitecore 9 site to 10.',
};
const answerOf = (json: object) => `===BEGIN===\n\`\`\`json\n${JSON.stringify(json)}\n\`\`\`\n===END===`;

describe('the CV with a proposal', () => {
  let user: TestUser;
  let id: string;
  let sent: OutgoingMail[];
  let asked: Turn[][];
  let answers: string[];
  const original = { ...mailSenders };

  beforeEach(async () => {
    user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await prisma.upworkUserSettings.create({ data: { userId: user.id, proposalDefaults: true } });
    await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
    sent = [];
    asked = [];
    answers = [];
    mailSenders.smtpCheck = async () => undefined;
    mailSenders.smtp = async (_login, mail) => {
      sent.push(mail);
      return { messageId: '<m1@test>' };
    };
    providers.chatgpt = {
      ask: async (_key, turns) => {
        asked.push(structuredClone(turns));
        return answers.shift() ?? answerOf(CV);
      },
      check: async () => ({}),
    };
    const n = Date.now();
    const job = { upworkId: `~03${n}`, url: `https://www.upwork.com/jobs/~03${n}`, title: 'Senior Sitecore Developer', description: 'Sitecore MVC upgrades.', clientName: 'Justin' };
    id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job] }).expect(200)).body.jobs[0].id as string;
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Justin', email: 'justin@acme.com' }).expect(200);
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Acian', country: 'Philippines' }).expect(200);
  });
  afterEach(() => {
    Object.assign(mailSenders, original);
    delete providers.chatgpt;
  });

  const url = (path = '') => `/api/upwork/jobs/${id}/proposal${path}`;
  const upload = async (facts: string) => user.agent.post(url('/cv/template')).field('facts', facts).attach('template', await exampleTemplate(), 'My CV.docx');
  const withKey = async () => {
    await prisma.userServiceKey.create({ data: { userId: user.id, service: 'openai', keyEncrypted: encryptSecret('sk-test-1'), last4: 'st-1' } });
    await keyOn(user.id, 'chatgpt', ['proposal2', 'proposal3', 'proposal4', 'proposalCv']);
  };
  const cvNow = async () => (await user.agent.get(url()).expect(200)).body.cv;
  const ended = async () => {
    for (let i = 0; i < 100; i += 1) {
      const cv = await cvNow();
      if (!['waiting', 'working'].includes(cv.status)) return cv;
      await new Promise((ok) => setTimeout(ok, 50));
    }
    throw new Error('The CV did not end.');
  };

  it('refuses a file with no places and a CV with placeholders; makes, downloads and emails a good one', async () => {
    await withKey();
    const { Document, Packer, Paragraph } = await import('docx');
    const plain = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('My CV')] }] }));
    const refused = await user.agent.post(url('/cv/template')).field('facts', 'x').attach('template', plain, 'plain.docx').expect(400);
    expect(refused.body.error.message).toContain('no places to fill');
    await user.agent.post(url('/cv/generate')).send({}).expect(400);

    expect((await upload('Acian, Sitecore developer. 5 years of Sitecore MVC.')).status).toBe(200);
    // Twice a placeholder: asked once more with why, then failed: nothing made up, nothing half done.
    const draft = answerOf({ ...CV, Summary: 'Developer with [Verified years].' });
    answers = [draft, draft];
    await user.agent.post(url('/cv/generate')).send({}).expect(200);
    const bad = await ended();
    expect(bad).toMatchObject({ status: 'failed', made: false });
    expect(bad.message).toContain('[Verified years]');
    expect(asked[0]![0]!.text).toContain('5 years of Sitecore MVC.');
    expect(asked[1]!.at(-1)!.text).toContain('[Verified years]');

    await user.agent.post(url('/cv/generate')).send({}).expect(200);
    expect(await ended()).toMatchObject({ status: 'done', made: true, outOfDate: false, fileName: 'Acian CV.pdf' });
    const docx = await user.agent.get(url('/cv/file?format=docx')).buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (part: Buffer) => parts.push(part));
      res.on('end', () => done(null, Buffer.concat(parts)));
    });
    const text = (await mammoth.extractRawText({ buffer: docx.body as Buffer })).value;
    expect(text).toContain('Acian');
    expect(text).toContain('Upgraded a Sitecore 9 site to 10.');
    expect(text).not.toMatch(/<[^>]+>/);

    // Ticked: the email carries it as a PDF; from a browser mailbox it is refused.
    await user.agent.put(url('/2')).send({ text: 'Hi Justin,\n\nI can do it.\n\nBest Regards', subject: 'Sitecore upgrades' }).expect(200);
    await user.agent.put(url('/cv')).send({ on: true }).expect(200);
    const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'acian@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
    const browser = await prisma.upworkMailbox.create({ data: { userId: user.id, kind: 'browser', provider: 'gmail', address: 'b@gmail.com', secret: '' } });
    const no = await user.agent.post(url('/apply')).send({ mailboxId: browser.id }).expect(400);
    expect(no.body.error.message).toContain('cannot attach the CV');
    await user.agent.post(url('/apply')).send({ mailboxId: box.id }).expect(200);
    expect(sent[0]!.attachments?.[0]).toMatchObject({ filename: 'Acian CV.pdf', contentType: 'application/pdf' });
    expect(sent[0]!.attachments![0]!.content.subarray(0, 5).toString()).toBe('%PDF-');

    // Queued for the mailbox's gap: the CV goes with it then.
    expect((await user.agent.post(url('/apply')).send({ mailboxId: box.id }).expect(200)).body.queued).toMatchObject([{ status: 'waiting' }]);
    await sendDue(new Date(Date.now() + 10 * 60_000));
    expect(sent[1]!.attachments?.[0]?.filename).toBe('Acian CV.pdf');

    // Other facts: out of date, and never sent like that.
    await user.agent.post(url('/cv/template')).field('facts', 'New facts.').expect(200);
    expect(await cvNow()).toMatchObject({ outOfDate: true, staleWhy: ['the facts changed'] });
    await user.agent.post(url('/apply')).send({ mailboxId: box.id }).expect(400);
  }, 90_000);

  it('Run all makes it last when ticked, in betaU’s window too', async () => {
    await upload('Acian, Sitecore developer.');
    for (const step of [2, 3, 4]) await user.agent.put(url(`/${step}`)).send({ text: 'Hi,\n\nI can do it.\n\nBest Regards', subject: 'Hello' }).expect(200);
    await user.agent.post(url('/run-all')).send({ reference: false }).expect(400);
    await user.agent.put(url('/cv')).send({ on: true }).expect(200);
    const run = (await user.agent.post(url('/run-all')).send({ reference: false }).expect(200)).body;
    expect(run).toMatchObject({ runAll: true, cv: { status: 'waiting' } });
    const { answerTask, taskForBetaU } = await import('../src/upwork/ai-tasks.js');
    expect(await taskForBetaU(user.id, run.task.id)).toMatchObject({ kind: 'proposal', step: 6, webSearch: false });
    expect(await answerTask(user.id, run.task.id, 'I need more information.')).toMatchObject({ again: true });
    expect(await answerTask(user.id, run.task.id, answerOf(CV))).toMatchObject({ done: true, status: 'found' });
    expect((await user.agent.get(url()).expect(200)).body).toMatchObject({ runAll: false, cv: { made: true } });
  });
});
