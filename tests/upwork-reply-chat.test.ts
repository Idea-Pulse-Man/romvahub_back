/** The Reply tab's chat (2026-12-28). No real mail server or AI: `mailSenders` is faked, betaU's answers are handed in. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { imapCalls, isAutoSource, readInboxes } from '../src/upwork/mail-imap.js';
import { noteInbox } from '../src/upwork/mail-replies.js';
import { answerTask } from '../src/upwork/ai-tasks.js';
import { mailTaskSent } from '../src/upwork/upwork-mail-tasks.js';
import { readReply, replyQuestion } from '../src/upwork/reply-chat.js';
import { mailSenders, type OutgoingMail } from '../src/upwork/upwork-mailboxes.js';
import { createUser, type TestUser } from './helpers.js';

describe('Reply tab', () => {
  let user: TestUser;
  let sent: OutgoingMail[];
  let id: string;
  const original = { ...mailSenders };
  const url = () => `/api/upwork/jobs/${id}/reply`;
  const chat = async () => (await user.agent.get(url()).expect(200)).body;
  const answer = async (taskId: string, text: string) => answerTask(user.id, taskId, `===BEGIN===\n${text}\n===END===`);

  beforeEach(async () => {
    user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
    sent = [];
    mailSenders.smtpCheck = async () => undefined;
    mailSenders.smtp = async (_login, mail) => {
      sent.push(mail);
      return { messageId: `<m${sent.length}@test>` };
    };
    const job = { upworkId: `~07${Date.now()}`, url: `https://www.upwork.com/jobs/~07${Date.now()}`, title: 'Dashboard', description: 'A React dashboard.', clientName: 'Chad', clientCountry: 'United States' };
    id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job] }).expect(200)).body.jobs[0].id;
  });
  afterEach(() => Object.assign(mailSenders, original));

  /** The proposal went from alex@gmail.com to chad@acme.com, and Chad wrote back. */
  const replied = async (kind: 'smtp' | 'browser' = 'smtp') => {
    const box =
      kind === 'smtp'
        ? (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0]
        : await prisma.upworkMailbox.create({ data: { userId: user.id, kind: 'browser', provider: 'gmail', address: 'alex@gmail.com', secret: '' } });
    await prisma.upworkMailSent.create({
      data: { jobUserId: id, mailboxId: box.id, fromAddress: 'alex@gmail.com', toAddress: 'chad@acme.com', subject: 'Your dashboard', messageId: '<bid@test>', bidderName: 'Alex Smith', sentAt: new Date(Date.now() - 86_400_000) },
    });
    await noteInbox(user.id, [{ mailbox: 'alex@gmail.com', key: '<chad1@acme.com>', fromEmail: 'chad@acme.com', fromName: 'Chad Brown', subject: 'Re: Your dashboard', snippet: 'What is your price?\n\nOn Mon, Alex wrote:\n> Hi', at: null }], 'imap');
  };

  it('a client’s reply comes in with a normal reply of the AI; a prompt changes it; Send goes in the same conversation', async () => {
    await replied();
    let view = await chat();
    expect(view.messages.map((m: { role: string; status: string; text: string }) => [m.role, m.status, m.text])).toEqual([
      ['client', 'done', 'What is your price?'],
      ['ai', 'working', ''],
    ]);
    const first = await prisma.upworkAiTask.findUniqueOrThrow({ where: { id: view.task.id } });
    expect(first.step).toBe(7);
    expect(first.question).toContain('What is your price?');
    expect(first.question).toContain('Write a normal reply');
    await user.agent.post(url()).send({ text: 'shorter' }).expect(409); // one at a time
    await answer(first.id, 'Hi Chad,\n\nHappy to share a price.\n\nBest regards,\nAlex');

    view = (await user.agent.post(url()).send({ text: 'Say $500' }).expect(200)).body;
    const second = await prisma.upworkAiTask.findUniqueOrThrow({ where: { id: view.task.id } });
    expect(second.question).toContain('Happy to share a price.');
    expect(second.question).toMatch(/### What I ask now\nSay \$500$/);
    await answer(second.id, 'Hi Chad,\n\nIt is $500.');
    view = await chat();
    expect(view.messages.at(-1)).toMatchObject({ role: 'ai', status: 'done', aside: false, text: 'Hi Chad,\n\nIt is $500.' });
    expect(view.target).toMatchObject({ from: 'alex@gmail.com', to: ['chad@acme.com'], subject: 'Re: Your dashboard', problem: null });

    view = (await user.agent.post(`${url()}/send`).send({ text: 'Hi Chad,\n\nIt is $500.' }).expect(200)).body;
    expect(view.messages.at(-1)).toMatchObject({ role: 'sent', status: 'done' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'chad@acme.com', subject: 'Re: Your dashboard', inReplyTo: '<chad1@acme.com>', references: ['<bid@test>', '<chad1@acme.com>'], from: { name: 'Alex Smith' } });
    expect(sent[0]!.text).toContain('> What is your price?');
    await user.agent.post(`${url()}/send`).send({ text: 'Hi Chad,\n\nIt is $500.' }).expect(409); // a double click
    // A reply is no proposal and no follow-up: the job stays Reply, the Proposal tab's sent list as it was.
    expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.status).toBe('reply');
    expect((await user.agent.get(`/api/upwork/jobs/${id}/proposal/email`).expect(200)).body.sent).toHaveLength(1);

    // New chat keeps the client's email and what was sent; a removed inbox email does not come back.
    view = (await user.agent.delete(url()).expect(200)).body;
    expect(view.messages.map((m: { role: string }) => m.role)).toEqual(['client', 'sent']);
    await user.agent.delete(`${url()}/messages/${view.messages[0].id}`).expect(200);
    expect((await chat()).messages.map((m: { role: string }) => m.role)).toEqual(['sent']);
  });

  it('Ask sessions keep their own history, know the emails, and stay out of the email chat', async () => {
    await replied();
    await answer((await chat()).task.id, 'Hi Chad, my draft.');
    const question = async (view: { asks: Array<{ task: { id: string } }> }) => prisma.upworkAiTask.findUniqueOrThrow({ where: { id: view.asks[0]!.task.id } });

    let view = (await user.agent.post(`${url()}/ask`).send({ text: 'jd is `A React dashboard.`\n\nWhat does Chad want?' }).expect(200)).body;
    const first = view.session;
    let asked = await question(view);
    expect(asked.question).toContain('What is your price?');
    expect(asked.question).toContain('Hi Chad, my draft.');
    await user.agent.post(`${url()}/ask`).send({ text: 'And?', sessionId: first }).expect(409); // one at a time in a session
    await answer(asked.id, 'He wants a price.');
    view = (await user.agent.post(`${url()}/ask`).send({ text: 'What is fair?', sessionId: first }).expect(200)).body;
    asked = await question(view);
    expect(asked.question).toContain('He wants a price.');
    await answer(asked.id, 'About $500.');

    // A new session knows nothing of the first one, which stays; the email chat knows neither.
    view = (await user.agent.post(`${url()}/ask`).send({ text: 'Translate it' }).expect(200)).body;
    expect((await question(view)).question).not.toContain('He wants a price.');
    expect(view.asks.map((one: { title: string; messages: unknown[] }) => [one.title, one.messages.length])).toEqual([['Translate it', 2], ['What does Chad want?', 4]]);
    expect(view.asks[1].messages.at(-1)).toMatchObject({ role: 'ai', aside: true, text: 'About $500.' });
    expect(view.messages.map((m: { role: string }) => m.role)).toEqual(['client', 'ai']);
    view = (await user.agent.post(url()).send({ text: 'shorter' }).expect(200)).body; // while Ask still answers
    expect((await prisma.upworkAiTask.findUniqueOrThrow({ where: { id: view.task.id } })).question).not.toContain('He wants a price.');

    view = (await user.agent.delete(url()).expect(200)).body; // Start over: only the email chat
    expect(view.asks).toHaveLength(2);
    view = (await user.agent.delete(`${url()}/ask/${first}`).expect(200)).body;
    expect(view.asks.map((one: { title: string }) => one.title)).toEqual(['Translate it']);
    await user.agent.post(`${url()}/ask`).send({ text: 'x', sessionId: first }).expect(404);
  });

  it('an answer from another address is known by the email it answers; a machine’s is not, a missed one is read later', async () => {
    const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
    await prisma.upworkMailSent.create({ data: { jobUserId: id, mailboxId: box.id, fromAddress: 'alex@gmail.com', toAddress: 'chad@acme.com', subject: 'Your dashboard', messageId: '<bid@test>' } });
    const mail = { fromName: 'Chad Brown', subject: 'Re: Your dashboard', at: null, text: 'share resume\n\nOn Mon, Alex wrote:\n> Hi' };
    const inbox = [
      { ...mail, uid: 1, messageId: '<a@gmail.com>', fromEmail: 'chad.home@gmail.com', refs: ['<bid@test>'] },
      { ...mail, uid: 2, messageId: '<b@x.com>', fromEmail: 'stranger@x.com', refs: ['<other@x.com>'] },
      { ...mail, uid: 3, messageId: '<c@acme.com>', fromEmail: 'desk@acme.com', refs: ['<bid@test>'], auto: true },
    ];
    const read = imapCalls.read;
    // The reader is past them all already: only the second look finds them.
    imapCalls.read = async (_login, _place, wanted, again) => ({ place: { uid: 3, validity: '7' }, mails: again ? inbox.map((one) => ({ ...one, text: wanted(one) ? one.text : null })) : [] });
    try {
      await readInboxes();
    } finally {
      imapCalls.read = read;
    }
    const view = await chat();
    expect(view.messages.map((m: { role: string; text: string; fromEmail: string | null }) => [m.role, m.text, m.fromEmail])).toEqual([
      ['client', 'share resume', 'chad.home@gmail.com'],
      ['ai', '', null],
    ]);
    expect(view.target).toMatchObject({ from: 'alex@gmail.com', to: ['chad.home@gmail.com'], problem: null });
    expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.status).toBe('reply');
    const marks = await prisma.upworkMailMark.findMany({ orderBy: { email: 'asc' } });
    expect(marks.map((mark) => `${mark.kind}:${mark.email}`)).toEqual(['replied:chad.home@gmail.com', 'replied:chad@acme.com']);
    // "Remove me" from there stops both addresses.
    await noteInbox(user.id, [{ mailbox: 'alex@gmail.com', key: 'u', fromEmail: 'chad.home@gmail.com', fromName: null, subject: 'Re: Your dashboard', snippet: 'Please remove me', at: null, refs: ['<bid@test>'] }], 'imap');
    expect((await user.agent.get('/api/upwork/me/mail').expect(200)).body.noMoreEmails.sort()).toEqual(['chad.home@gmail.com', 'chad@acme.com']);
    expect(isAutoSource(Buffer.from('Subject: x\r\nAuto-Submitted: auto-replied\r\n\r\nHi'))).toBe(true);
    expect(isAutoSource(Buffer.from('Auto-Submitted: no\r\n\r\nPrecedence: bulk'))).toBe(false);
  });

  it('what the prompt has from the buttons is not given twice, and an earlier prompt keeps only the user’s words', () => {
    const at = new Date();
    const jd = 'A React dashboard for our sales team.';
    const question = replyQuestion({
      prompt: 'P',
      job: { title: 'Dashboard', description: jd },
      proposal: 'Hi Chad, I can build your dashboard.',
      client: 'Chad',
      me: { name: 'Alex', country: null, rate: null, facts: null },
      chat: [
        { role: 'client', text: 'What is your price?', at, aside: false },
        { role: 'me', text: `jd is \`${jd}\`\n\nsay hello`, at, aside: false },
        { role: 'sent', text: 'Yes', at, aside: false },
      ],
      ask: `jd is \`${jd}\`\n\nclient reply is \`What is your price?\`\n\nYes, say $500`,
    });
    expect(question.split(jd)).toHaveLength(2);
    expect(question.split('What is your price?')).toHaveLength(2);
    expect(question).toContain('jd is (the job description)\n\nsay hello');
    expect(question).toMatch(/The reply I sent to the client, [\d-]+\]\nYes/);
    expect(question).toContain('### The proposal I sent\nHi Chad');
    expect(question.endsWith('say $500')).toBe(true);
  });

  it('a pasted email works without any mailbox; from the browser the reply is sent when betaU says so; others cannot read it', async () => {
    await user.agent.post(url()).send({}).expect(400); // nothing to answer
    let view = (await user.agent.post(`${url()}/client`).send({ text: 'Can you start Monday?' }).expect(200)).body;
    expect(view).toMatchObject({ suggest: true, target: null });
    view = (await user.agent.put(`${url()}/messages/${view.messages[0].id}`).send({ text: 'Can you start Tuesday?' }).expect(200)).body;
    expect(view.messages[0].text).toBe('Can you start Tuesday?');
    await user.agent.post(`${url()}/send`).send({ text: 'Yes' }).expect(400);

    await replied('browser');
    view = (await user.agent.post(`${url()}/send`).send({ text: 'Yes, Tuesday works.' }).expect(200)).body;
    expect(view.mailTask).toMatchObject({ status: 'waiting', to: 'chad@acme.com' });
    expect(view.messages.at(-1)).toMatchObject({ role: 'sent', status: 'working' });
    await mailTaskSent(user.id, view.mailTask.id);
    expect((await chat()).messages.at(-1)).toMatchObject({ role: 'sent', status: 'done' });
    expect(await prisma.upworkMailSent.count({ where: { jobUserId: id, kind: 'reply' } })).toBe(1);

    const other = await createUser();
    await prisma.user.update({ where: { id: other.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await other.agent.post('/api/auth/login').send({ email: other.email, password: other.password }).expect(200);
    await other.agent.get(url()).expect(404);
    expect(readReply('**Note to me:** ask for the budget')).toEqual({ text: 'ask for the budget', aside: true });
  });
});
