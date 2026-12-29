/**
 * PLAN.md §12: Upwork → Mail shows and changes the folders of the user's own password mailboxes. No real mail
 * server: `folderCalls.open` hands in a small mailbox kept in memory, `mailSenders` is faked.
 */
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { imapCalls, readInboxes } from '../src/upwork/mail-imap.js';
import { closeMailFolders, folderCalls, headerOf, keepSentCopy, partsOf, previewOf, wordsOf, type ImapClient } from '../src/upwork/mail-folders.js';
import { mailSenders, type OutgoingMail } from '../src/upwork/upwork-mailboxes.js';
import { createUser, type TestUser } from './helpers.js';

interface FakeMail {
  uid: number;
  flags: Set<string>;
  from: string;
  subject: string;
  text: string;
  messageId: string;
}

/** Gmail-like folders, one plain email each. */
class FakeBox {
  boxes: Record<string, FakeMail[]> = { INBOX: [], '[Gmail]/Spam': [], '[Gmail]/Sent Mail': [], '[Gmail]/Trash': [], '[Gmail]/All Mail': [] };
  usable = true;
  capabilities = new Map<string, boolean>();
  mailbox: { exists: number; uidValidity: bigint } | false = false;
  private open = 'INBOX';
  private next = 100;

  put(path: string, mail: Partial<FakeMail>) {
    const uid = this.next++;
    this.boxes[path]!.push({ uid, flags: new Set(), from: 'danny@acme.com', subject: 'Re: Your dashboard', text: 'Can we talk tomorrow?', messageId: `<in${uid}@acme.com>`, ...mail });
    return uid;
  }
  private get now() {
    return this.boxes[this.open]!;
  }
  private view = (mail: FakeMail) => ({
    uid: mail.uid,
    flags: mail.flags,
    internalDate: new Date(1_790_000_000_000 + mail.uid * 60_000),
    envelope: { from: [{ name: 'Danny Ross', address: mail.from }], to: [{ address: 'alex@gmail.com' }], subject: mail.subject, messageId: mail.messageId },
    bodyStructure: { type: 'text/plain', size: mail.text.length },
    source: Buffer.from(`From: ${mail.from}\r\nSubject: ${mail.subject}\r\n\r\n${mail.text}`),
    headers: Buffer.from(`References: <first@gmail.com>\r\n\t<second@acme.com>\r\nMessage-ID: ${mail.messageId}\r\n\r\n`),
  });
  private pick(range: string | number[] | { seen: false }) {
    if (typeof range === 'object' && !Array.isArray(range)) return this.now.filter((mail) => !mail.flags.has('\\Seen'));
    const uids = Array.isArray(range) ? range : range.split(',').map(Number);
    return this.now.filter((mail) => uids.includes(mail.uid));
  }
  list = async () => [
    { path: 'INBOX', flags: new Set() },
    { path: '[Gmail]/Spam', specialUse: '\\Junk', flags: new Set() },
    { path: '[Gmail]/Sent Mail', specialUse: '\\Sent', flags: new Set() },
    { path: '[Gmail]/Trash', specialUse: '\\Trash', flags: new Set() },
    { path: '[Gmail]/All Mail', specialUse: '\\All', flags: new Set() },
  ];
  status = async (path: string) => ({ messages: this.boxes[path]!.length, unseen: this.boxes[path]!.filter((mail) => !mail.flags.has('\\Seen')).length });
  noop = async () => undefined;
  getMailboxLock = async (path: string) => {
    this.open = path;
    this.mailbox = { exists: this.now.length, uidValidity: 7n };
    return { release: () => undefined };
  };
  /** Refuses a Focused/Other search when `noSplit`. */
  noSplit = false;
  search = async (query: { text?: string; seen?: boolean; flagged?: boolean; or?: Array<{ from?: string }>; not?: { or: unknown } }) => {
    const senders = (query.or ?? (query.not?.or as Array<{ from?: string }> | undefined) ?? []).flatMap((one) => one.from ?? []);
    if (this.noSplit && senders.length) return false;
    const other = (mail: FakeMail) => senders.some((one) => mail.from.includes(one));
    return this.now
      .filter((mail) => (!query.text || mail.text.includes(query.text)) && (!query.or || other(mail)) && (!query.not || !other(mail)))
      .filter((mail) => (query.seen !== false || !mail.flags.has('\\Seen')) && (!query.flagged || mail.flags.has('\\Flagged')))
      .map((mail) => mail.uid);
  };
  fetchAll = async (range: string | number[], _query: unknown, options?: { uid?: boolean }) => {
    if (options?.uid) return this.pick(range).map(this.view);
    const [from, to] = String(range).split(':').map(Number);
    return this.now.slice(from! - 1, to).map(this.view);
  };
  fetchOne = async (range: string) => this.pick(range).map(this.view)[0] ?? false;
  download = async (range: string) => ({ content: Readable.from([this.pick(range)[0]!.text]) });
  messageFlagsAdd = async (range: string | { seen: false }, flags: string[]) => this.pick(range).forEach((mail) => flags.forEach((flag) => mail.flags.add(flag)));
  messageFlagsRemove = async (range: string, flags: string[]) => this.pick(range).forEach((mail) => flags.forEach((flag) => mail.flags.delete(flag)));
  messageMove = async (range: string, path: string) => {
    const moved = this.pick(range);
    this.boxes[this.open] = this.now.filter((mail) => !moved.includes(mail));
    moved.forEach((mail) => this.boxes[path]!.push({ ...mail, uid: this.next++ }));
    return { path };
  };
  append = async (path: string) => ({ uid: this.put(path, {}) });
  logout = async () => undefined;
  close = () => undefined;
}

