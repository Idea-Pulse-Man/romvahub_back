/**
 * The Proposal tab (UPWORK-PROPOSAL-PLAN.md): the four steps, the chain, Out of
 * date, Run all, Undo, betaU's window, and "a key runs only where the user puts
 * it" (AI per method).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { providers, type ApiChoice, type AskOptions, type Turn } from '../src/ai/web-search/index.js';
import { capOf, routeFor } from '../src/upwork/methods.js';
import { problemHooks } from '../src/upwork/problems.js';
import {
  ANSWER_FORMAT,
  BIDDER_FORMAT,
  CLIENT_FORMAT,
  KEEP_TITLE,
  NO_BIDDER_FORMAT,
  PROPOSAL_ONLY,
  TITLE_FORMAT,
  splitTitle,
  withSignOff,
  DEFAULT_PROMPTS,
  PROMPT_MAX,
  proposalCheck,
  proposalQuestion,
  proposalResult,
  referenceItems,
  referenceLinks,
  referenceLinksText,
  referenceText,
  splitProposal,
} from '../src/upwork/proposal-text.js';

const FIVE_WORKS = [
  'Here are the closest:',
  '1. **Sales dashboard** — https://github.com/me/dash',
  '   Fits: a React dashboard for a sales team.',
  '2. Shop admin — https://example.com/shop.',
  '   Fits: charts and tables.',
  '3) CRM sync (https://example.com/crm)',
  '4. Invoice app — https://example.com/invoice',
  '5. Landing page — no link',
].join('\n');

// A mobile-app job's answer (the user's sample, 2026-12-07): live apps, each with its website and both stores.
const LIVE_APPS = [
  '1. Ark — Christian Dating (USA)',
  '',
  'Website: https://www.arkdating.app/',
  '',
  'Google Play: https://play.google.com/store/apps/details?id=app.ark.dating',
  '',
  'Apple App Store: https://apps.apple.com/us/app/ark-christian-dating-app/id1671028117',
  '',
  '2. **SALT — Christian Dating (UK)**',
  '- **Website:** [be-salt.com](https://www.be-salt.com/)',
  '- Google Play: https://play.google.com/store/apps/details?id=com.besalt.app',
  'Why: the same swipe-and-match flow.',
].join('\n');

describe('step 1: live products from the web', () => {
  it('reads a mobile app’s website and store links, each with its label', () => {
    const items = referenceItems(LIVE_APPS);
    expect(items.map((item) => [item.n, item.title, item.link])).toEqual([
      [1, 'Ark — Christian Dating (USA)', 'https://www.arkdating.app/'],
      [2, 'SALT — Christian Dating (UK)', 'https://www.be-salt.com/'],
    ]);
    expect(items[0]!.links).toEqual([
      { label: 'Website', url: 'https://www.arkdating.app/' },
      { label: 'Google Play', url: 'https://play.google.com/store/apps/details?id=app.ark.dating' },
      { label: 'Apple App Store', url: 'https://apps.apple.com/us/app/ark-christian-dating-app/id1671028117' },
    ]);
    expect(items[1]!.links.map((link) => link.label)).toEqual(['Website', 'Google Play']);
    expect(items[1]!.text).toContain('Why: the same swipe-and-match flow.');
  });
});

describe('step 1: names and links only', () => {
  it('takes out the Why lines and the utm parts; a Why line with the only link is the website', () => {
    const text = [
      '1. J4JAYS Skincare — handmade skincare store (United Kingdom)',
      'Website: https://j4jayskincare.com/',
      'Why: https://j4jayskincare.com/?utm_source=openai',
      '2. Plumera — skincare store (United States)',
      'Website: [plumeraessentials.com](https://plumeraessentials.com/shop?a=1&utm_source=openai&b=2)',
      '- **Why it matches:** small batches ([site](https://plumeraessentials.com/locations/?utm_source=openai))',
      '3. Root Science — skincare store (United States)',
      'Why: botanical. https://shoprootscience.com/?utm_source=openai.',
    ].join('\n');
    const clean = referenceText(text);
    expect(clean).not.toMatch(/why|utm_/i);
    expect(referenceItems(clean).map((item) => item.links)).toEqual([
      [{ label: 'Website', url: 'https://j4jayskincare.com/' }],
      [{ label: 'Website', url: 'https://plumeraessentials.com/shop?a=1&b=2' }],
      [{ label: 'Website', url: 'https://shoprootscience.com/' }],
    ]);
    expect(referenceText(clean)).toBe(clean);
    expect(referenceText(FIVE_WORKS)).toBe(FIVE_WORKS);
  });
});

describe('step 1: five works to tick', () => {
  it('reads each numbered work with its title and link', () => {
    const items = referenceItems(FIVE_WORKS);
    expect(items.map((item) => [item.n, item.title, item.link])).toEqual([
      [1, 'Sales dashboard', 'https://github.com/me/dash'],
      [2, 'Shop admin', 'https://example.com/shop'],
      [3, 'CRM sync', 'https://example.com/crm'],
      [4, 'Invoice app', 'https://example.com/invoice'],
      [5, 'Landing page — no link', null],
    ]);
    expect(items[0]!.text).toBe('1. **Sales dashboard** — https://github.com/me/dash\n   Fits: a React dashboard for a sales team.');
    expect(items[2]!.links).toEqual([{ label: 'Link', url: 'https://example.com/crm' }]);
    expect(referenceItems('None fits.')).toEqual([]);
  });
});

describe('step 1: Use value gives step 2 only the links', () => {
  it('the ticked works’ links (the first when none is ticked), each with its label', () => {
    expect(referenceLinks(FIVE_WORKS, null)).toEqual([{ label: 'Link', url: 'https://github.com/me/dash' }]);
    expect(referenceLinks(FIVE_WORKS, [2, 4])).toEqual([
      { label: 'Link', url: 'https://example.com/shop' },
      { label: 'Link', url: 'https://example.com/invoice' },
    ]);
    expect(referenceLinksText(referenceLinks(LIVE_APPS, [1, 2]))).toBe(
      [
        'https://www.arkdating.app/',
        'https://play.google.com/store/apps/details?id=app.ark.dating',
        'https://apps.apple.com/us/app/ark-christian-dating-app/id1671028117',
        'https://www.be-salt.com/',
        'https://play.google.com/store/apps/details?id=com.besalt.app',
      ].join('\n'),
    );
  });

  it('a text that is not numbered: each name with its links can be ticked; none: nothing', () => {
    const loose = '**Hansa Group**\nWebsite: https://hansagroup.co.uk/\nDescription: UK builders.\n\nB2 Builders\nWebsite: https://b2builders.com/\nLinkedIn: https://linkedin.com/company/b2\nWebsite: https://harperconstruction.com/';
    expect(referenceItems(loose).map((item) => [item.title, item.links.length])).toEqual([
      ['Hansa Group', 1],
      ['B2 Builders', 2],
      ['harperconstruction.com', 1],
    ]);
    expect(referenceLinks(loose, null)).toEqual([{ label: 'Website', url: 'https://hansagroup.co.uk/' }]);
    expect(referenceLinks('https://a.example/\nhttps://b.example/', [2])).toEqual([{ label: 'Link', url: 'https://b.example/' }]);
    expect(referenceLinks('None of my projects fits.', [1])).toEqual([]);
    expect(referenceLinksText([])).toBeNull();
  });
});
import { createUser, keyOn, request, type TestUser } from './helpers.js';

/** `defaults`: cards 1–3 may run on the default prompts, as upwork@romva.space's do. */
async function upworkUser(level: 'USER' | 'ADMIN' = 'USER', defaults = true): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: level } });
  if (defaults) await prisma.upworkUserSettings.create({ data: { userId: user.id, proposalDefaults: true } });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  return user;
}

