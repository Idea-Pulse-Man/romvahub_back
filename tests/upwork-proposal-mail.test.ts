/**
 * The proposal by email (PLAN.md §1 phase 2): the HTML styles and the US cold-email footer, Apply from a mailbox
 * to an email found for the job, and the AI's HTML (step 5). No real mail server: `mailSenders` is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { providers, type Turn } from '../src/ai/web-search/index.js';
import { FREE_MAIL } from '../src/upwork/contact-text.js';
import { imapHostOf } from '../src/upwork/mail-imap.js';
import { BUILTIN_STYLES, emailText, fillStyle, withFooter, type EmailParts } from '../src/upwork/mail-styles.js';
import { cleanSignature } from '../src/upwork/mail-signature.js';
import { mailSenders, type OutgoingMail } from '../src/upwork/upwork-mailboxes.js';
import { sendDue } from '../src/upwork/mail-compose.js';
import { googleCalls, saveGoogleSettings, type GmailOutgoing } from '../src/mail/google.js';
import { stepTwoData } from '../src/upwork/proposal-text.js';
import { createUser, keyOn, type TestUser } from './helpers.js';

const PARTS: EmailParts = {
  subject: 'A <dashboard> in 2 weeks',
  letter: 'Hi Justin,\n\nSee https://example.com/demo.\nThanks.\n\nBest Regards',
  bidder: 'Alex Smith',
  bidderCountry: 'Poland',
  client: 'Justin',
  clientLocation: 'Atlanta, United States',
  address: '12 Main St, Austin, TX 78701',
  optOut: 'Not interested? Reply "no" and I won\'t email you again.',
};

describe('HTML styles and the US cold-email footer', () => {
  it('fills the places, keeps the letter and always adds the footer', () => {
    const html = fillStyle(BUILTIN_STYLES.find((style) => style.key === 'simple-card')!.html, PARTS);
    expect(html).toContain('A &lt;dashboard&gt; in 2 weeks');
    expect(html).toContain('<a href="https://example.com/demo" style="color:#1a56db;">https://example.com/demo</a>.<br>Thanks.');
    expect(html).toContain('12 Main St, Austin, TX 78701');
    expect(html).not.toMatch(/\{\{\s*\w+\s*\}\}/);
    // A style without places: the letter, then the footer, before </body>.
    const bare = fillStyle('<html><body><h1>Mine</h1></body></html>', PARTS);
    expect(bare.indexOf('<h1>Mine</h1>')).toBeLessThan(bare.indexOf('Hi Justin,'));
    expect(bare.indexOf('Hi Justin,')).toBeLessThan(bare.indexOf('data-romva-footer'));
    // The AI's HTML gets the footer too.
    expect(withFooter('<html><body><p>Styled.</p></body></html>', PARTS)).toMatch(/<p>Styled\.<\/p><div data-romva-footer="1"[^>]*>Alex Smith, Poland<br>12 Main St/);
    // 2026-12-18: a letter signed with the bidder's name: the style's name under it is the only one, and so in the text.
    const signed = { ...PARTS, letter: 'Hi Justin,\n\nBest Regards,\nAlex Smith' };
    expect(fillStyle(BUILTIN_STYLES[0]!.html, signed)).toMatch(/Best Regards,<\/p>\n<p style="margin:0;">Alex Smith<\/p>/);
    expect(emailText(signed).match(/Alex Smith/g)).toHaveLength(2);
  });

  it('the unsubscribe link on: the last line is "click here", a mailto to the sending mailbox, instead of the opt-out line', () => {
    const on = { ...PARTS, unsubscribeTo: 'alex@example.com' };
    const html = fillStyle(BUILTIN_STYLES[0]!.html, on);
    expect(html).toContain(
      'If you&#39;re not interested, please <a href="mailto:alex@example.com?subject=Unsubscribe&amp;body=Please%20remove%20me%20from%20your%20contact%20list."',
    );
    expect(html).toMatch(/>click here<\/a> and I won&#39;t email you again\.<\/div>/);
    expect(html).not.toContain('Reply &quot;no&quot;');
    expect(emailText(on)).toMatch(/click this link and I won't email you again: mailto:alex@example\.com\?subject=Unsubscribe&body=/);
  });

  it('the job’s WhatsApp number (2026-12-29): under the address, and before the signature’s own', () => {
    const own = { ...PARTS, address: '1 Main St', whatsapp: '+63 900 111 2222' };
    const link = '<a href="https://wa.me/639001112222"';
    expect(withFooter('<html><body></body></html>', own)).toContain(`1 Main St<br>WhatsApp ${link}`);
    expect(emailText(own)).toContain('1 Main St\nWhatsApp +63 900 111 2222\n');
    const signature = cleanSignature({ bidder: 'Alex Smith', whatsapp: '+48 600 100 200' });
    expect(withFooter('<html><body></body></html>', { ...own, signature })).toContain(link);
    expect(withFooter('<html><body></body></html>', { ...own, whatsapp: '', signature })).toContain('wa.me/48600100200');
  });

  it('a bidder with a signature (2026-12-23): role, phones, website and banner in place of the name and address lines', () => {
    const signature = cleanSignature({ bidder: 'Alex Smith', title: 'Director', address: 'Level 3\nPO Box 1', phone: '+48 (0) 22 100', whatsapp: '+48 600 100 200', website: 'smithlabs.example', banner: 'https://a.example/b.png' });
    const signed = { ...PARTS, signature };
    const html = withFooter('<html><body><p>Styled.</p></body></html>', signed);
    expect(html).toContain('<div data-romva-footer="1"');
    expect(html).toContain('>Director</div>');
    expect(html).toContain('Level 3<br>PO Box 1<br>Poland');
    expect(html).toContain('href="tel:+4822100"');
    expect(html).toContain('WhatsApp <a href="https://wa.me/48600100200"');
    expect(html).not.toContain('alex@example.com');
    expect(html).toContain('<a href="https://smithlabs.example"');
    expect(html).toContain('src="https://a.example/b.png"');
    expect(html).toContain('Reply &quot;no&quot;');
    expect(html).not.toContain('12 Main St');
    expect(emailText(signed)).toContain('Alex Smith\nDirector\nLevel 3\nPO Box 1\nPoland\nT +48 (0) 22 100\nWhatsApp +48 600 100 200\nsmithlabs.example');
    expect(() => cleanSignature({ bidder: 'A', website: 'javascript:alert(1)' })).toThrow();
    // The "logo" look: the logo, a line, and an icon a row; a WhatsApp number without its country code is no link.
    const look = withFooter('<html><body></body></html>', { ...PARTS, signature: cleanSignature({ ...signature, layout: 'logo', logo: 'https://a.example/logo.png', whatsapp: '0600 100 200' }) });
    expect(look).toMatch(/src="https:\/\/a\.example\/logo\.png".*border-left:1px solid.*>Alex Smith<.*>Director<.*icon\/phone\.png.*tel:\+4822100.*icon\/whatsapp\.png.*icon\/place\.png.*icon\/link\.png.*b\.png/s);
    expect(look).not.toMatch(/wa\.me|icon\/mobile/);
    expect(() => cleanSignature({ bidder: 'A', logo: 'http://a.example/logo.png' })).toThrow('https');
  });
});

describe('Apply and the AI’s HTML', () => {
  let user: TestUser;
  let sent: OutgoingMail[];
  const original = { ...mailSenders };

  beforeEach(async () => {
    user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER', pageAccess: ['htmlStyle'] } });
    await prisma.upworkUserSettings.create({ data: { userId: user.id, proposalDefaults: true } });
    await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
    sent = [];
    mailSenders.smtpCheck = async () => undefined;
    mailSenders.smtp = async (_login, mail) => {
      sent.push(mail);
      return { messageId: '<m1@test>' };
    };
  });
  afterEach(() => {
    Object.assign(mailSenders, original);
    delete providers.chatgpt;
    vi.restoreAllMocks();
  });

  /** A job with the client's email, a letter with its title on step 2, and a bidder. */
  async function readyJob(): Promise<string> {
    const job = { upworkId: `~03${Date.now()}`, url: `https://www.upwork.com/jobs/~03${Date.now()}`, title: 'Dashboard', description: 'A React dashboard.', clientName: 'Justin', clientCity: 'Atlanta', clientCountry: 'United States' };
    const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job] }).expect(200)).body.jobs[0].id as string;
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Justin', email: 'justin@acme.com' }).expect(200);
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/2`).send({ text: 'Hi Justin,\n\nI can build it.\n\nBest Regards', subject: 'Your sales dashboard' }).expect(200);
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Alex Smith', country: 'Poland' }).expect(200);
    return id;
  }
  const emailOf = async (id: string) => (await user.agent.get(`/api/upwork/jobs/${id}/proposal/email`).expect(200)).body;
  /** PLAN.md §7: no gap, so a second email goes at once. */
  const noGap = async (boxId: string) => user.agent.put(`/api/upwork/me/mailboxes/${boxId}/gap`).send({ minutes: 0 }).expect(200);

  it('keeps a signature per bidder, shows it before saving, and takes it out (2026-12-23)', async () => {
    const body = { bidder: 'Alex Smith', title: 'Director' };
    expect((await user.agent.post('/api/upwork/me/signature/preview').send(body).expect(200)).body.html).toContain('Director');
    expect((await user.agent.put('/api/upwork/me/signature').send(body).expect(200)).body.signatures).toHaveLength(1);
    const again = (await user.agent.put('/api/upwork/me/signature').send({ bidder: 'alex smith', title: 'CTO' }).expect(200)).body.signatures;
    expect(again.map((one: { title: string }) => one.title)).toEqual(['CTO']);
    expect((await user.agent.delete('/api/upwork/me/signature').query({ bidder: 'Alex Smith' }).expect(200)).body.signatures).toEqual([]);
  });

  it('Murena (2026-12-22): its own servers for sending and the Inbox; murena.io is mail anyone can open', async () => {
    let login: unknown;
    mailSenders.smtpCheck = async (asked) => void (login = asked);
    const { mailboxes } = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'murena', address: 'Alex@murena.io', password: 'my pass word' }).expect(200)).body;
    expect(login).toEqual({ host: 'mail.ecloud.global', port: 587, secure: false, user: 'alex@murena.io', pass: 'my pass word' });
    expect(mailboxes).toMatchObject([{ kind: 'smtp', provider: 'murena', address: 'alex@murena.io' }]);
    mailSenders.smtpCheck = async () => Promise.reject(Object.assign(new Error('535'), { code: 'EAUTH', response: '535 5.7.8 Error: authentication failed' }));
    const refused = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'murena', address: 'Alex@murena.io', password: 'abcde-fghij' }).expect(400)).body;
    expect(JSON.stringify(refused)).toContain('the address or the password was refused (the server said: “535 5.7.8 Error: authentication failed”). Use the main password');
    expect(imapHostOf({ provider: 'murena', smtpHost: 'mail.ecloud.global' })).toBe('mail.ecloud.global');
    expect(['murena.io', 'e.email', 'gmail.com', 'acme.email'].map((host) => FREE_MAIL.test(host))).toEqual([true, true, true, false]);
  });

  it('sends the final letter from a mailbox in the US cold-email style, marks the job Applied, never to "No more emails"', async () => {
    const id = await readyJob();
    let email = await emailOf(id);
    expect(email.emails).toEqual(['justin@acme.com']);
    expect(email.problems).toEqual(['Add a mailbox to send from.']);

    const boxes = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'Alex@Gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes;
    expect(boxes).toMatchObject([{ address: 'alex@gmail.com', kind: 'smtp', provider: 'gmail', isDefault: true }]);
    expect(JSON.stringify(boxes)).not.toContain('abcd');
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Alex Smith', country: 'Poland', address: '12 Main St, Austin, TX 78701' }).expect(200);

    email = (await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: boxes[0].id, to: 'justin@acme.com' }).expect(200)).body;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: 'justin@acme.com',
      subject: 'Your sales dashboard',
      from: { name: 'Alex Smith', address: 'alex@gmail.com' },
    });
    expect(sent[0]!.headers?.['List-Unsubscribe']).toContain('<mailto:alex@gmail.com?subject=unsubscribe>');
    expect(sent[0]!.messageId).toMatch(/^<[0-9a-f-]+@gmail\.com>$/);
    expect(sent[0]!.html).toContain('I can build it.');
    expect(sent[0]!.html).toContain('12 Main St, Austin, TX 78701');
    expect(sent[0]!.text).toContain('--\nAlex Smith, Poland\n12 Main St');
    expect(email.sent).toMatchObject([{ to: 'justin@acme.com', from: 'alex@gmail.com', subject: 'Your sales dashboard' }]);
    expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.status).toBe('applied');

    // Only an email found for the job, and never one marked "No more emails".
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: boxes[0].id, to: 'someone@else.com' }).expect(400);
    await user.agent.post('/api/upwork/me/no-more-emails').send({ email: 'justin@acme.com' }).expect(200);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: boxes[0].id, to: 'justin@acme.com' }).expect(400);
    expect(sent).toHaveLength(1);
  });

  it('Follow up (2026-12-20): as the same bidder, from the same mailbox, to the same people, "Re: " the subject', async () => {
    const id = await readyJob();
    const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
    await noGap(box.id);
    expect((await emailOf(id)).followUp).toBeNull();
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/follow-up/send`).send({ text: 'Hi' }).expect(400);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: box.id }).expect(200);
    // The job's bidder changes later: the follow-up still goes as the one who bid.
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Other Person', country: 'Spain' }).expect(200);
    let email = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/follow-up`).send({ text: 'Hi Justin,\n\nA quick idea for the dashboard.\n\nBest Regards' }).expect(200)).body;
    expect(email.followUp).toMatchObject({ subject: 'Re: Your sales dashboard', from: 'alex@gmail.com', bidderName: 'Alex Smith', bidderCountry: 'Poland', to: ['justin@acme.com'], sent: 0, problem: null });
    expect(email.followUp.text).toContain('A quick idea');

    email = (await user.agent.post(`/api/upwork/jobs/${id}/proposal/follow-up/send`).send({}).expect(200)).body;
    expect(sent[1]).toMatchObject({ to: 'justin@acme.com', subject: 'Re: Your sales dashboard', from: { name: 'Alex Smith', address: 'alex@gmail.com' } });
    expect(sent[1]!.text).toContain('A quick idea for the dashboard.');
    expect(email.sent[0]).toMatchObject({ kind: 'followup', bidderName: 'Alex Smith', bidderCountry: 'Poland' });
    expect(email.sent[1]).toMatchObject({ kind: 'proposal', bidderName: 'Alex Smith', bidderCountry: 'Poland' });
    expect(email.followUp).toMatchObject({ text: '', sent: 1 });
  });

  it('PLAN.md §6: Inbox first sends a website look as the plain letter; the follow-up answers it and carries the design; warm-up', async () => {
    const id = await readyJob();
    const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
    await noGap(box.id);
    expect(box.warmup).toMatchObject({ day: 1, limit: 10, sent: 0 });
    // Off by default (2026-12-21): the style picked is the style sent.
    let email = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/style`).send({ style: 'web-landing' }).expect(200)).body;
    expect(email.inboxFirst).toMatchObject({ on: false, designed: true, html: null });
    await user.agent.put('/api/upwork/me/mail').send({ firstPlain: true }).expect(200);
    email = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/style`).send({ style: 'web-landing' }).expect(200)).body;
    expect(email.inboxFirst).toMatchObject({ on: true, designed: true });
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: box.id }).expect(200);
    expect(sent[0]!.html).toBe(email.inboxFirst.html);
    expect(sent[0]!.html).not.toContain('<table');

    await user.agent.put(`/api/upwork/jobs/${id}/proposal/follow-up`).send({ text: 'Hi Justin,\n\nA quick idea.\n\nBest Regards' }).expect(200);
    email = (await user.agent.post(`/api/upwork/jobs/${id}/proposal/follow-up/send`).send({}).expect(200)).body;
    expect(sent[1]).toMatchObject({ inReplyTo: '<m1@test>', references: ['<m1@test>'] });
    expect(sent[1]!.html).toContain('A quick idea.');
    expect(sent[1]!.html).toContain('<table');
    expect(sent[1]!.html.match(/data-romva-footer/g)).toHaveLength(1);

    // Warm-up: day 1 allows 10 emails in 24 hours.
    await prisma.upworkMailSent.createMany({ data: Array.from({ length: 8 }, () => ({ mailboxId: box.id, fromAddress: 'alex@gmail.com', toAddress: 'x@y.com', subject: 's' })) });
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/follow-up`).send({ text: 'Hi again' }).expect(200);
    const refused = await user.agent.post(`/api/upwork/jobs/${id}/proposal/follow-up/send`).send({}).expect(400);
    expect(refused.body.error?.message ?? refused.text).toContain('warming up');
    await user.agent.put(`/api/upwork/me/mailboxes/${box.id}/warmup`).send({ on: false }).expect(200);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/follow-up/send`).send({}).expect(200);
    expect(sent[2]!.references).toEqual(['<m1@test>']);
  });

  it('PLAN.md §7: an email right after another waits for the mailbox’s gap, the server sends it then; Cancel', async () => {
    const first = await readyJob();
    await new Promise((done) => setTimeout(done, 5));
    const id = await readyJob();
    const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
    expect(box.gap).toEqual({ minutes: 5, random: true });
    await user.agent.put(`/api/upwork/me/mailboxes/${box.id}/gap`).send({ random: false }).expect(200);
    await user.agent.post(`/api/upwork/jobs/${first}/proposal/apply`).send({ mailboxId: box.id }).expect(200);
    let email = (await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: box.id }).expect(200)).body;
    expect(sent).toHaveLength(1);
    expect(email.queued).toMatchObject([{ kind: 'proposal', status: 'waiting', from: 'alex@gmail.com', to: 'justin@acme.com' }]);
    expect(new Date(email.queued[0].at).getTime() - Date.now()).toBeGreaterThan(4.5 * 60_000);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: box.id }).expect(400);
    expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.status).not.toBe('applied');
    // The Jobs list says when it goes (instead of Ready).
    const listed = async () => (await user.agent.get('/api/upwork/jobs').expect(200)).body.items.find((one: { id: string }) => one.id === id);
    expect((await listed()).outgoing).toEqual({ kind: 'proposal', status: 'waiting', at: email.queued[0].at, to: 'justin@acme.com' });
    expect((await listed()).emailedAt).toBeNull();
    expect((await user.agent.get('/api/upwork/me/mailboxes').expect(200)).body.mailboxes[0].queue).toEqual({ waiting: 1, next: email.queued[0].at, until: email.queued[0].at });

    await sendDue(new Date(Date.now() + 6 * 60_000));
    expect(sent).toHaveLength(2);
    email = await emailOf(id);
    expect(email.queued).toEqual([]);
    expect(email.sent[0]).toMatchObject({ kind: 'proposal', from: 'alex@gmail.com' });
    expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body).toMatchObject({ status: 'applied', outgoing: null, emailedAt: email.sent[0].sentAt });

    // A follow-up waits too, and Cancel drops it.
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/follow-up`).send({ text: 'Hi Justin,\n\nA quick idea.' }).expect(200);
    email = (await user.agent.post(`/api/upwork/jobs/${id}/proposal/follow-up/send`).send({}).expect(200)).body;
    expect(email.queued).toMatchObject([{ kind: 'followup', status: 'waiting' }]);
    expect(email.followUp.problem).toContain('queued');
    email = (await user.agent.delete(`/api/upwork/jobs/${id}/proposal/queue`).expect(200)).body;
    expect(email.queued).toEqual([]);
    expect(sent).toHaveLength(2);
  });

  it('sends to the right person’s emails by default, or to several picked people in one email: "Hi Danny and Sophia,"', async () => {
    const id = await readyJob();
    const link = await prisma.upworkJobUser.findUniqueOrThrow({ where: { id }, select: { jobId: true } });
    const person = (pid: string, name: string, emails: string[], right = false) => ({ id: pid, name, right, contact: { status: 'done', info: { name, email: emails[0], emails } } });
    const people = [person('p1', 'Danny Ray', ['danny@acme.com']), person('p2', 'Sophia Lee', ['sophia@acme.com', 'sophia.lee@acme.com'])];
    await prisma.upworkJob.update({ where: { id: link.jobId }, data: { people } });
    expect((await emailOf(id)).to).toEqual(['danny@acme.com']); // nobody chosen: the first person's
    people[1]!.right = true;
    await prisma.upworkJob.update({ where: { id: link.jobId }, data: { people } });
    expect((await emailOf(id)).to).toEqual(['sophia@acme.com', 'sophia.lee@acme.com']); // the chosen person's, all

    const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
    await noGap(box.id);
    const email = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/email/to`).send({ to: ['danny@acme.com', 'sophia@acme.com'] }).expect(200)).body;
    expect(email.text).toMatch(/^Hi Danny and Sophia,\n/);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: box.id }).expect(200);
    expect(sent.at(-1)).toMatchObject({ to: 'danny@acme.com, sophia@acme.com' });
    expect(sent.at(-1)!.html).toContain('Hi Danny and Sophia,');
    // Run all + Apply by email with nothing left to run: the email goes out at once.
    for (const step of [3, 4]) await user.agent.put(`/api/upwork/jobs/${id}/proposal/${step}`).send({ text: 'Hi Justin,\n\nI can build it.\n\nBest Regards', subject: 'Your sales dashboard' }).expect(200);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({ reference: false, applyFrom: box.id }).expect(200);
    expect(sent).toHaveLength(2);
  });

  it('Gmail by Google sign-in (2026-12-19): saved from Google’s redirect; Apply sends through the Gmail API', async () => {
    const id = await readyJob();
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Alex Smith', country: 'Poland', address: '12 Main St, Austin, TX 78701' }).expect(200);
    await saveGoogleSettings({ clientId: 'cid.apps.googleusercontent.com', clientSecret: 'shh' });
    const gmail: GmailOutgoing[] = [];
    vi.spyOn(googleCalls, 'tokensFromCode').mockResolvedValue({ accessToken: 'at', refreshToken: 'rt', expiresAt: Date.now() + 3_600_000 });
    vi.spyOn(googleCalls, 'me').mockResolvedValue({ address: 'Alex@Gmail.com', displayName: 'Alex S' });
    vi.spyOn(googleCalls, 'send').mockImplementation(async (_token, mail) => (gmail.push(mail), { messageId: 'g1', threadId: 't1' }));

    const { url } = (await user.agent.post('/api/upwork/me/mailboxes/google').send({}).expect(200)).body;
    expect(url).toContain('gmail.send');
    const state = new URL(url).searchParams.get('state')!;
    const back = await user.agent.get('/api/mail/google/callback').query({ state, code: 'c1', scope: 'email https://www.googleapis.com/auth/gmail.send' }).expect(302);
    expect(back.headers.location).toContain('mail=connected&service=Gmail');
    const box = (await user.agent.get('/api/upwork/me/mailboxes').expect(200)).body.mailboxes[0];
    expect(box).toMatchObject({ kind: 'google', provider: 'gmail', address: 'alex@gmail.com' });

    await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: box.id, to: 'justin@acme.com' }).expect(200);
    expect(gmail[0]).toMatchObject({ from: { name: 'Alex Smith', address: 'alex@gmail.com' }, to: 'justin@acme.com' });
    expect(gmail[0]!.headers?.['List-Unsubscribe']).toContain('mailto:alex@gmail.com');
    expect(sent).toHaveLength(0);
  });

  it('phase 3, the mail signed in in the browser: Apply makes a task betaU takes once; only "sent" marks Applied', async () => {
    const id = await readyJob();
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Alex Smith', country: 'Poland', address: '12 Main St, Austin, TX 78701' }).expect(200);
    const box = (await user.agent.post('/api/upwork/me/mailboxes/browser').send({ provider: 'gmail', address: 'Alex@Gmail.com' }).expect(200)).body.mailboxes[0];
    expect(box).toMatchObject({ kind: 'browser', provider: 'gmail', address: 'alex@gmail.com' });

    let email = (await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: box.id, to: 'justin@acme.com' }).expect(200)).body;
    expect(sent).toHaveLength(0);
    expect(email.mailTask).toMatchObject({ status: 'waiting', provider: 'gmail', from: 'alex@gmail.com', to: 'justin@acme.com' });
    expect(email.problems).toContain('betaU is sending this email from Gmail in your browser.');
    // betaU takes it once; a second take (a second click, or two windows) is refused.
    const task = (await user.agent.get(`/api/upwork/mail-tasks/${email.mailTask.id}`).expect(200)).body;
    expect(task).toMatchObject({ subject: 'Your sales dashboard', to: 'justin@acme.com', test: false });
    expect(task.html).toContain('I can build it.');
    await user.agent.get(`/api/upwork/mail-tasks/${email.mailTask.id}`).expect(409);
    expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.status).not.toBe('applied');

    await user.agent.post(`/api/upwork/mail-tasks/${email.mailTask.id}/sent`).send({}).expect(200);
    email = await emailOf(id);
    expect(email.mailTask.status).toBe('sent');
    expect(email.sent).toMatchObject([{ to: 'justin@acme.com', from: 'alex@gmail.com' }]);
    expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.status).toBe('applied');

    // The Test: a task to itself; a failure is kept on the mailbox.
    const test = (await user.agent.post(`/api/upwork/me/mailboxes/${box.id}/test`).expect(200)).body.mailTask;
    expect(test).toMatchObject({ status: 'waiting', to: 'alex@gmail.com' });
    await user.agent.post(`/api/upwork/mail-tasks/${test.id}/failed`).send({ reason: 'Sign in to Gmail first.' }).expect(200);
    expect((await user.agent.get('/api/upwork/me/mailboxes').expect(200)).body.mailboxes[0].lastError).toBe('Sign in to Gmail first.');
  });

  it('PLAN.md §8B betaM: each browser reports its mail; an email goes only to a browser that has it; the gap', async () => {
    const first = await readyJob();
    await new Promise((done) => setTimeout(done, 5));
    const id = await readyJob();
    const report = (betamId: string, name: string, boxes: Array<{ provider: string; address: string }>) =>
      user.agent.post('/api/upwork/betam/browser').send({ betamId, name, mailboxes: boxes }).expect(200);
    const boxes = (await report('browser-home-1', 'Chrome · Home', [{ provider: 'yahoo', address: 'Alex@Yahoo.com' }])).body.mailboxes;
    expect(boxes).toMatchObject([{ provider: 'yahoo', address: 'alex@yahoo.com', connected: [{ name: 'Chrome · Home' }] }]);
    await report('browser-work-2', 'Chrome · Work', [{ provider: 'gmail', address: 'alex@gmail.com' }]);
    const box = boxes[0];
    await user.agent.put(`/api/upwork/me/mailboxes/${box.id}/gap`).send({ random: false }).expect(200);

    const applied = (await user.agent.post(`/api/upwork/jobs/${first}/proposal/apply`).send({ mailboxId: box.id }).expect(200)).body;
    expect(applied.problems).toContain('betaM is sending this email from Yahoo Mail in Chrome · Home.');
    const next = (browser: string) => user.agent.get('/api/upwork/betam/next').query({ browser }).expect(200);
    expect((await next('browser-work-2')).body.task).toBeNull();
    const task = (await next('browser-home-1')).body.task;
    expect(task).toMatchObject({ provider: 'yahoo', from: 'alex@yahoo.com', to: 'justin@acme.com' });
    await user.agent.post(`/api/upwork/mail-tasks/${task.id}/sent`).send({}).expect(200);

    const email = (await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: box.id }).expect(200)).body;
    expect(email.queued).toMatchObject([{ kind: 'proposal', status: 'waiting', from: 'alex@yahoo.com' }]);
    await sendDue(new Date(Date.now() + 6 * 60_000));
    expect((await next('browser-home-1')).body.task).toMatchObject({ provider: 'yahoo', to: 'justin@acme.com' });
  });

  it('the AI’s HTML (step 5) on a key: the footer added; out of date when the letter changes; romva’s free HTML again', async () => {
    const asked: Turn[][] = [];
    providers.chatgpt = {
      ask: async (_key, turns) => {
        asked.push(turns);
        return '===BEGIN===\n```html\n<html><body><p>Hi Justin, styled.</p></body></html>\n```\n===END===';
      },
      check: async () => ({}),
    };
    await prisma.userServiceKey.create({ data: { userId: user.id, service: 'openai', keyEncrypted: encryptSecret('sk-test-1234'), last4: '1234' } });
    await keyOn(user.id, 'chatgpt', ['proposalHtml']);
    const id = await readyJob();
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Alex Smith', country: 'Poland', address: '12 Main St, Austin, TX 78701' }).expect(200);

    const started = await user.agent.post(`/api/upwork/jobs/${id}/proposal/html/generate`).send({}).expect(200);
    expect(started.body.task).toBeNull();
    await vi.waitFor(async () => expect((await emailOf(id)).ai.made).toBe(true), { timeout: 5000, interval: 30 });
    let email = await emailOf(id);
    expect(email).toMatchObject({ by: 'ai', ai: { outOfDate: false, via: 'api' } });
    expect(email.html).toContain('<p>Hi Justin, styled.</p>');
    expect(email.html).toContain('data-romva-footer');
    expect(asked[0]![0]!.text).toContain('### The style (HTML)');

    await user.agent.put(`/api/upwork/jobs/${id}/proposal/2`).send({ text: 'Hi Justin,\n\nA new letter.' }).expect(200);
    email = await emailOf(id);
    expect(email.ai.outOfDate).toBe(true);
    expect(email.problems).toContain('The AI’s HTML is out of date: generate it again, or let romva make it.');

    email = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/style`).send({ by: 'romva', style: 'plain-letter' }).expect(200)).body;
    expect(email).toMatchObject({ by: 'romva', style: { key: 'plain-letter' } });
    expect(email.html).toContain('A new letter.');
  });

  it('Run all + Apply by HTML email with the AI (2026-12-21): the AI makes the HTML, then it goes; the rate goes to step 2', async () => {
    providers.chatgpt = { ask: async () => '===BEGIN===\n<html><body><p>Styled by AI.</p></body></html>\n===END===', check: async () => ({}) };
    await prisma.userServiceKey.create({ data: { userId: user.id, service: 'openai', keyEncrypted: encryptSecret('sk-test-1234'), last4: '1234' } });
    await keyOn(user.id, 'chatgpt', ['proposalHtml']);
    const id = await readyJob();
    const view = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Alex Smith', country: 'Poland', rate: '35' }).expect(200)).body;
    expect(view.bidder).toMatchObject({ rate: '$35/hr' });
    expect(view.steps[1].outOfDate).toBe(false); // typed by hand: no run's inputs to compare
    expect(stepTwoData({ job: { title: 'D', description: 'JD' } as never, bidder: { name: 'Alex', country: null, rate: '$35/hr' } })).toContain('Hourly rate: $35/hr');
    for (const step of [3, 4]) await user.agent.put(`/api/upwork/jobs/${id}/proposal/${step}`).send({ text: 'Hi Justin,\n\nI can build it.\n\nBest Regards', subject: 'Your sales dashboard' }).expect(200);
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/style`).send({ by: 'ai' }).expect(200);
    const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({ reference: false, applyFrom: box.id }).expect(200);
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000, interval: 30 });
    expect(sent[0]!.html).toContain('<p>Styled by AI.</p>');
  });
});