describe('PLAN.md §12: the mailbox folders', () => {
  const senders = { ...mailSenders };
  const calls = { ...folderCalls };
  let user: TestUser;
  let boxId: string;
  let imap: FakeBox;
  let sent: OutgoingMail[];

  beforeEach(async () => {
    user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
    imap = new FakeBox();
    sent = [];
    folderCalls.open = async () => imap as unknown as ImapClient;
    mailSenders.smtpCheck = async () => undefined;
    mailSenders.smtp = async (_login, mail) => {
      sent.push(mail);
      return { messageId: '<reply@gmail.com>' };
    };
    boxId = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0].id;
  });
  afterEach(() => {
    closeMailFolders();
    Object.assign(mailSenders, senders);
    Object.assign(folderCalls, calls);
  });

  const url = (path: string) => `/api/upwork/mail/boxes/${boxId}/${path}`;

  it('finds an email’s words and attachments, and reads a folded header', () => {
    const parts = partsOf({
      type: 'multipart/mixed',
      childNodes: [
        { type: 'multipart/alternative', part: '1', childNodes: [{ part: '1.1', type: 'text/plain' }, { part: '1.2', type: 'text/html' }] },
        { part: '2', type: 'application/pdf', disposition: 'attachment', dispositionParameters: { filename: 'brief.pdf' }, encoding: 'base64', size: 1000 },
        { part: '3', type: 'message/rfc822', childNodes: [{ part: '3', type: 'text/plain' }] },
      ],
    });
    expect([parts.text, parts.html, parts.files.map((file) => file.name)]).toEqual([['1.1'], ['1.2'], ['brief.pdf', 'attachment-3.eml']]);
    expect(headerOf('X: 1\r\nReferences: <a@x>\r\n\t<b@x>\r\n', 'references')).toBe('<a@x> <b@x>');
    expect(wordsOf('<style>p{}</style><p>Hi&nbsp;Alex,</p><p>call<br>me</p><script>x()</script>')).toBe('Hi Alex,\ncall\nme');
  });

  it('every “not delivered” email goes to Trash by themselves; another user’s card shows the mark too (2026-12-28)', async () => {
    await prisma.upworkMailSent.create({ data: { mailboxId: boxId, fromAddress: 'alex@gmail.com', toAddress: 'gone@acme.com, spam@acme.com', subject: 'Your dashboard' } });
    const bounce = (to: string, messageId: string) => ({ from: 'mailer-daemon@googlemail.com', subject: 'Delivery Status Notification (Failure)', text: `Address not found: ${to}`, messageId });
    // 450 old ones, from before romva read the mailbox: all go, in several batches.
    for (let n = 0; n < 450; n += 1) imap.put('INBOX', bounce('old@else.com', `<old${n}@google.com>`));
    const firstNew = imap.put('INBOX', bounce('gone@acme.com', '<b1@google.com>'));
    imap.put('INBOX', bounce('stranger@else.com', '<b2@google.com>')); // not emailed by romva: no mark, still to Trash
    imap.put('INBOX', { from: 'danny@acme.com', messageId: '<d1@acme.com>' });
    // Not delivered for another reason: to Trash too, without a ban. A delay too; another email of a postmaster stays.
    const blocked = (to: string) => `** Message blocked **\n\nYour message to ${to} has been blocked.\n\nThe response from the remote server was:\n550 5.7.1 Message rejected as spam`;
    imap.put('INBOX', { ...bounce('', '<b3@google.com>'), text: blocked('spam@acme.com') });
    imap.put('INBOX', { ...bounce('', '<b4@google.com>'), subject: 'Delivery Status Notification (Delay)', text: 'Delivery incomplete: gone@acme.com. Gmail will retry for 46 more hours.' });
    imap.put('INBOX', { from: 'postmaster@acme.com', subject: 'Report domain: gmail.com', text: 'DMARC report for 45.5.1.3', messageId: '<b7@acme.com>' });
    const lastUid = imap.put('INBOX', { ...bounce('', '<b5@google.com>'), text: blocked('stranger@else.com') });
    imap.put('INBOX', { ...bounce('', '<b6@google.com>'), text: blocked('spam@acme.com') }); // came after the read: next time
    const read = imapCalls.read;
    imapCalls.read = async () => ({
      place: { uid: lastUid, validity: '7' },
      mails: imap.boxes['INBOX']!.filter((mail) => mail.uid >= firstNew && mail.uid <= lastUid).map((mail) => ({ uid: mail.uid, messageId: mail.messageId, fromEmail: mail.from, fromName: null, subject: mail.subject, at: null, text: mail.text })),
    });
    try {
      await readInboxes();
    } finally {
      imapCalls.read = read;
    }
    expect(imap.boxes['INBOX']!.map((mail) => mail.messageId)).toEqual(['<d1@acme.com>', '<b7@acme.com>', '<b6@google.com>']);
    const trash = imap.boxes['[Gmail]/Trash']!.map((mail) => mail.messageId);
    expect(trash.filter((one) => one.startsWith('<old'))).toHaveLength(450);
    expect(trash.filter((one) => !one.startsWith('<old')).sort()).toEqual([1, 2, 3, 4, 5].map((n) => `<b${n}@google.com>`));
    expect(await prisma.upworkMailMark.findMany({ select: { email: true } })).toEqual([{ email: 'gone@acme.com' }]);
    // None rings the bell, and the alerts of before are not shown.
    expect(await prisma.notification.count()).toBe(0);
    await prisma.notification.createMany({ data: ['Address not found: gone@acme.com', 'Reply from Danny'].map((title) => ({ recipientId: user.id, title, message: 'x' })) });
    const bell = (await user.agent.get('/api/notifications').expect(200)).body;
    expect([bell.items.map((one: { title: string }) => one.title), bell.unreadCount]).toEqual([['Reply from Danny'], 1]);

    const other = await createUser();
    await prisma.user.update({ where: { id: other.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await other.agent.post('/api/auth/login').send({ email: other.email, password: other.password }).expect(200);
    const marks = async () => (await other.agent.get('/api/upwork/mail-marks').expect(200)).body.marks;
    expect(await marks()).toEqual([]);
    await prisma.upworkPersonCard.create({ data: { userId: other.id, name: 'Gina', contact: { email: 'fine@acme.com', emails: ['Gone@acme.com'] } } });
    expect(await marks()).toMatchObject([{ email: 'gone@acme.com', kind: 'bounced', byOther: true, mailbox: '', snippet: '' }]);
  });

  it('lists, opens (read in the mailbox too), and moves out of Spam; another user is refused', async () => {
    const uid = imap.put('INBOX', {});
    const junk = imap.put('[Gmail]/Spam', { subject: 'In spam' });
    await prisma.upworkPersonCard.create({ data: { userId: user.id, name: 'Danny Ross', contact: { email: 'Danny@acme.com' } } });
    const folders = (await user.agent.get(url('folders')).expect(200)).body.folders as Array<{ key: string; unread: number; found: boolean }>;
    expect(folders.map((one) => `${one.key}:${one.found ? one.unread : '-'}`)).toEqual(['inbox:1', 'spam:1', 'sent:0', 'drafts:-', 'archive:0', 'trash:0']);
    const [row] = (await user.agent.get(url('messages')).expect(200)).body.messages;
    expect(row).toMatchObject({ uid, unread: true, from: { name: 'Danny Ross', email: 'danny@acme.com' } });
    const mail = (await user.agent.get(url('message')).query({ folder: 'inbox', uid, validity: '7' }).expect(200)).body;
    expect(mail).toMatchObject({ text: 'Can we talk tomorrow?', replyTo: ['danny@acme.com'], unread: false, links: { cards: [{ name: 'Danny Ross' }] } });
    expect(imap.boxes['INBOX']![0]!.flags.has('\\Seen')).toBe(true);
    await user.agent.get(url('message')).query({ folder: 'inbox', uid, validity: '8' }).expect(409);

    await user.agent.post(url('act')).send({ folder: 'spam', validity: '7', uids: [junk], action: 'notspam' }).expect(200);
    const all = (await user.agent.get('/api/upwork/mail/boxes/all/messages').query({ folder: 'inbox' }).expect(200)).body;
    expect(all.messages.map((one: { subject: string }) => one.subject)).toEqual(['In spam', 'Re: Your dashboard']);

    const other = await createUser();
    await prisma.user.update({ where: { id: other.id }, data: { upworkRole: 'ADMIN' } });
    await other.agent.post('/api/auth/login').send({ email: other.email, password: other.password }).expect(200);
    await other.agent.get(url('messages')).expect(404);
    expect((await other.agent.get('/api/upwork/mail/boxes/all/messages').expect(200)).body.messages).toEqual([]);
  });

  it('a reply stays in the conversation, counts for the day, and asks first for someone who unsubscribed', async () => {
    const uid = imap.put('INBOX', {});
    const reply = { folder: 'inbox', uid, validity: '7', to: ['danny@acme.com'], subject: '', text: 'Yes, 10 AM works.' };
    await prisma.upworkUserSettings.upsert({ where: { userId: user.id }, create: { userId: user.id, noMoreEmails: ['danny@acme.com'] }, update: { noMoreEmails: ['danny@acme.com'] } });
    expect((await user.agent.post(url('reply')).send(reply).expect(400)).body.error.message).toMatch(/no more emails/);
    expect(sent).toHaveLength(0);
    await user.agent.post(url('reply')).send({ ...reply, anyway: true }).expect(200);
    const own = `<in${uid}@acme.com>`;
    expect(sent[0]).toMatchObject({ to: 'danny@acme.com', subject: 'Re: Your dashboard', inReplyTo: own, references: ['<first@gmail.com>', '<second@acme.com>', own] });
    expect(sent[0]!.text).toMatch(/^Yes, 10 AM works\.\n\nOn .+ Danny Ross <danny@acme\.com> wrote:\n> Can we talk tomorrow\?$/);
    expect(imap.boxes['INBOX']![0]!.flags.has('\\Answered')).toBe(true);
    expect(await prisma.upworkMailSent.count({ where: { mailboxId: boxId, kind: 'reply', jobUserId: null } })).toBe(1);
  });

  it('Focused and Other, flag, archive; a server that can not split shows all', async () => {
    const client = imap.put('INBOX', {});
    imap.put('INBOX', { from: 'mailer-daemon@googlemail.com', subject: 'Delivery Status Notification (Failure)' });
    const list = async (query: Record<string, string>) => {
      const { body } = await user.agent.get(url('messages')).query(query).expect(200);
      return [body.split, body.total, body.messages.map((one: { from: { email: string } }) => one.from.email)];
    };
    expect(await list({ view: 'focused' })).toEqual([true, 1, ['danny@acme.com']]);
    expect(await list({ view: 'other' })).toEqual([true, 1, ['mailer-daemon@googlemail.com']]);
    imap.noSplit = true;
    expect(await list({ view: 'focused', order: 'old' })).toEqual([false, 2, ['danny@acme.com', 'mailer-daemon@googlemail.com']]);

    const act = (folder: string, uids: number[], action: string) => user.agent.post(url('act')).send({ folder, validity: '7', uids, action });
    await act('inbox', [client], 'flag').expect(200);
    expect(await list({ only: 'flagged' })).toEqual([true, 1, ['danny@acme.com']]);
    await act('inbox', [client], 'archive').expect(200);
    expect(imap.boxes['[Gmail]/All Mail']).toHaveLength(1);
    await act('sent', [client], 'archive').expect(400);
  });

  it('forwards an email under the words typed, and marks a whole folder read', async () => {
    const uid = imap.put('INBOX', { text: 'Can we <b>talk</b>?' });
    await user.agent.post(url('forward')).send({ folder: 'inbox', uid, validity: '7', to: ['sophia@new.com'], text: 'See below.' }).expect(200);
    expect(sent[0]).toMatchObject({ to: 'sophia@new.com', subject: 'Fwd: Re: Your dashboard' });
    expect(sent[0]!.inReplyTo).toBeUndefined();
    expect(sent[0]!.text).toMatch(/^See below\.\n\n-+ Forwarded message -+\nFrom: Danny Ross <danny@acme\.com>[\s\S]+Can we <b>talk<\/b>\?$/);
    expect(sent[0]!.html).toContain('Can we &lt;b&gt;talk');
    expect(await prisma.upworkMailSent.count({ where: { mailboxId: boxId, kind: 'forward' } })).toBe(1);
    await user.agent.post(url('read-all')).send({ folder: 'inbox' }).expect(200);
    expect(imap.boxes['INBOX']!.every((mail) => mail.flags.has('\\Seen'))).toBe(true);
  });

  it('the preview reads a part cut anywhere', () => {
    expect(previewOf(Buffer.from('Hi Al=\r\nex, caf=C3=A9 at=C3'), { html: false, encoding: 'quoted-printable', charset: 'utf-8' })).toBe('Hi Alex, café at');
    expect(previewOf(Buffer.from(Buffer.from('<style>p{}</style><p>Can we talk?</p><p cla').toString('base64')), { html: true, encoding: 'base64', charset: 'utf-8' })).toBe('Can we talk?');
  });

  it('adds a copy to Sent only where the service kept none', async () => {
    const mail: OutgoingMail = { from: { name: null, address: 'a@zoho.com' }, to: 'danny@acme.com', subject: 'Hi', html: '<p>Hi</p>', text: 'Hi', messageId: '<one@zoho.com>' };
    expect(await keepSentCopy({ host: 'smtp.gmail.com', user: 'a', pass: 'b' }, mail, 0)).toBe('skipped');
    expect(await keepSentCopy({ host: 'smtp.zoho.com', user: 'a', pass: 'b' }, mail, 0)).toBe('added');
    imap.put('[Gmail]/Sent Mail', { messageId: '<one@zoho.com>' });
    expect(await keepSentCopy({ host: 'smtp.zoho.com', user: 'a', pass: 'b' }, mail, 0)).toBe('there');
  });
});