let n = 0;
function job(overrides: Record<string, unknown> = {}) {
  n += 1;
  return {
    upworkId: `~03${String(n).padStart(16, '0')}`,
    url: `https://www.upwork.com/jobs/~03${String(n).padStart(16, '0')}`,
    title: 'React developer for a sales dashboard',
    description: 'We need a React dashboard for our sales team. Please share relevant references from similar projects.',
    clientName: 'Justin',
    clientCity: 'Atlanta',
    clientCountry: 'United States',
    ...overrides,
  };
}

const openAiKey = (userId: string, extra: Record<string, unknown> = {}) =>
  prisma.userServiceKey.create({ data: { userId, service: 'openai', keyEncrypted: encryptSecret('sk-test-1234'), last4: '1234', ...extra } });

describe('the proposal’s words (no AI)', () => {
  it('reads the result between the markers, without fences or quotes', () => {
    expect(proposalResult('Sure!\n===BEGIN===\nHi Justin,\n\nI built…\n===END===\nHope it helps')).toBe('Hi Justin,\n\nI built…');
    expect(proposalResult('===BEGIN===\n```\nThe text\n```\n===END===')).toBe('The text');
    expect(proposalResult('"Just the text"')).toBe('Just the text');
    expect(proposalResult('===BEGIN===\n\n===END===')).toBe('');
    // 2026-12-23: ChatGPT's own heading and thinking button, handed in before the answer was there.
    expect(proposalResult('Latest response\n\nHigh')).toBe('');
    expect(proposalResult('Latest response\n\nHi Justin,\nHigh quality work.\n===END===\n\nHigh')).toBe('Hi Justin,\nHigh quality work.');
    // 2026-12-12: the code box's label and A) B) section headings are taken out; the text stays.
    expect(proposalResult('Plain text\nA) Hook Sentence\n\nI’d start here.\n\nB) Closing\n\nThanks.')).toBe('I’d start here.\n\nThanks.');
    // A sign-off at the end: kept, else "Best Regards" before the screening answers.
    expect(withSignOff('Hi.\n\nWarm regards from')).toBe('Hi.\n\nWarm regards from');
    expect(withSignOff('Hi.\n\n### Screening questions\nQ1: Why?\nBecause.')).toBe('Hi.\n\nBest Regards\n\n### Screening questions\nQ1: Why?\nBecause.');
    // 2026-12-18: signed with the bidder; a name from the job goes, and so does a second "Best Regards"; the client's stays.
    const acian = { bidder: 'Acian', client: 'Sarah Lee' };
    expect(withSignOff('Hi.\n\nBest Regards,\nLoieto\n\nBest Regards', acian)).toBe('Hi.\n\nBest Regards,\nAcian');
    expect(withSignOff('Hi.\n\nWarm regards from', acian)).toBe('Hi.\n\nWarm regards from Acian');
    expect(withSignOff('Hi.\n\nThanks, Sarah!\n\nP.S. I can start today.', acian)).toBe('Hi.\n\nThanks, Sarah!\nAcian\n\nP.S. I can start today.');
    expect(withSignOff('Hi.', acian)).toBe('Hi.\n\nBest Regards,\nAcian');
  });

  it('the free check finds contact info, placeholders, AI words, em dashes, repeats and caps; never links', () => {
    const text =
      'Hi Justin. I can delve into this — fast. Email me at jane@example.com or call +1 404 555 0100. ' +
      'See https://github.com/jane/dash and https://other.example.com. I will finish in X days [Your name]. ' +
      'I can start on your dashboard today. I can start on your dashboard today. THIS IS URGENT NOW.';
    const check = proposalCheck(text);
    const kinds = check.issues.map((issue) => issue.kind);
    expect(kinds).toEqual(expect.arrayContaining(['contact', 'placeholder', 'ai', 'dash', 'repeat', 'caps']));
    expect(check.issues.map((issue) => issue.label).join()).not.toMatch(/link|portfolio/i);
    expect(check.limit).toBe(5000);
    expect(proposalCheck('A clean short proposal about the dashboard.').issues).toEqual([]);
  });

  const JOB = { title: 'T', description: 'D', skills: [], pay: null, category: null, experience: null, duration: null, workload: null, location: null };

  it('step 2 is the user’s template: the prompt, "JD:", "Client info:" and "Past project:" (only with Use value), then the answer lines', () => {
    const job = { ...JOB, title: 'Dating app', description: 'Build a Christian dating app.', skills: ['Flutter'] };
    const links = 'https://www.arkdating.app/\nhttps://play.google.com/store/apps/details?id=app.ark.dating';
    const client = { name: 'Justin', location: 'Atlanta, United States' };
    const bidder = { name: 'Acian', country: 'Philippines' };
    const question = proposalQuestion(2, 'Write it.', { job, reference: links, client, bidder });
    expect(
      question.startsWith(`Write it.\n\nJD: Build a Christian dating app.\n\nClient info: Justin, Atlanta, United States\n\nBidder: Acian, Philippines\n\nPast project:\n${links}\n\n`),
    ).toBe(true);
    expect(question).toContain(BIDDER_FORMAT);
    expect(question).toContain(TITLE_FORMAT);
    expect(question.endsWith(ANSWER_FORMAT)).toBe(true);
    // Nothing else: no job title, skills or screening questions.
    expect(question).not.toContain('Dating app');
    expect(question).not.toContain('Flutter');
    expect(question).not.toContain('###');
    // Use value off and nothing known of the client: no "Past project", and the client info says so.
    const alone = proposalQuestion(2, 'Write it.', { job, reference: null, client: null });
    expect(alone).toContain('Client info: name not known, location not known');
    expect(alone).not.toContain('Past project');
    expect(alone).not.toContain('Bidder:');
    expect(alone).toContain(NO_BIDDER_FORMAT);
  });

  it('steps 2–4 answer with a title on the first line; steps 3–4 get it with the text', () => {
    expect(splitTitle('Title: Fix your GPS routing\n\nHi Sarah,\nBody.')).toEqual({ subject: 'Fix your GPS routing', text: 'Hi Sarah,\nBody.' });
    expect(splitTitle('**Subject:** "A dashboard in 2 weeks"\nHi.')).toEqual({ subject: 'A dashboard in 2 weeks', text: 'Hi.' });
    expect(splitTitle('Hi Sarah, no title here.')).toEqual({ subject: null, text: 'Hi Sarah, no title here.' });
    // 2026-12-18: ChatGPT's "Writing" box label above the title.
    expect(splitTitle(proposalResult('===BEGIN===\nWriting\n\nTitle: Search & ML\n\nHi team,\nBody.\n===END==='))).toEqual({ subject: 'Search & ML', text: 'Hi team,\nBody.' });
    expect(splitTitle('Email draft\n\nTitle: Search & ML\n\nHi.')).toEqual({ subject: 'Search & ML', text: 'Hi.' });
    const three = proposalQuestion(3, 'Rewrite.', { job: JOB, before: 'Draft.', beforeSubject: 'Fix your GPS routing' });
    expect(three).toContain('### The title\nFix your GPS routing\n\n### The proposal\nDraft.');
    expect(three).toContain(KEEP_TITLE);
  });

  it('step 2’s default is the user’s proposal rule made for romva: its skeleton, the "--" links, the jd, the markers and the screening frame', () => {
    const rule = DEFAULT_PROMPTS[2];
    // The rule's skeleton and checks (proposal_rule.md, 2026-12-11).
    expect(rule.startsWith('You are a bid proposal generator')).toBe(true);
    expect(rule).toContain('🟢 <one very short sentence> 🟢');
    expect(rule).toContain('Exactly two site lines');
    expect(rule.split('\n')).toContain('Warm regards from');
    expect(rule).toContain('## 12. Sites already used');
    expect(rule).toContain('7daysperformance.co.uk');
    // Made for the generator: the "Past project:" links are the sites, the jd comes after "JD:", romva's answer format, no code block.
    expect(rule).toContain('Links under "Past project:" come first');
    expect(rule).toContain('the job description after "JD:"');
    expect(rule).toContain('No code block');
    // No line of the rule starts like the question's own lines, and no backtick in it.
    expect(rule.split('\n').some((line) => /^(JD|Client info|Past project):/.test(line))).toBe(false);
    expect(rule).not.toContain('`');
    expect(rule).toBe(rule.trim());
    // The two sites are never claimed as the user's work (left out of the file: "invent credible experience").
    expect(rule).toContain('Never say or imply that you built them');
    expect(rule).not.toMatch(/imagine you were one of its developers|invent credible experience|Invented portfolio experience/i);
    expect(rule.length).toBeLessThanOrEqual(PROMPT_MAX);

    // The question: the rule, the jd, the client info, the links, then the answer lines.
    const job = { ...JOB, description: 'Build a Christian dating app.' };
    const links = 'https://www.arkdating.app/\nhttps://play.google.com/store/apps/details?id=app.ark.dating';
    const question = proposalQuestion(2, rule, { job, reference: links });
    expect(question).toBe(
      `${rule}\n\nJD: Build a Christian dating app.\n\nClient info: name not known, location not known\n\nPast project:\n${links}\n\n` +
        `${CLIENT_FORMAT}\n\n${NO_BIDDER_FORMAT}\n\n${PROPOSAL_ONLY}\n\n${TITLE_FORMAT}\n\n${ANSWER_FORMAT}`,
    );
    expect(proposalQuestion(2, rule, { job, reference: null })).not.toContain('\n\nPast project:');

    // An answer in the rule's skeleton, with its screening answers: Copy final splits the letter from them.
    const answer = [
      'API SPRINT',
      '',
      '🟢 Streaks computed in UTC. Someone loses theirs at 4pm. 🟢',
      '',
      'arkdating.app - Christian dating, swipe and match',
      'Android: https://play.google.com/store/apps/details?id=app.ark.dating',
      '',
      'Body.',
      '',
      'Warm regards from',
      '',
      '### Screening questions',
      'Q1: What is your availability?',
      'Full time.',
    ].join('\n');
    const { letter, answers } = splitProposal(proposalResult(`===BEGIN===\n${answer}\n===END===`));
    expect(letter.startsWith('API SPRINT\n\n🟢')).toBe(true);
    expect(letter.endsWith('\nWarm regards from')).toBe(true);
    expect(answers).toEqual([{ n: 1, question: 'What is your availability?', answer: 'Full time.' }]);
  });

  it('steps 3–4 keep the screening answers’ frame', () => {
    const text = 'Hi Justin,\n\nI built a dashboard.\n\n### Screening questions\nQ1: Describe your recent experience with React.\nFive years of React.\n\nQ2: Can you start this week?\nYes, Monday.';
    expect(splitProposal(text)).toEqual({
      letter: 'Hi Justin,\n\nI built a dashboard.',
      answers: [
        { n: 1, question: 'Describe your recent experience with React.', answer: 'Five years of React.' },
        { n: 2, question: 'Can you start this week?', answer: 'Yes, Monday.' },
      ],
    });
    expect(splitProposal('Just a letter.')).toEqual({ letter: 'Just a letter.', answers: [] });
    expect(proposalQuestion(3, 'Rewrite.', { job: JOB, before: text })).toContain('Keep the line "### Screening questions"');
    expect(proposalQuestion(3, 'Rewrite.', { job: JOB, before: 'No answers.' })).not.toContain('Keep the line');
    // Steps 3 and 4 (2026-12-10): the prompt and the step before's result, nothing else (no job title, no links).
    for (const step of [3, 4] as const) {
      const question = proposalQuestion(step, 'Do it.', { job: { ...JOB, title: 'Dashboard job' }, before: 'The draft.' });
      expect(question.startsWith('Do it.\n\n')).toBe(true);
      expect(question).toContain('### The proposal\nThe draft.');
      expect(question).not.toContain('Dashboard job');
      expect(question).not.toContain('Links I may keep');
    }
    // The length is the cover letter's; a question's own words are not checked.
    const long = `${'word '.repeat(900)}\n\n### Screening questions\nQ1: How do you leverage robust tools?\n${'answer '.repeat(400)}`;
    const check = proposalCheck(long);
    expect(check.chars).toBeLessThan(5000);
    expect(check.issues.map((i) => i.label)).not.toContain('“leverage”');
  });

  it('the free check knows more template phrases', () => {
    const labels = proposalCheck('I came across your job post and I am excited to ensure a robust result.').issues.map((i) => i.label);
    expect(labels).toEqual(expect.arrayContaining(['“I came across your job post”', '“I am excited / passionate”', '“ensure”', '“robust”']));
  });
});

