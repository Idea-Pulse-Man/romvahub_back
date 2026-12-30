/** Short email + CV (PLAN.md §18): the resume and the cover letter, the facts rule, the PDFs, the email that carries them. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { providers, type Turn } from '../src/ai/web-search/index.js';
import { applicationTitle, bidCvHtml, mailCvFiles, mailCvOf, pdfPages, readBidCv, readResume, readShortMail, type ShortSource } from '../src/upwork/bid-cv.js';
import { sendDue } from '../src/upwork/mail-compose.js';
import { mailSenders, type OutgoingMail } from '../src/upwork/upwork-mailboxes.js';
import { createUser, keyOn, type TestUser } from './helpers.js';

const FACTS = 'Alex Kim. Live chat support at Brightline Retail, March 2023 to December 2023 (nine months): 4-5 chats at once for US and EU customers. Zendesk, Google Sheets. English (fluent). BSc Fisheries, Diponegoro University, 2021.';
const LETTER = {
  role: 'Admin Support',
  greeting: 'Dear Justin,',
  need: 'Someone who answers account and Guild questions around the launch.',
  steps: ['Learn the app and the rules.', 'Answer the open questions, oldest first.'],
  fit: [{ need: 'Fast answers', me: 'I handled 4-5 chats at once for US and EU customers.' }],
  firstWeek: 'I write replies to the common questions and send them to you.',
  closing: 'Shall we talk this week?',
};
const RESUME = {
  role: 'Admin Support',
  summary: 'Live chat support for US and EU customers.',
  experience: [{ title: 'Live chat support', company: 'Brightline Retail', dates: 'Mar 2023 – Dec 2023', points: ['Answered customers for 9 months.'] }],
  skills: ['Zendesk', 'Google Sheets', 'Salesforce'],
  education: ['BSc Fisheries, Diponegoro University, 2021'],
  certificates: [],
  languages: ['English (fluent)'],
};
const cvAnswer = (cv: object) => `===BEGIN===\n\`\`\`json\n${JSON.stringify(cv)}\n\`\`\`\n===END===`;
const MAIL =
  'Hi Justin,\n\nI would like to help with admin support for your art app, especially the Guild questions around launch.\n\n' +
  'I spent nine months in live chat support for US and EU customers, with 4-5 chats at once.\n\n' +
  'I saw your post on Upwork, and my resume and cover letter are attached. Shall I write sample replies to three common questions?\n\nBest regards';

describe('short email + CV', () => {
  let user: TestUser;
  let id: string;
  let boxId: string;
  let sent: OutgoingMail[];
  let asked: string[];
  let resumes: object[];
  const original = { ...mailSenders };

  beforeEach(async () => {
    user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await prisma.upworkUserSettings.create({ data: { userId: user.id, proposalDefaults: true } });
    await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
    sent = [];
    asked = [];
    resumes = [];
    mailSenders.smtpCheck = async () => undefined;
    mailSenders.smtp = async (_login, mail) => {
      sent.push(mail);
      return { messageId: `<m${sent.length}@test>` };
    };
    providers.chatgpt = {
      ask: async (_key: string, turns: Turn[]) => {
        const question = turns[0]!.text;
        asked.push(turns.at(-1)!.text);
        if (question.includes('Exactly these keys')) return cvAnswer(question.includes('"certificates"') ? (resumes.shift() ?? RESUME) : LETTER);
        if (question.includes('I saw the post on Upwork')) return `===BEGIN===\n${MAIL}\n===END===`;
        return '===BEGIN===\nTitle: Admin support\n\nHi Justin,\n\nThe final proposal text.\n\nBest Regards\n===END===';
      },
      check: async () => ({}),
    };
    const n = Date.now();
    const job = { upworkId: `~04${n}`, url: `https://www.upwork.com/jobs/~04${n}`, title: 'URGENT!!! Admin Support for Narsil App', description: 'Answer account and Guild questions. 5+ years required.', clientName: 'Justin' };
    id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job] }).expect(200)).body.jobs[0].id as string;
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Justin', email: 'justin@acme.com' }).expect(200);
    await user.agent.put(url('/bidder')).send({ name: 'Alex Kim', country: 'Philippines', rate: '12', whatsapp: '+63 900 000 0000' }).expect(200);
    boxId = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0].id;
    await prisma.userServiceKey.create({ data: { userId: user.id, service: 'openai', keyEncrypted: encryptSecret('sk-test-1'), last4: 'st-1' } });
    await keyOn(user.id, 'chatgpt', ['proposal2', 'proposal3', 'proposal4', 'proposalResume', 'proposalBidCv', 'proposalShort']);
  });
  afterEach(() => {
    Object.assign(mailSenders, original);
    delete providers.chatgpt;
  });

  const url = (path = '') => `/api/upwork/jobs/${id}/proposal${path}`;
  const ended = async () => {
    for (let i = 0; i < 200; i += 1) {
      const view = (await user.agent.get(url()).expect(200)).body;
      if (!view.runAll && ![view.resume, view.bidCv].some((one) => ['waiting', 'working'].includes(one.status))) return view;
      await new Promise((ok) => setTimeout(ok, 50));
    }
    throw new Error('Run all did not end.');
  };
  const runAll = (more: object = {}) => user.agent.post(url('/run-all')).send({ reference: false, short: true, ...more });

  it('runs cards 2–4, then makes the three from the last card and sends the short email with the two PDFs', async () => {
    // The resume comes from the facts: none saved, no start.
    expect((await runAll().expect(400)).body.error.message).toContain('facts first');
    await user.agent.put(url('/cv/facts')).send({ facts: FACTS }).expect(200);
    const browser = await prisma.upworkMailbox.create({ data: { userId: user.id, kind: 'browser', provider: 'gmail', address: 'b@gmail.com', secret: '' } });
    expect((await runAll({ applyFrom: browser.id }).expect(400)).body.error.message).toContain('cannot attach the resume and cover letter');

    await runAll({ applyFrom: boxId }).expect(200);
    const view = await ended();
    expect(view).toMatchObject({ mailKind: 'short', resume: { made: true, outOfDate: false }, bidCv: { made: true, outOfDate: false }, shortMail: { made: true, outOfDate: false, subject: 'Application for Admin Support for Narsil App' } });
    expect(view.steps.map((step: { text: string | null }) => Boolean(step.text))).toEqual([false, true, true, true]);
    expect(asked.at(-1)).toContain('The final proposal text.');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'justin@acme.com', subject: 'Application for Admin Support for Narsil App' });
    expect(sent[0]!.text).toContain('my resume and cover letter are attached');
    expect(sent[0]!.text).not.toContain('The final proposal text');
    const files = ['Alex-Kim-Resume.pdf', 'Alex-Kim-Cover-Letter.pdf'];
    expect(sent[0]!.attachments!.map((one) => one.filename)).toEqual(files);
    for (const pdf of sent[0]!.attachments!) expect(pdfPages(pdf.content)).toBe(1);

    const track = (await user.agent.get('/api/upwork/mail/track/mails?kind=short').expect(200)).body;
    expect(track).toMatchObject({ total: 1, ways: { short: { sent: 1, replied: 0 }, full: { sent: 0 } } });
    // Queued for the mailbox's gap: the same PDFs go then.
    await user.agent.post(url('/apply')).send({ mailboxId: boxId }).expect(200);
    await sendDue(new Date(Date.now() + 10 * 60_000));
    expect(sent[1]!.attachments?.map((one) => one.filename)).toEqual(files);

    // Another last card: all are out of date and nothing goes; the full proposal can, without the PDFs.
    await user.agent.put(url('/4')).send({ text: 'Hi Justin,\n\nAnother text.\n\nBest Regards', subject: 'New' }).expect(200);
    expect((await user.agent.post(url('/apply')).send({ mailboxId: boxId }).expect(400)).body.error.message).toContain('the proposal changed');
    await user.agent.put(url('/mail-kind')).send({ kind: 'full' }).expect(200);
    await user.agent.post(url('/apply')).send({ mailboxId: boxId }).expect(200);
    await sendDue(new Date(Date.now() + 20 * 60_000));
    expect(sent[2]!.text).toContain('Another text.');
    expect(sent[2]!.attachments ?? []).toHaveLength(0);
  }, 90_000);

  it('sends only the ticked files: at least one must stay ticked', async () => {
    await user.agent.put(url('/cv/facts')).send({ facts: FACTS }).expect(200);
    expect((await user.agent.put(url('/short-files')).send({ resume: false, letter: false })).status).toBe(400);
    const off = await user.agent.put(url('/short-files')).send({ resume: false, letter: true }).expect(200);
    expect(off.body.shortFiles).toEqual({ resume: false, letter: true });

    await runAll({ applyFrom: boxId }).expect(200);
    const view = await ended();
    expect(view.resume).toMatchObject({ made: false, status: 'idle' });
    expect(view.bidCv).toMatchObject({ made: true, outOfDate: false });
    expect(asked.some((text) => text.includes('"certificates"'))).toBe(false);

    await user.agent.post(url('/apply')).send({ mailboxId: boxId }).expect(200);
    expect(sent[0]!.attachments!.map((one) => one.filename)).toEqual(['Alex-Kim-Cover-Letter.pdf']);

    // Both ticked again: the resume is missing now, so Run all makes it before the email can go again.
    await user.agent.put(url('/short-files')).send({ resume: true, letter: true }).expect(200);
    expect((await user.agent.post(url('/apply')).send({ mailboxId: boxId }).expect(400)).body.error.message).toContain('resume is not made');
  }, 60_000);

  it('refuses a past the facts do not have, twice: nothing is sent', async () => {
    await user.agent.put(url('/cv/facts')).send({ facts: FACTS }).expect(200);
    const invented = { ...RESUME, experience: [{ title: 'Support lead', company: 'Acme Ltd', dates: '2019 – 2022', points: ['Led support for 5 years.'] }] };
    resumes = [invented, invented];
    await runAll({ applyFrom: boxId }).expect(200);
    const view = await ended();
    expect(view.resume).toMatchObject({ status: 'failed', made: false });
    for (const word of ['Acme Ltd', '2019', '5 years']) expect(view.resume.message).toContain(word);
    expect(view.bidCv.made).toBe(false);
    expect(view.shortMail.made).toBe(false);
    expect(sent).toHaveLength(0);
  }, 60_000);
});

it('looks at the short email, writes its title, and never lets an hourly rate on the PDFs', () => {
  const source: ShortSource = { letter: 'Plan.', facts: FACTS, bidder: 'Alex Kim', client: 'Justin', job: { title: 'Admin', description: 'For 3 stores. 5+ years required.', skills: [] }, send: { resume: true, letter: true } };
  expect(readShortMail(MAIL, source).problems).toEqual([]);
  expect(readShortMail(MAIL.replace('nine months', '5 years'), source).problems.join()).toContain('5 years');
  expect(readShortMail(MAIL.replace('my resume and cover letter are attached', 'thanks'), source).problems.join()).toContain('are attached');
  expect(readShortMail(`${MAIL} ${'word '.repeat(80)}`, source).problems.join()).toContain('too long');
  expect(applicationTitle('🚀 Urgent: React developer needed!!!')).toBe('Application for React developer needed');
  expect(applicationTitle('Urgent care clinic website')).toBe('Application for Urgent care clinic website');
  expect(readBidCv(cvAnswer(LETTER), source).problems).toEqual([]);
  for (const said of ['I start at $12/hr.', 'It costs 12 USD per hour.', 'My rate is 12.']) expect(readBidCv(cvAnswer({ ...LETTER, firstWeek: said }), source).problems.join()).toContain('hourly rate');
  expect(readBidCv(cvAnswer({ ...LETTER, need: 'Payroll with hourly rates per store.' }), source).problems).toEqual([]);
  const html = bidCvHtml({ kind: 'bid', json: JSON.stringify({ ...LETTER, need: '<b>x</b>' }), resume: null, name: 'Alex Kim', country: null, contact: [], send: { resume: true, letter: true } }, 'letter');
  expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
  expect(html).toContain('Dear Justin,');
});

it('keeps a resume to the facts: other skills are left out, another school is refused', () => {
  const source: ShortSource = { letter: 'Plan.', facts: FACTS, bidder: 'Alex Kim', client: null, job: { title: 'Admin', description: 'Salesforce.', skills: [] }, send: { resume: true, letter: true } };
  expect(JSON.parse(readResume(cvAnswer(RESUME), source).text).skills).toEqual(['Zendesk', 'Google Sheets']);
  expect(readResume(cvAnswer({ ...RESUME, education: ['BSc Fisheries, Stanford University'] }), source).problems.join()).toContain('Stanford');
  expect(readResume(cvAnswer({ ...RESUME, languages: ['Spanish (native)'] }), source).problems.join()).toContain('Spanish');
  expect(readResume(cvAnswer({ ...RESUME, experience: [] }), source).problems.join()).toContain('empty: experience');
});

it('splits a CV queued before the split: its jobs go as the resume', async () => {
  const queued = mailCvOf({ kind: 'bid', json: JSON.stringify({ ...LETTER, experience: RESUME.experience }), name: 'Alex Kim', country: null, contact: [] })!;
  expect((await mailCvFiles(queued)).map((one) => one.filename)).toEqual(['Alex-Kim-Resume.pdf', 'Alex-Kim-Cover-Letter.pdf']);
}, 30_000);
