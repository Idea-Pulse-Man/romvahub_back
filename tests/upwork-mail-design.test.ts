/**
 * PLAN.md §4 (2026-12-19): website styles with a brand and work cards, the AI's free design (several designs), the
 * edit tools' hand edit, colors, brand styles, and Compose's queue. No real mail server or AI: both are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { providers } from '../src/ai/web-search/index.js';
import { BUILTIN_STYLES, fillStyle, type EmailParts } from '../src/upwork/mail-styles.js';
import { addedWords, cleanEmailHtml, styleFromEmail } from '../src/upwork/mail-clean.js';
import { heroPicture, splitLetter } from '../src/upwork/mail-website.js';
import { recolor } from '../src/upwork/mail-colors.js';
import { htmlDesigns } from '../src/upwork/proposal-text.js';
import { mailSenders, type OutgoingMail } from '../src/upwork/upwork-mailboxes.js';
import { sendDue } from '../src/upwork/mail-compose.js';
import { createUser, keyOn, type TestUser } from './helpers.js';

const PARTS: EmailParts = {
  subject: 'Your dashboard',
  letter: 'Hi Justin,\n\nI can build it.\n\nBest Regards',
  bidder: 'Alex Smith',
  bidderCountry: 'Poland',
  client: 'Justin',
  clientLocation: null,
  address: '12 Main St',
  optOut: 'Reply "no".',
  brand: { name: 'Alex Dev', color: '#123456', accent: '#654321', bg: '#fafafa', text: '#111111', soft: '#eeeeee', font: 'Arial', buttonShape: 'pill', logoUrl: null, website: null, bookingUrl: 'https://cal.com/alex' },
  cards: [{ title: 'VoPay', caption: 'Similar to what you need', link: 'https://vopay.com', image: 'https://romva.space/api/upwork/mail-images/x.jpg', description: null }],
};

describe('website look, the cleaner, colors and designs', () => {
  it('fills a website style with the brand, the work cards and the booking button; the cleaner keeps it safe', () => {
    const html = fillStyle(BUILTIN_STYLES.find((style) => style.key === 'web-banner')!.html, PARTS);
    expect(html).not.toMatch(/\{\{\s*\w+\s*\}\}/);
    expect(html).toContain('background:#123456');
    expect(html).toContain('Similar to what you need');
    expect(html).toMatch(/href="https:\/\/cal\.com\/alex"[^>]*>Book a 15-min call/);
    expect(recolor(html, { '#123456': '#ff0000' })).not.toContain('#123456');

    const dirty = '<html><body><script>x()</script><p onclick="x()">Hi</p><img src="http://a.com/p.png"><div data-romva-footer="1">old</div></body></html>';
    const clean = cleanEmailHtml(dirty);
    expect(clean).not.toMatch(/script|onclick|data-romva-footer/);
    expect(clean).toContain('src="https://a.com/p.png"');
    expect(addedWords('<html><body><h2>How I would build it</h2><p>I can build it.</p></body></html>', [PARTS.letter])).toEqual(['How I would build it']);

    const answer = '===BEGIN===\n===DESIGN 1===\n<html><body>A</body></html>\n===DESIGN 2===\n<!doctype html><html><body>B</body></html>\n===END===';
    expect(htmlDesigns(answer)).toEqual(['<html><body>A</body></html>', '<!doctype html><html><body>B</body></html>']);
    // One email with a doctype is one design, not an empty "<!doctype html>" + the email (2026-12-20).
    expect(htmlDesigns('===BEGIN===\n```html\n<!doctype html>\n<html><body>A</body></html>\n```\n===END===')).toEqual(['<!doctype html>\n<html><body>A</body></html>']);
  });

  it('turns a job’s email into a style: the letter one {{body}}, the title and the name places (2026-12-20)', () => {
    const letter = 'Hi Justin,\n\nI have built three sales dashboards in React.\n\nI would start with the data model this week.\n\nBest Regards,\nAlex Smith';
    const email =
      '<html><head><title>Your dashboard</title></head><body><table><tr><td><h1>Your dashboard</h1></td></tr><tr><td>' +
      '<p>Hi Justin,</p><p>I have built three sales dashboards in React.</p><h2>How I would build it</h2>' +
      '<p>I would start with the data model this week.</p><p>Best Regards,<br>Alex Smith</p></td></tr>' +
      '<tr><td><img src="https://a.com/x.png" alt="Work"></td></tr></table><div data-romva-footer="1">Alex Smith, Poland</div></body></html>';
    const style = styleFromEmail(email, { letter, subject: 'Your dashboard', bidder: 'Alex Smith' })!;
    expect(style.match(/\{\{body\}\}/g)).toHaveLength(1);
    expect(style).toContain('<h1>{{title}}</h1>');
    expect(style).toContain('https://a.com/x.png');
    expect(style).not.toMatch(/sales dashboards|data model|How I would build|data-romva-footer/);
    expect(fillStyle(style, { ...PARTS, letter: 'Hi Sam,\n\nA new letter.' })).toContain('A new letter.');
    expect(styleFromEmail('<html><body><p>Nothing of the letter</p></body></html>', { letter, subject: null, bidder: null })).toBeNull();
  });

  it('the website look (2026-12-20): a hero with a background picture, the letter in sections, a milestone timeline', async () => {
    const letter = [
      'Hi Guillaume,',
      'I would reconcile every payout.',
      'I previously worked on On My Way.',
      'iOS: https://apps.apple.com/x',
      "I'd store amounts in fils.",
      'Milestone 1 ($3,500, 2 weeks): Ledger.',
      'Open to a short call?',
      'Best Regards,\nAlex Smith',
    ].join('\n\n');
    const split = splitLetter(letter);
    expect([split.greeting, split.lead, split.signoff]).toEqual(['Hi Guillaume,', 'I would reconcile every payout.', 'Best Regards,\nAlex Smith']);
    expect(split.sections.map((one) => one.kind)).toEqual(['work', 'approach', 'plan', 'next']);
    const html = fillStyle(BUILTIN_STYLES.find((style) => style.key === 'web-landing')!.html, { ...PARTS, letter });
    expect(html).toMatch(/background-image:url\('[^']*\/api\/upwork\/mail-images\/hero\/123456-654321\.jpg'\)/);
    expect(html).toContain('Plan and milestones');
    expect(html).toContain('>$3,500</span>');
    expect(html.match(/Alex Smith<\/p>/g)).toHaveLength(1);
    // 2026-12-22: no long "How I'd build it": a card per topic, steps, and the time and price with the figure big.
    const long = [
      'Hi Guillaume,',
      'I would move the dashboard.',
      "For authentication, I'd use Entra ID.",
      'Security would include encrypted transfers.',
      "I'd start by reviewing the dashboard. Then I'd move one workflow.",
      'Estimated delivery is 5–7 weeks, with 2–3 integrations.',
      'The project cost is $7,000–$9,500 USD.',
      'Hosting should be around $60–$200/month. Maintenance would be $250/month.',
      "I'm available 30 hours a week.",
      'Could we have a call about the first milestone?',
    ].join('\n\n');
    expect(splitLetter(long).sections.map((one) => [one.kind, one.paragraphs.length])).toEqual([['approach', 2], ['plan', 1], ['terms', 4], ['next', 1]]);
    // The work is the first section wherever the letter has it, also when it is only the work cards (2026-12-22).
    expect(splitLetter(letter.replace('I previously worked on On My Way.', "I'd reuse the API.")).sections.map((one) => one.kind)).toEqual(['work', 'approach', 'plan', 'next']);
    const cards = fillStyle(BUILTIN_STYLES.find((style) => style.key === 'web-landing')!.html, { ...PARTS, letter: long });
    expect(/<h2[^>]*>([^<]*)</.exec(cards)?.[1]).toBe('Work');
    for (const title of ['Authentication', 'Security', 'Timeline, price and availability', 'Running costs', 'Plan']) expect(cards).toMatch(new RegExp(`<h[23][^>]*>${title}</h`));
    for (const figure of ['5–7 weeks', '$7,000–$9,500 USD', '$60–$200/month', '30 hours a week']) expect(cards).toContain(`>${figure}</div>`);
    expect(cards).toContain('Then I&#39;d move one workflow.');
    const picture = await heroPicture('123456-654321.jpg');
    expect(picture?.subarray(0, 2).toString('hex')).toBe('ffd8');
  });
});

describe('free design, hand edit, brands and Compose', () => {
  let user: TestUser;
  let sent: OutgoingMail[];
  const original = { ...mailSenders };

  beforeEach(async () => {
    user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER', pageAccess: ['htmlStyle'] } });
    await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
    sent = [];
    mailSenders.smtpCheck = async () => undefined;
    mailSenders.smtp = async (_login, mail) => (sent.push(mail), { messageId: '<m@test>' });
    await prisma.userServiceKey.create({ data: { userId: user.id, service: 'openai', keyEncrypted: encryptSecret('sk-test-1234'), last4: '1234' } });
    await keyOn(user.id, 'chatgpt', ['proposalHtml']);
  });
  afterEach(() => {
    Object.assign(mailSenders, original);
    delete providers.chatgpt;
    vi.restoreAllMocks();
  });

  it('free design makes 2 designs; one is picked; a hand edit wins until the letter changes; brands and colors', async () => {
    providers.chatgpt = {
      ask: async () => '===BEGIN===\n===DESIGN 1===\n<html><body><p>Hi Justin, one.</p></body></html>\n===DESIGN 2===\n<html><body><p style="color:#abcdef">Hi Justin, two.</p></body></html>\n===END===',
      check: async () => ({}),
    };
    const job = { upworkId: `~03${Date.now()}`, url: `https://www.upwork.com/jobs/~03${Date.now()}`, title: 'Dashboard', description: 'A dashboard.', clientName: 'Justin' };
    const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job] }).expect(200)).body.jobs[0].id as string;
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/2`).send({ text: 'Hi Justin,\n\nI can build it.\n\nBest Regards', subject: 'Your dashboard' }).expect(200);
    const brand = (await user.agent.post('/api/upwork/me/brands').send({ name: 'Mine', colors: { main: '#123456' }, bookingUrl: 'cal.com/alex' }).expect(200)).body;
    expect(brand.mine[0]).toMatchObject({ name: 'Mine', isDefault: true, bookingUrl: 'https://cal.com/alex' });

    // No HTML prompt of their own yet (12-23): asked for first.
    const asked = await user.agent.post(`/api/upwork/jobs/${id}/proposal/html/generate`).send({ mode: 'free', designs: 2 }).expect(400);
    expect(asked.body.error).toMatchObject({ code: 'PROMPT_MISSING', data: { key: 'website' } });
    await user.agent.put('/api/upwork/me/prompts').send({ website: 'Design it plainly.' }).expect(200);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/html/generate`).send({ mode: 'free', designs: 2 }).expect(200);
    const emailOf = async () => (await user.agent.get(`/api/upwork/jobs/${id}/proposal/email`).expect(200)).body;
    await vi.waitFor(async () => expect((await emailOf()).ai.made).toBe(true), { timeout: 5000, interval: 30 });
    let email = await emailOf();
    expect(email).toMatchObject({ by: 'free', design: 0, brand: { name: 'Mine' } });
    expect(email.designs).toHaveLength(2);
    email = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/style`).send({ design: 1 }).expect(200)).body;
    expect(email.html).toContain('Hi Justin, two.');
    expect(email.colors.map((c: { color: string }) => c.color)).toContain('#abcdef');

    email = (await user.agent.post(`/api/upwork/jobs/${id}/proposal/recolor`).send({ map: { '#abcdef': '#ff0000' } }).expect(200)).body;
    expect(email.edit).toEqual({ has: true, outOfDate: false });
    expect(email.html).toContain('#ff0000');
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/2`).send({ text: 'Hi Justin,\n\nA new letter.' }).expect(200);
    email = await emailOf();
    expect(email.problems).toContain('Your edit is on an older letter: keep it, or make the email again.');
    email = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/html/edit`).send({ keep: true }).expect(200)).body;
    expect(email.edit.outOfDate).toBe(false);
    email = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/html/edit`).send({ html: null }).expect(200)).body;
    expect(email.edit.has).toBe(false);

    // Send test to me: to the mailbox itself, or to the address picked (2026-12-20).
    const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/test`).send({ mailboxId: box.id }).expect(200);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/test`).send({ mailboxId: box.id, to: 'Me@Outlook.com' }).expect(200);
    expect(sent.map((mail) => [mail.to, mail.subject])).toEqual([['alex@gmail.com', '[Test] Your dashboard'], ['me@outlook.com', '[Test] Your dashboard']]);
  });

  it('Compose: the AI writes the words; one email each with their name; a pause between them; the daily limit', async () => {
    providers.chatgpt = { ask: async () => '===BEGIN===\nTitle: Quick hello\n\nHi {{name}},\n\nI build dashboards.\n\nBest Regards,\nAlex\n===END===', check: async () => ({}) };
    const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
    let draft = (await user.agent.post('/api/upwork/mail/drafts').send({ to: [{ email: 'danny@acme.com', name: 'Danny Ray' }, { email: 'sophia@acme.com', name: null }], brief: 'Say hi.', styleKey: 'us-cold' }).expect(200)).body;
    await user.agent.post(`/api/upwork/mail/drafts/${draft.id}/ai`).send({ what: 'words' }).expect(200);
    await vi.waitFor(async () => expect((await user.agent.get(`/api/upwork/mail/drafts/${draft.id}`).expect(200)).body.subject).toBe('Quick hello'), { timeout: 5000, interval: 30 });
    draft = (await user.agent.get(`/api/upwork/mail/drafts/${draft.id}`).expect(200)).body;
    expect(draft.html).toContain('Hi Danny,');

    draft = (await user.agent.post(`/api/upwork/mail/drafts/${draft.id}/send`).send({ mailboxId: box.id }).expect(200)).body;
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 3000, interval: 30 });
    expect(sent[0]).toMatchObject({ to: 'danny@acme.com', subject: 'Quick hello' });
    expect(sent[0]!.html).toContain('Hi Danny,');
    // The second waits for the mailbox's gap (PLAN.md §7: 5 min); at its time it goes, with "there" for no name.
    await sendDue(new Date(Date.now() + 100_000));
    expect(sent).toHaveLength(1);
    // 7 minutes: the gap is 5 ± 1 random minutes. Again until it goes: the queue skips a call while the Send's own run is busy.
    await vi.waitFor(async () => {
      await sendDue(new Date(Date.now() + 7 * 60_000));
      expect(sent).toHaveLength(2);
    }, { timeout: 3000, interval: 50 });
    expect(sent[1]).toMatchObject({ to: 'sophia@acme.com' });
    expect(sent[1]!.text).toContain('Hi there,');
    expect((await user.agent.get(`/api/upwork/mail/drafts/${draft.id}`).expect(200)).body).toMatchObject({ status: 'sent', queue: { sent: 2 } });

    // Over the daily limit: the next one waits.
    await user.agent.put('/api/upwork/me/mail').send({ dailyLimit: 2 }).expect(200);
    const next = (await user.agent.post('/api/upwork/mail/drafts').send({ to: [{ email: 'ali@acme.com' }], subject: 'Hi', text: 'Hi {{name}},\n\nHello.', styleKey: 'us-cold' }).expect(200)).body;
    await user.agent.post(`/api/upwork/mail/drafts/${next.id}/send`).send({ mailboxId: box.id }).expect(200);
    await sendDue(new Date(Date.now() + 12 * 60_000));
    expect(sent).toHaveLength(2);
    await vi.waitFor(async () => expect((await user.agent.get(`/api/upwork/mail/drafts/${next.id}`).expect(200)).body.queue.items[0].message).toMatch(/Daily limit \(2\)/), { timeout: 3000, interval: 50 });
  });
});