describe('AI per method: a key runs only where the user puts it', () => {
  let user: TestUser;
  beforeEach(async () => {
    user = await upworkUser();
  });

  it('every method uses the window until its key is put on it', async () => {
    await openAiKey(user.id);
    expect(await routeFor(user.id, 'findPeople')).toMatchObject({ site: 'chatgpt', via: 'tab', key: null });
    expect(await routeFor(user.id, 'proposal2')).toMatchObject({ site: 'chatgpt', via: 'tab', key: null });
    await keyOn(user.id, 'chatgpt', ['proposal2']);
    expect(await routeFor(user.id, 'proposal2')).toMatchObject({ via: 'api', key: expect.objectContaining({ kind: 'own' }) });
    // The other methods stay in the window.
    expect(await routeFor(user.id, 'findPeople')).toMatchObject({ via: 'tab' });
    expect(await routeFor(user.id, 'proposal3')).toMatchObject({ via: 'tab' });
    const me = await user.agent.get('/api/upwork/me').expect(200);
    expect(me.body.methods.proposal2).toMatchObject({ site: 'chatgpt', via: 'key', key: { last4: '1234', kind: 'own' }, fellBack: null });
    expect(me.body.methods.proposal3).toMatchObject({ via: 'window', key: null });
  });

  it('a key an admin shares is never used unless picked', async () => {
    const admin = await upworkUser('ADMIN');
    const shared = await openAiKey(admin.id, { shareWith: 'upwork' });
    // Set to "key" with no key of the user's own: nothing paid runs.
    await keyOn(user.id, 'chatgpt', ['proposal1']);
    expect(await routeFor(user.id, 'proposal1')).toMatchObject({ via: 'tab', fellBack: 'gone' });
    // Picked on the method: used.
    await user.agent.put('/api/upwork/me/methods').send({ proposal1: { via: 'key', keyId: shared.id } }).expect(200);
    expect(await routeFor(user.id, 'proposal1')).toMatchObject({ via: 'api', key: expect.objectContaining({ id: shared.id, kind: 'provided' }) });
    // A key the user may not use is refused.
    const stranger = await upworkUser();
    const theirs = await openAiKey(stranger.id);
    await user.agent.put('/api/upwork/me/methods').send({ proposal1: { via: 'key', keyId: theirs.id } }).expect(400);
  });

  it('a removed key goes back to the window', async () => {
    const key = await openAiKey(user.id);
    await user.agent.put('/api/upwork/me/methods').send({ proposal2: { site: 'chatgpt', via: 'key', keyId: key.id } }).expect(200);
    expect(await routeFor(user.id, 'proposal2')).toMatchObject({ via: 'api' });
    await user.agent.delete('/api/upwork/me/keys/openai').expect(204);
    expect(await routeFor(user.id, 'proposal2')).toMatchObject({ via: 'tab', key: null, fellBack: 'gone' });
    const me = await user.agent.get('/api/upwork/me/methods').expect(200);
    expect(me.body.methods.proposal2).toMatchObject({ via: 'key', key: null, fellBack: 'gone' });
  });

  it('another AI for a method starts in the window; the quick find can be off', async () => {
    await openAiKey(user.id);
    await keyOn(user.id, 'chatgpt', ['proposal3']);
    const saved = await user.agent.put('/api/upwork/me/methods').send({ proposal3: { site: 'claude' } }).expect(200);
    expect(saved.body.methods.proposal3).toMatchObject({ site: 'claude', via: 'window', keyId: null });
    await user.agent.put('/api/upwork/me/methods').send({ proposal3: { site: 'off' } }).expect(400);
    await user.agent.put('/api/upwork/me/methods').send({ quickFind: { site: 'off' } }).expect(200);
    expect(await routeFor(user.id, 'quickFind')).toBeNull();
    // The searches' AI is also kept in the old columns older pages read.
    await user.agent.put('/api/upwork/me/methods').send({ findPeople: { site: 'grok' } }).expect(200);
    expect((await user.agent.get('/api/upwork/me').expect(200)).body).toMatchObject({ preferredAi: 'grok', quickFind: 'off' });
  });

  it('the monthly cap: runs are counted, and at the cap the method asks in the window (one Telegram line)', async () => {
    const alerts: Array<[string, string]> = [];
    const before = problemHooks.failed;
    problemHooks.failed = async (_userId, problem, name) => {
      alerts.push([problem, name]);
    };
    try {
      const key = await openAiKey(user.id);
      await keyOn(user.id, 'chatgpt', ['proposal4']);
      await user.agent.put('/api/upwork/me/keys/openai/cap').send({ monthlyCap: 2 }).expect(200);
      await prisma.upworkKeyUse.create({ data: { keyId: key.id, userId: user.id, method: 'proposal4', month: new Date().toISOString().slice(0, 7), runs: 2 } });
      expect(await capOf(key.id)).toEqual({ cap: 2, runs: 2, reached: true });
      expect(await routeFor(user.id, 'proposal4')).toMatchObject({ via: 'tab', fellBack: 'cap' });
      expect(alerts).toEqual([['key cap', expect.stringMatching(/^openai · 2 runs \(\w+\)$/)]]);
      // Picked for one run at the cap: refused, with the reason.
      await expect(routeFor(user.id, 'proposal4', { via: 'api' })).rejects.toThrow(/used its 2 runs/);
      const uses = await user.agent.get('/api/upwork/me/key-uses').expect(200);
      expect(uses.body.keys).toEqual([expect.objectContaining({ id: key.id, monthlyCap: 2, runs: 2, mine: { proposal4: 2 } })]);
      await user.agent.put('/api/upwork/me/keys/openai/cap').send({ monthlyCap: null }).expect(200);
      expect(await routeFor(user.id, 'proposal4')).toMatchObject({ via: 'api' });
    } finally {
      problemHooks.failed = before;
    }
  });
});

describe('the Proposal tab', () => {
  let user: TestUser;
  let asked: Array<{ turns: Turn[]; choice?: ApiChoice; options?: AskOptions }>;
  let replies: string[];

  beforeEach(async () => {
    user = await upworkUser();
    asked = [];
    replies = [];
    providers.chatgpt = {
      ask: async (_key, turns, _level, choice, options) => {
        asked.push({ turns, choice, options });
        return replies.shift() ?? `===BEGIN===\nText ${asked.length}\n===END===`;
      },
      check: async () => ({}),
    };
  });
  afterEach(() => {
    delete providers.chatgpt;
    vi.restoreAllMocks();
  });

  const save = async (who: TestUser = user, data: Record<string, unknown> = {}) =>
    (await who.agent.post('/api/upwork/jobs').send({ jobs: [job(data)] }).expect(200)).body.jobs[0].id as string;
  const proposalOf = async (id: string, who: TestUser = user) => (await who.agent.get(`/api/upwork/jobs/${id}/proposal`).expect(200)).body;
  const settle = async (id: string) =>
    vi.waitFor(
      async () => {
        const seen = await proposalOf(id);
        expect(seen.steps.some((step: { status: string }) => step.status === 'working')).toBe(false);
        expect(seen.runAll).toBe(false);
      },
      { timeout: 5000, interval: 30 },
    );
  const onKeys = async () => {
    await openAiKey(user.id);
    await keyOn(user.id, 'chatgpt', ['proposal1', 'proposal2', 'proposal3', 'proposal4']);
  };

  it('chains the steps on a key: each from the one before, steps 2–4 without web search', async () => {
    await onKeys();
    await user.agent.put('/api/upwork/me/portfolio').send({ items: [{ title: 'Sales dashboard', link: 'https://github.com/me/dash', description: 'React + charts', skills: ['React'] }] }).expect(200);
    const id = await save();
    const empty = await proposalOf(id);
    expect(empty).toMatchObject({ mine: true, runAll: false, final: null, portfolioCount: 1 });
    expect(empty.steps.map((s: { step: number; blocked: boolean }) => [s.step, s.blocked])).toEqual([[1, false], [2, false], [3, true], [4, true]]);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/3/generate`).send({}).expect(400);

    replies.push('===BEGIN===\n1. Sales dashboard https://github.com/me/dash\n===END===');
    const started = await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    expect(started.body.task).toBeNull();
    await settle(id);
    let seen = await proposalOf(id);
    expect(seen.steps[0]).toMatchObject({ text: '1. Sales dashboard https://github.com/me/dash', status: 'done', via: 'api', site: 'chatgpt', version: 1 });
    // Step 1 always searches the web for reference solutions; the question has the job, never the portfolio.
    expect(asked[0]!.options).toEqual({ webSearch: true });
    expect(asked[0]!.turns[0]!.text).toContain('### The job');
    expect(asked[0]!.turns[0]!.text).not.toContain('portfolio');

    await user.agent.put(`/api/upwork/jobs/${id}/proposal/note`).send({ note: 'Say I can start Monday.' }).expect(200);
    // Use value on card 1: step 2 gets step 1's links, only the links.
    const used = await user.agent.put(`/api/upwork/jobs/${id}/proposal/use-links`).send({ use: true }).expect(200);
    expect(used.body.useLinks).toBe(true);
    expect(used.body.steps[0].valueLinks).toEqual([{ label: 'Link', url: 'https://github.com/me/dash' }]);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(200);
    await settle(id);
    const question2 = asked[1]!.turns[0]!.text;
    // The user's template (2026-12-17): the jd, the client info and card 1's links, nothing else (no note).
    expect(question2).toContain('JD: We need a React dashboard for our sales team. Please share relevant references from similar projects.');
    expect(question2).toContain('\n\nClient info: Justin, Atlanta, United States\n\n');
    expect(question2).toContain('\n\nPast project: https://github.com/me/dash\n\n');
    expect(question2).not.toContain('1. Sales dashboard');
    expect(question2).not.toContain('Say I can start Monday.');
    // No data block of romva's after the prompt (the default prompt, the proposal rule, has its own "### Screening questions" line).
    expect(question2.startsWith(DEFAULT_PROMPTS[2])).toBe(true);
    expect(question2.slice(DEFAULT_PROMPTS[2].length)).not.toContain('###');
    expect(asked[1]!.options).toEqual({ webSearch: false });

    await user.agent.post(`/api/upwork/jobs/${id}/proposal/3/generate`).send({}).expect(200);
    await settle(id);
    replies.push('===BEGIN===\nFinal text, email me at a@b.com\n===END===');
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/4/generate`).send({}).expect(200);
    await settle(id);
    seen = await proposalOf(id);
    // Step 4: its prompt and step 3's result only.
    expect(asked[3]!.turns[0]!.text).toContain(`### The proposal\n${seen.steps[2].text}`);
    expect(asked[3]!.turns[0]!.text).not.toContain('Links I may keep');
    expect(seen.final).toBe('Final text, email me at a@b.com\n\nBest Regards');
    expect(seen.steps[3].check.issues.map((i: { kind: string }) => i.kind)).toContain('contact');
    expect(seen.steps.every((s: { outOfDate: boolean }) => !s.outOfDate)).toBe(true);

    // Step 1 again, with other links: the steps after it are out of date, and kept.
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    await settle(id);
    seen = await proposalOf(id);
    expect(seen.steps.map((s: { outOfDate: boolean }) => s.outOfDate)).toEqual([false, true, false, false]);
    expect(seen.steps[1].staleWhy).toEqual(['step 1’s value changed (Use value, the ticks or its text)']);
    expect(seen.steps[1].text).toBeTruthy();

    // Runs are counted per method.
    const uses = await user.agent.get('/api/upwork/me/key-uses').expect(200);
    expect(uses.body.keys[0].mine).toEqual({ proposal1: 2, proposal2: 1, proposal3: 1, proposal4: 1 });
  });

  it('Run all runs every empty or out-of-date step in order, and stops at a failure', async () => {
    await onKeys();
    const id = await save();
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({}).expect(200);
    await settle(id);
    let seen = await proposalOf(id);
    expect(seen.steps.map((s: { text: string }) => s.text)).toEqual(['Text 1', 'Text 2\n\nBest Regards', 'Text 3\n\nBest Regards', 'Text 4\n\nBest Regards']);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({}).expect(400);

    // A hand edit of step 2: steps 3 and 4 run again; 1 and 2 stay.
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/2`).send({ text: 'My own step 2' }).expect(200);
    seen = await proposalOf(id);
    expect(seen.steps[1]).toMatchObject({ text: 'My own step 2', via: 'hand', undo: 1 });
    expect(seen.steps[2].outOfDate).toBe(true);
    replies.push('===BEGIN===\nStep 3 from my text\n===END===', '===BEGIN===\n\n===END===', '===BEGIN===\n===END===');
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({}).expect(200);
    await settle(id);
    seen = await proposalOf(id);
    expect(asked[4]!.turns[0]!.text).toContain('### The proposal\nMy own step 2');
    expect(seen.steps[2]).toMatchObject({ text: 'Step 3 from my text\n\nBest Regards', outOfDate: false });
    // Step 4 answered nothing twice: failed, its old text kept, Run all off.
    expect(asked[5]!.turns).toHaveLength(1);
    expect(asked[6]!.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user']);
    expect(seen.steps[3]).toMatchObject({ status: 'failed', text: 'Text 4\n\nBest Regards', outOfDate: true });
    expect(seen.runAll).toBe(false);

    // Undo: the text before comes back.
    const undone = await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/undo`).send({}).expect(200);
    expect(undone.body.steps[1]).toMatchObject({ text: 'Text 2\n\nBest Regards', via: 'api', undo: 0 });
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/undo`).send({}).expect(400);
  });

  it('in betaU’s window: a task for the step, without web search, and the answer is the step’s text', async () => {
    const admin = await upworkUser('ADMIN');
    const token = (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body.token as string;
    const bearer = { Authorization: `Bearer ${token}` };
    const id = await save();
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/1`).send({ text: 'My references, typed:\nhttps://ref.example/app\nIt has a nice onboarding.' }).expect(200);
    // Typed by the user (2026-12-17): Use value turns on by itself, and all of it is the value (nothing to tick).
    expect(await proposalOf(id)).toMatchObject({ useLinks: true, steps: expect.arrayContaining([expect.objectContaining({ step: 1, valueAll: true, items: [] })]) });

    const started = await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(200);
    const task = started.body.task as { id: string; site: string };
    expect(task.site).toBe('chatgpt');
    expect(started.body.steps[1]).toMatchObject({ status: 'waiting', task: { id: task.id, auto: false } });
    // Asked again while it runs: refused.
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(409);

    const read = await request().get(`/api/upwork/ai-tasks/${task.id}`).set(bearer).expect(200);
    expect(read.body).toMatchObject({ kind: 'proposal', step: 2, webSearch: false, choice: { model: 'GPT-6.2 Sol', effort: 'medium' } });
    // A typed step 1: all of it.
    expect(read.body.question).toContain('\n\nPast project:\nMy references, typed:\nhttps://ref.example/app\nIt has a nice onboarding.\n\n');
    expect((await proposalOf(id)).steps[1].status).toBe('working');

    const again = await request().post(`/api/upwork/ai-tasks/${task.id}/answer`).set(bearer).send({ answer: '===BEGIN===\n===END===' }).expect(200);
    expect(again.body).toMatchObject({ again: true });
    const done = await request().post(`/api/upwork/ai-tasks/${task.id}/answer`).set(bearer).send({ answer: '===BEGIN===\nHi Justin, …\n===END===' }).expect(200);
    expect(done.body).toMatchObject({ done: true });
    expect((await proposalOf(id)).steps[1]).toMatchObject({ text: 'Hi Justin, …\n\nBest Regards', status: 'done', via: 'tab', model: 'GPT-6.2 Sol' });
    expect(asked).toHaveLength(0);
  });

  it('Run all in the window: the later steps wait for betaU by themselves; Stop ends it', async () => {
    const admin = await upworkUser('ADMIN');
    const token = (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body.token as string;
    const bearer = { Authorization: `Bearer ${token}` };
    const id = await save();
    const started = await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({}).expect(200);
    const first = started.body.task.id as string;
    await request().get(`/api/upwork/ai-tasks/${first}`).set(bearer).expect(200);
    await request().post(`/api/upwork/ai-tasks/${first}/answer`).set(bearer).send({ answer: '===BEGIN===\nRefs\n===END===' }).expect(200);
    const seen = await proposalOf(id);
    expect(seen.runAll).toBe(true);
    expect(seen.steps[1]).toMatchObject({ status: 'waiting', task: expect.objectContaining({ auto: true }) });
    const next = await request().get('/api/upwork/ai-tasks/next').set(bearer).expect(200);
    expect(next.body.task).toMatchObject({ id: seen.steps[1].task.id, auto: true });

    const stopped = await user.agent.post(`/api/upwork/jobs/${id}/proposal/stop`).send({}).expect(200);
    expect(stopped.body.runAll).toBe(false);
    expect(stopped.body.steps[1]).toMatchObject({ status: 'idle', message: 'Stopped.', task: null });
    // The stopped task's late answer changes nothing.
    await request().post(`/api/upwork/ai-tasks/${seen.steps[1].task.id}/answer`).set(bearer).send({ answer: 'late' }).expect(409);
    expect((await proposalOf(id)).steps[1].text).toBeNull();
  });

  it('a failed window run: the step says why; an admin reads another user’s proposal but cannot change it', async () => {
    const admin = await upworkUser('ADMIN');
    const token = (await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201)).body.token as string;
    const id = await save();
    const started = await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    await request().post(`/api/upwork/ai-tasks/${started.body.task.id}/failed`).set({ Authorization: `Bearer ${token}` }).send({ reason: 'ChatGPT is signed out.' }).expect(204);
    expect((await proposalOf(id)).steps[0]).toMatchObject({ status: 'failed', message: 'ChatGPT is signed out.' });

    const read = await proposalOf(id, admin);
    expect(read.mine).toBe(false);
    await admin.agent.put(`/api/upwork/jobs/${id}/proposal/1`).send({ text: 'x' }).expect(403);
    await admin.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(403);
    const stranger = await upworkUser();
    await stranger.agent.get(`/api/upwork/jobs/${id}/proposal`).expect(404);
  });

  it('step 1 lists 5 solutions from the web; the best match is ticked, the user ticks one or two, and only those reach step 2', async () => {
    await onKeys();
    const id = await save();
    replies.push(`===BEGIN===\n${FIVE_WORKS}\n===END===`);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    await settle(id);
    expect(asked[0]!.turns[0]!.text).toContain('Search the web for the 5 live products');
    expect(asked[0]!.turns[0]!.text).toContain('Write each product as a numbered item');
    let seen = await proposalOf(id);
    expect(seen.steps[0].items).toHaveLength(5);
    expect(seen.steps[0].picked).toEqual([1]);
    expect(seen.steps[1].items).toBeUndefined();
    expect(seen.useLinks).toBe(false);

    // Use value not clicked: step 2 gets nothing from step 1.
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(200);
    await settle(id);
    expect(asked[1]!.turns[0]!.text).not.toContain('\n\nPast project:');
    expect(asked[1]!.turns[0]!.text).not.toContain('github.com/me/dash');

    // Use value: step 2 made without it is out of date; then it gets the ticked work's links, only the links.
    const used = await user.agent.put(`/api/upwork/jobs/${id}/proposal/use-links`).send({ use: true }).expect(200);
    expect(used.body.steps[1]).toMatchObject({ outOfDate: true, staleWhy: ['step 1’s value changed (Use value, the ticks or its text)'] });
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(200);
    await settle(id);
    expect(asked[2]!.turns[0]!.text).toContain('\n\nPast project: https://github.com/me/dash\n\n');
    expect(asked[2]!.turns[0]!.text).not.toContain('**Sales dashboard**');
    expect(asked[2]!.turns[0]!.text).not.toContain('example.com/invoice');

    // Ticking changes step 1 for the steps after it.
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/picks`).send({ picks: [9] }).expect(400);
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/picks`).send({ picks: [1, 2, 3] }).expect(400);
    const ticked = await user.agent.put(`/api/upwork/jobs/${id}/proposal/picks`).send({ picks: [3, 1] }).expect(200);
    expect(ticked.body.steps[0]).toMatchObject({ picked: [1, 3], undo: 0 });
    expect(ticked.body.steps[0].valueLinks.map((link: { url: string }) => link.url)).toEqual(['https://github.com/me/dash', 'https://example.com/crm']);
    expect(ticked.body.steps[1].outOfDate).toBe(true);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(200);
    await settle(id);
    const question = asked[3]!.turns[0]!.text;
    expect(question).toContain('\n\nPast project:\nhttps://github.com/me/dash\nhttps://example.com/crm\n\n');
    expect(question).not.toContain('CRM sync');
    expect(question).not.toContain('example.com/shop');
    expect(question).not.toContain('example.com/invoice');
    seen = await proposalOf(id);
    expect(seen.steps[1].outOfDate).toBe(false);

    // Nothing ticked (2026-12-12): step 2 writes without reference work.
    const none = await user.agent.put(`/api/upwork/jobs/${id}/proposal/picks`).send({ picks: [] }).expect(200);
    expect(none.body.steps[0]).toMatchObject({ picked: [], valueLinks: [] });
    expect(none.body.steps[1].outOfDate).toBe(true);
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/picks`).send({ picks: [1, 3] }).expect(200);

    // Use value off again: nothing from step 1, and step 2 is out of date.
    const off = await user.agent.put(`/api/upwork/jobs/${id}/proposal/use-links`).send({ use: false }).expect(200);
    expect(off.body).toMatchObject({ useLinks: false, steps: expect.arrayContaining([expect.objectContaining({ step: 2, outOfDate: true })]) });

    // A new step 1: the best match is ticked again.
    replies.push(`===BEGIN===\n${FIVE_WORKS}\n===END===`);
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    await settle(id);
    expect((await proposalOf(id)).steps[0].picked).toEqual([1]);
  });

  it('prompts: one’s own per step, Reset to default; and they reach the question', async () => {
    await onKeys();
    const saved = await user.agent.put('/api/upwork/me/prompts').send({ '1': 'Pick ONE project only.' }).expect(200);
    expect(saved.body.prompts['1']).toEqual({ text: 'Pick ONE project only.', custom: true, source: 'custom' });
    expect(saved.body.prompts['2'].custom).toBe(false);
    const id = await save();
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/1/generate`).send({}).expect(200);
    await settle(id);
    expect(asked[0]!.turns[0]!.text.startsWith('Pick ONE project only.')).toBe(true);
    const reset = await user.agent.put('/api/upwork/me/prompts').send({ '1': null }).expect(200);
    expect(reset.body.prompts['1'].custom).toBe(false);
    await user.agent.put('/api/upwork/me/portfolio').send({ items: [{ title: 'X', link: 'not a link' }] }).expect(400);

    // Step 2's default is the long proposal rule (2026-12-11): it can be saved with one's own lines; saved as it is, it stays the default.
    const longer = `${DEFAULT_PROMPTS[2]}\nMy rate is $40/hour.`;
    expect((await user.agent.put('/api/upwork/me/prompts').send({ '2': longer }).expect(200)).body.prompts['2']).toEqual({ text: longer, custom: true, source: 'custom' });
    expect((await user.agent.put('/api/upwork/me/prompts').send({ '2': DEFAULT_PROMPTS[2] }).expect(200)).body.prompts['2']).toEqual({
      text: DEFAULT_PROMPTS[2],
      custom: false,
      source: 'builtin',
    });
    const tooLong = await user.agent.put('/api/upwork/me/prompts').send({ '2': 'x'.repeat(PROMPT_MAX + 1) }).expect(400);
    expect(JSON.stringify(tooLong.body)).toContain('30,000 characters at most');
  });

  it('out of date when the prompt or the portfolio changes, and says why; Run all runs it again', async () => {
    await onKeys();
    const id = await save();
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({}).expect(200);
    await settle(id);
    expect((await proposalOf(id)).steps.every((s: { outOfDate: boolean }) => !s.outOfDate)).toBe(true);

    // Step 2 does not read the note any more (2026-12-08): no change.
    let seen = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/note`).send({ note: 'Say I can start Monday.' }).expect(200)).body;
    expect(seen.steps[1].outOfDate).toBe(false);
    await user.agent.put('/api/upwork/me/prompts').send({ '2': 'Write it short.' }).expect(200);
    seen = await proposalOf(id);
    expect(seen.steps[1]).toMatchObject({ outOfDate: true, staleWhy: ['its prompt changed'] });
    expect(seen.steps.map((s: { outOfDate: boolean }) => s.outOfDate)).toEqual([false, true, false, false]);
    expect(seen.finalWarnings).toEqual(['Step 2 is out of date: its prompt changed.']);

    await user.agent.put('/api/upwork/me/prompts').send({ '1': 'Find two solutions.', '3': 'Rewrite it plainly.' }).expect(200);
    await user.agent.put('/api/upwork/me/portfolio').send({ items: [{ title: 'New work', link: 'https://new.dev' }] }).expect(200);
    seen = await proposalOf(id);
    // Step 1 is from the web: the portfolio is not what it is made from (2026-12-07).
    expect(seen.steps[0].staleWhy).toEqual(['its prompt changed']);
    expect(seen.steps[2].staleWhy).toEqual(['its prompt changed']);
    // Step 4 reads only its prompt and step 3's result: the portfolio does not count (2026-12-10).
    expect(seen.steps[3].staleWhy).toEqual([]);

    // Run all (2026-12-17): card 1 has text, so it is not made again (it stays out of date); every step after it runs.
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({}).expect(200);
    await settle(id);
    seen = await proposalOf(id);
    expect(asked).toHaveLength(7);
    expect(seen.steps.map((s: { outOfDate: boolean }) => s.outOfDate)).toEqual([true, false, false, false]);
    expect(seen.finalWarnings).toEqual([]);
    // Undo brings back the old text and what it was made from: out of date again.
    const undone = await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/undo`).send({}).expect(200);
    // Step 2 knows what it got from step 1 (nothing: Use value is off), so a new step 1 alone does not count.
    expect(undone.body.steps[1].staleWhy).toEqual(['its prompt changed']);
  });

  it('step 3: hand-written + spam out from step 2’s result; step 4: anti-spam from step 3’s result; each its own prompt', async () => {
    await onKeys();
    const id = await save();
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/1`).send({ text: 'Refs' }).expect(200);
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/2`).send({ text: 'Draft — email me at me@x.com' }).expect(200);
    replies.push('===BEGIN===\nHi Justin, rewritten by hand.\n===END===', '===BEGIN===\nHi Justin, rewritten by hand, no spam.\n===END===');
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({}).expect(200);
    await settle(id);
    expect(asked).toHaveLength(2);
    const [three, four] = asked.map((a) => a.turns[0]!.text);
    expect(three!.startsWith(DEFAULT_PROMPTS[3])).toBe(true);
    expect(three).toContain('### The proposal\nDraft — email me at me@x.com');
    expect(four!.startsWith(DEFAULT_PROMPTS[4])).toBe(true);
    expect(four).toContain('### The proposal\nHi Justin, rewritten by hand.');
    const seen = await proposalOf(id);
    expect(seen.steps[3]).toMatchObject({ title: 'Anti-spam', text: 'Hi Justin, rewritten by hand, no spam.\n\nBest Regards', via: 'api', outOfDate: false });
    expect(seen).toMatchObject({ final: 'Hi Justin, rewritten by hand, no spam.\n\nBest Regards', finalStep: 4, runAll: false });
    expect(seen).not.toHaveProperty('clean');

    // The user's own step-4 prompt: step 4 is out of date, and its next question starts with it.
    await user.agent.put('/api/upwork/me/prompts').send({ '4': 'Make it pass as not spam.' }).expect(200);
    expect((await proposalOf(id)).steps[3].staleWhy).toEqual(['its prompt changed']);
    replies.push('===BEGIN===\nClean.\n===END===');
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/4/generate`).send({}).expect(200);
    await settle(id);
    expect(asked[2]!.turns[0]!.text.startsWith('Make it pass as not spam.\n\n')).toBe(true);
  });

  it('step 4 runs in the window by default (no key): free', async () => {
    const id = await save();
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/1`).send({ text: 'Refs' }).expect(200);
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/2`).send({ text: 'Draft' }).expect(200);
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/3`).send({ text: 'Hand-written text.' }).expect(200);
    const methods = await user.agent.get('/api/upwork/me/methods').expect(200);
    expect(methods.body.methods.proposal4).not.toHaveProperty('clean');
    const started = await user.agent.post(`/api/upwork/jobs/${id}/proposal/4/generate`).send({}).expect(200);
    expect(started.body.task).toMatchObject({ site: 'chatgpt' });
    const task = await prisma.upworkAiTask.findUniqueOrThrow({ where: { id: started.body.task.id } });
    expect(task.question).toContain('### The proposal\nHand-written text.');
    expect(asked).toHaveLength(0);
  });

  it('screening questions: saved from betaU, not asked in step 2; answers in the text still split off; Copy final is the letter', async () => {
    await onKeys();
    const questions = ['Describe your recent experience with similar projects', 'What is your availability?'];
    const id = await save(user, { screeningQuestions: questions });
    const detail = await user.agent.get(`/api/upwork/jobs/${id}`).expect(200);
    expect(detail.body.screeningQuestions).toEqual(questions);
    // A later save that read none keeps them.
    await user.agent.post('/api/upwork/jobs').send({ jobs: [{ ...job(), upworkId: detail.body.upworkId, url: detail.body.url, screeningQuestions: [] }] }).expect(200);
    expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.screeningQuestions).toEqual(questions);

    await user.agent.put(`/api/upwork/jobs/${id}/proposal/1`).send({ text: 'Refs' }).expect(200);
    replies.push('===BEGIN===\nHi Justin,\nI built it.\n\n### Screening questions\nQ1: Describe your recent experience with similar projects\nA sales dashboard.\n\nQ2: What is your availability?\n30 hours a week.\n===END===');
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(200);
    await settle(id);
    // Step 2 is the jd (and card 1's links) only since 2026-12-08: no screening questions.
    expect(asked[0]!.turns[0]!.text).not.toContain('What is your availability?');
    const seen = await proposalOf(id);
    expect(seen).toMatchObject({ questions, final: 'Hi Justin,\nI built it.\n\nBest Regards', finalStep: 2 });
    expect(seen.finalAnswers).toEqual([
      { n: 1, question: 'Describe your recent experience with similar projects', answer: 'A sales dashboard.' },
      { n: 2, question: 'What is your availability?', answer: '30 hours a week.' },
    ]);
    expect(seen.finalWarnings).toEqual(['Step 4 (Anti-spam) has not run: this is step 2’s text.']);

    // New questions read later: step 2 does not read them, so it stays as it is.
    await user.agent.post('/api/upwork/jobs').send({ jobs: [{ ...job(), upworkId: detail.body.upworkId, url: detail.body.url, screeningQuestions: ['Only one now?'] }] }).expect(200);
    expect((await proposalOf(id)).steps[1].staleWhy).toEqual([]);
  });

  it('a job never read for questions shows null; one read with none shows []', async () => {
    const id = await save();
    expect((await proposalOf(id)).questions).toBeNull();
    const none = await save(user, { screeningQuestions: [] });
    expect((await proposalOf(none)).questions).toEqual([]);
  });

  it('system prompts: the default an admin saves reaches users without a custom one; a custom one and this job’s own stay', async () => {
    const admin = await upworkUser('ADMIN');
    await user.agent.put('/api/upwork/prompt-defaults').send({ '3': 'x' }).expect(403);
    const mine = await user.agent.put('/api/upwork/me/prompts').send({ '4': 'My own step 4.' }).expect(200);
    expect(mine.body).toMatchObject({ canEditDefaults: false, prompts: { '4': { source: 'custom' } } });
    const saved = await admin.agent.put('/api/upwork/prompt-defaults').send({ '3': 'Admin step 3.', '4': 'Admin step 4.' }).expect(200);
    expect(saved.body).toMatchObject({ canEditDefaults: true, adminSaved: { '3': true, '4': true }, defaults: { '3': 'Admin step 3.' } });
    const seen = (await user.agent.get('/api/upwork/me/prompts').expect(200)).body;
    expect(seen.prompts['3']).toEqual({ text: 'Admin step 3.', custom: false, source: 'default' });
    expect(seen.prompts['4']).toEqual({ text: 'My own step 4.', custom: true, source: 'custom' });

    // This job's own (the card's ✎): only this job; "Back to my system prompt" drops it.
    const id = await save();
    const own = await user.agent.put(`/api/upwork/jobs/${id}/proposal/prompts`).send({ step: 3, text: 'Only for this job.' }).expect(200);
    expect(own.body.steps[2].promptSource).toBe('job');
    expect((await user.agent.get(`/api/upwork/jobs/${id}/proposal/prompts`).expect(200)).body.prompts['3']).toMatchObject({ text: 'Only for this job.', source: 'job' });
    expect((await proposalOf(await save())).steps[2].promptSource).toBe('default');
    const back = await user.agent.put(`/api/upwork/jobs/${id}/proposal/prompts`).send({ step: 3, text: null }).expect(200);
    expect(back.body.steps[2].promptSource).toBe('default');
    // The admin's Reset: romva's built-in again.
    await admin.agent.put('/api/upwork/prompt-defaults').send({ '3': null }).expect(200);
    expect((await proposalOf(id)).steps[2].promptSource).toBe('builtin');
  });

  it('cards 1–3 have no default for other users (12-22): the first run asks for the prompts, then runs; the default’s own text may be saved', async () => {
    const other = await upworkUser('USER', false);
    await openAiKey(other.id);
    const id = await save(other);
    const run = (body: Record<string, unknown>) => other.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send(body);
    expect((await run({}).expect(400)).body.error).toMatchObject({ code: 'PROMPT_MISSING', data: { steps: [1, 2, 3] } });
    expect((await run({ reference: false }).expect(400)).body.error.data).toEqual({ steps: [2, 3] });
    expect((await other.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(400)).body.error).toMatchObject({ code: 'PROMPT_MISSING', data: { steps: [2] } });
    const seen = (await other.agent.get(`/api/upwork/jobs/${id}/proposal`).expect(200)).body;
    expect(seen).toMatchObject({ runAll: false, steps: [{ promptSource: 'missing', status: 'idle' }, { status: 'idle' }, { status: 'idle' }, { promptSource: 'builtin' }] });
    const saved = await other.agent.put('/api/upwork/me/prompts').send({ '2': DEFAULT_PROMPTS[2], '3': 'Rewrite it.' }).expect(200);
    expect(saved.body.prompts).toMatchObject({ '1': { text: '', source: 'missing' }, '2': { source: 'custom' }, '3': { source: 'custom' } });
    await run({ reference: false }).expect(200);
    await other.agent.post(`/api/upwork/jobs/${id}/proposal/stop`).send({}).expect(200);
  });

  it('titles, the client info, Run all without reference work, and the bidder', async () => {
    await onKeys();
    const id = await save();
    replies.push('===BEGIN===\nTitle: A sales dashboard in two weeks\n\nHi Justin, …\n===END===', '===BEGIN===\nHi Justin, by hand.\n===END===');
    // Without reference work: card 1 does not run, Use value is off, no "Past project".
    const started = await user.agent.post(`/api/upwork/jobs/${id}/proposal/run-all`).send({ reference: false }).expect(200);
    expect(started.body.useLinks).toBe(false);
    await settle(id);
    expect(asked).toHaveLength(3);
    expect(asked[0]!.turns[0]!.text).toContain('\n\nClient info: Justin, Atlanta, United States\n\n');
    expect(asked[0]!.turns[0]!.text).not.toContain('\n\nPast project:');
    // Step 3 got the title with the text and gave none back: it keeps step 2's, and so does step 4.
    expect(asked[1]!.turns[0]!.text).toContain('### The title\nA sales dashboard in two weeks');
    let seen = await proposalOf(id);
    expect(seen.steps[0].text).toBeNull();
    expect(seen.steps[1]).toMatchObject({ subject: 'A sales dashboard in two weeks', text: 'Hi Justin, …\n\nBest Regards' });
    expect(seen.finalSubject).toBe('A sales dashboard in two weeks');

    // A title typed by hand; Undo brings back the one before with its text.
    const typed = await user.agent.put(`/api/upwork/jobs/${id}/proposal/2`).send({ text: 'Hi Justin, mine.', subject: 'My title' }).expect(200);
    expect(typed.body.steps[1]).toMatchObject({ subject: 'My title', text: 'Hi Justin, mine.', via: 'hand' });
    expect((await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/undo`).send({}).expect(200)).body.steps[1].subject).toBe('A sales dashboard in two weeks');

    // The bidder: kept on the job and first in the user's list; × takes a name out.
    await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Alex Smith', country: 'Poland' }).expect(200);
    seen = (await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Maria Lopez', country: 'Spain' }).expect(200)).body;
    expect(seen.bidder).toEqual({ name: 'Maria Lopez', country: 'Spain', address: null, rate: null, whatsapp: null });
    expect(seen.bidders).toEqual([
      { name: 'Maria Lopez', country: 'Spain', address: null, rate: null, whatsapp: null, profile: null },
      { name: 'Alex Smith', country: 'Poland', address: null, rate: null, whatsapp: null, profile: null },
    ]);
    expect((await user.agent.delete('/api/upwork/me/bidders').query({ name: 'alex smith' }).expect(200)).body.bidders).toEqual([
      { name: 'Maria Lopez', country: 'Spain', address: null, rate: null, whatsapp: null, profile: null },
    ]);

    // The bidder signs (2026-12-18): step 2 is out of date; run again, a name from the job becomes the bidder's.
    expect(seen.steps[1].staleWhy).toContain('the bidder changed');
    replies.push('===BEGIN===\nTitle: T\n\nHi Justin, …\n\nBest Regards,\nLoieto\n===END===');
    await user.agent.post(`/api/upwork/jobs/${id}/proposal/2/generate`).send({}).expect(200);
    await settle(id);
    expect(asked[3]!.turns[0]!.text).toContain('\n\nBidder: Maria Lopez, Spain\n\n');
    expect((await proposalOf(id)).steps[1]).toMatchObject({ text: 'Hi Justin, …\n\nBest Regards,\nMaria Lopez', outOfDate: false });
  });
});
