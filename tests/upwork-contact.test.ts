import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { BadGatewayError } from '../src/http/errors.js';
import { prisma } from '../src/prisma.js';
import { providers } from '../src/ai/web-search/index.js';
import { companyByDomain, companyInTitle, goodEmail, goodPhone, linkedinUrl, linkText, ownWebsite, plainSentence, readPage, realCompany, splitTitle } from '../src/upwork/contact-text.js';
import { icypeasWait, markdownToHtml, prospeoPace, signalhireWait, web } from '../src/upwork/contact-sources.js';
import { signalhireAddress } from '../src/upwork/signalhire-callback.js';
import { startContact, type StartContactInput } from '../src/upwork/contact.service.js';
import { createUser, keyOn, type TestUser } from './helpers.js';

// No network: the client's website is this map, the services are `answers`.
const pages = new Map<string, string>();


/** The real first job (Dec 2): its description as betaU saved it. */
const REAL = `Summary

Apps Built With AI (https://appsbuiltwithai.com/) builds web and mobile apps fast with modern AI coding tools.

Requirements
- Comfortable with Git, REST APIs, Node.js and Next.js

About us: https://appsbuiltwithai.com/

How to apply: Send your portfolio or GitHub.`;

describe('reading the description', () => {
  it('finds the client’s own website and company', () => {
    expect(ownWebsite(REAL)).toBe('appsbuiltwithai.com');
    expect(companyByDomain(REAL, 'appsbuiltwithai.com')).toBe('Apps Built With AI');
    expect(ownWebsite('Apps Built With AI (https://appsbuiltwithai.com/) builds apps.')).toBe('appsbuiltwithai.com');
    expect(ownWebsite('Our website is https://www.acme.co.uk/shop and it is slow.')).toBe('acme.co.uk');
    expect(ownWebsite('Please fix https://acme.com/cart today', 'Acme, Inc.')).toBe('acme.com');
  });

  it('takes no company that is none: "Individual", or the job title or a task in it (2026-12-07)', () => {
    expect(realCompany('Individual')).toBeNull();
    expect(realCompany('individual client.')).toBeNull();
    expect(realCompany('N/A')).toBeNull();
    // Upwork's sizes are no name either.
    for (const size of ['Small company', 'Small company (2-9 people)', 'Mid-sized company (10-99 people)', 'Medium company', 'Large company (1,000+ people)', 'Enterprise', 'Startup']) {
      expect(realCompany(size)).toBeNull();
    }
    // A head count is a size too (12-08: "2 people" showed as the company).
    for (const size of ['2 people', '2-9 people', '10 - 99 employees', '1,000+ people', '1 person']) {
      expect(realCompany(size)).toBeNull();
    }
    expect(realCompany('2 People Media')).toBe('2 People Media');
    expect(realCompany('Small Batch Coffee')).toBe('Small Batch Coffee');
    expect(realCompany('Large Media Group LLC')).toBe('Large Media Group LLC');
    const title = 'Consumer Electronics Engineer Needed — Compact Wearable Product Prototype';
    expect(realCompany('Compact Wearable Product Prototype', title)).toBeNull();
    expect(realCompany(title, title)).toBeNull();
    // A real company named in the title stays.
    expect(realCompany('BrightLeaf', 'BrightLeaf — Shopify store fixes')).toBe('BrightLeaf');
    expect(realCompany('Sterling Consulting Group', 'Website for Sterling Consulting Group')).toBe('Sterling Consulting Group');
    expect(realCompany('Individual Labs')).toBe('Individual Labs');
  });

  it('reads the company out of a job title: "Founder, Kohabit" (2026-12-08)', () => {
    expect(splitTitle('Founder, Kohabit')).toEqual({ role: 'Founder', company: 'Kohabit' });
    expect(splitTitle('Co-founder & CEO at Kohabit')).toEqual({ role: 'Co-founder & CEO', company: 'Kohabit' });
    expect(splitTitle('Founder, CEO @ Kohabit Inc. (Montreal)')).toEqual({ role: 'Founder, CEO', company: 'Kohabit Inc.' });
    expect(companyInTitle('Owner - Brightleaf Studio')).toBe('Brightleaf Studio');
    expect(companyInTitle('Founder of Kohabit, a condo management platform')).toBe('Kohabit');
    expect(companyInTitle('CEO | Acme')).toBe('Acme');
    // No company in it.
    for (const title of ['Founder', 'Founder & CEO', 'Founder, CEO', 'Job poster', 'Head of Product', 'VP of Sales', 'Director of Operations',
      'President, Board of Directors', 'Founder of a real estate startup', 'Owner, small business', 'Founder, Stealth Startup', 'Founder, Self-employed', null]) {
      expect(companyInTitle(title)).toBeNull();
    }
  });

  it('shows an AI’s reason as plain words: its citation links as their text, a cut one gone (2026-12-08)', () => {
    // Isabelle Da Silva's card, saved with the link cut at 300 characters.
    expect(plainSentence('I found no public source linking her or Weasy, a pet-products company, to the Upwork software project. ([linkedin.com](https · the job shows only a name and a place'))
      .toBe('I found no public source linking her or Weasy, a pet-products company, to the Upwork software project. · the job shows only a name and a place');
    // A whole link is kept, for the card to show as a link; its address is not counted in the limit.
    const kohabit = 'Founded Kohabit. ([kohabit.ca](https://www.kohabit.ca/press?utm_source=openai))';
    expect(plainSentence(kohabit)).toBe(kohabit);
    expect(linkText(kohabit)).toBe('Founded Kohabit. (kohabit.ca)');
    expect(plainSentence(`${'w'.repeat(280)} ([linkedin.com](https://www.linkedin.com/pub/dir/Isabelle/Da-Silva?utm_source=openai))`)).toContain('(https://www.linkedin.com/pub/dir/Isabelle/Da-Silva?utm_source=openai)');
    // Cut in half before: no address left.
    expect(plainSentence('Lists her in Winter Garden ([linkedin.com](https://www.linkedin.com/pub/dir/Isabelle/Da')).toBe('Lists her in Winter Garden');
    // Too long: cut at a word, never inside a link (the link goes whole).
    const long = plainSentence(`${'word '.repeat(70)}([site.com](https://site.com/a))`, 300);
    expect(long.endsWith('word…')).toBe(true);
    expect(long).not.toContain('site.com');
  });

  it('finds the sites the study log of 2026-12-07 showed it missed', () => {
    expect(ownWebsite('Hello, my name is Nick, owner of MVP Home Inspections LLC.\n\nThe website is mvphomeinspections.com and I want it updated.')).toBe('mvphomeinspections.com');
    expect(ownWebsite("Squarespace redesign for our firm.\n\nMy firm's website is nadiayakooblaw.com")).toBe('nadiayakooblaw.com');
    expect(ownWebsite('Website: This is brand new and not completely finished. [Predictandwarn.ai]Predictandwarn.ai\n\nCMS: WordPress')).toBe('predictandwarn.ai');
    expect(ownWebsite('We are FacilityOps.AI, and we have an existing agent. A site at learn.facilityops.ai later.', 'RoboSkill Inc. (FacilityOps AI)')).toBe('facilityops.ai');
    expect(ownWebsite("We're launching Hey Eeze (heyeeze.com), an AI family assistant.", 'Hey Eeze')).toBe('heyeeze.com');
    // Still not someone else's site.
    expect(ownWebsite('The website is similar to x1.com in style.')).toBeNull();
    expect(ownWebsite('Website: we like the look of x1.com')).toBeNull();
  });

  it('never takes an example, a tool or a shared site for it', () => {
    expect(ownWebsite('We are building a clone like https://airbnb.com with React.')).toBeNull();
    expect(ownWebsite('Something similar to Airbnb (https://airbnb.com) is needed.')).toBeNull();
    expect(ownWebsite('Integrate with Stripe (https://stripe.com) has to work.')).toBeNull();
    expect(ownWebsite('Scrape data from https://zillow.com every day.')).toBeNull();
    expect(ownWebsite('About us: https://www.linkedin.com/company/acme and https://docs.google.com/d/1')).toBeNull();
    expect(ownWebsite('Our platform integrates with https://hubspot.com.')).toBeNull();
  });

  it.each([
    'About us: https://acme.com/',
    'About us: acme.com',
    'Our website:\nhttps://acme.com',
    'About Us\nA small studio. Learn more at https://acme.com',
    'Similar to our current website: https://acme.com',
    'For reference, our website is https://acme.com',
    'Here are two reference projects:\n1. https://x1.com\n2. https://x2.com\n\nAbout us: https://acme.com/',
    'Our website (https://acme.com) needs a checkout. Reference: https://x1.com',
  ])('the client’s own: %j', (text) => expect(ownWebsite(text)).toBe('acme.com'));

  it.each([
    'Reference project: https://x1.com',
    'References:\nhttps://x1.com\nhttps://x2.com',
    'Reference sites\n\nWebsite: https://x1.com',
    'Example website: https://x1.com',
    'Sites we like\n- https://x1.com',
    'Our website should look like https://x1.com',
    'Our app needs the same design as https://x1.com',
    'Our previous project: https://x1.com',
    'Our client’s website: https://x1.com',
    'We are working with https://x1.com',
    'About us: we build apps.\nReference project: https://x1.com',
    'Our platform: ASP.NET, Node.js and socket.io',
    'Write to our company: jobs@acme.com',
  ])('a reference or someone else’s, ignored: %j', (text) => expect(ownWebsite(text)).toBeNull());

  it('checks emails, phones and LinkedIn links', () => {
    expect(goodEmail('Jane@Acme.com')).toBe('jane@acme.com');
    expect(goodEmail('logo@2x.png')).toBeNull();
    expect(goodEmail('you@example.com')).toBeNull();
    expect(goodPhone('tel:+1%20(404)%20555-0134')).toBe('+1 (404) 555-0134');
    expect(goodPhone('tel:123')).toBeNull();
    expect(linkedinUrl('http://uk.linkedin.com/in/jane-doe/?trk=x')).toBe('https://www.linkedin.com/in/jane-doe');
    expect(linkedinUrl('https://www.linkedin.com/jobs/view/1')).toBeNull();
  });

  it('reads a page a reader gave as Markdown', () => {
    const html = markdownToHtml('## Contact\n![x](https://acme.com/a.png)\n[Mail us](mailto:hello@acme.com) or [call](tel:+14045550134)');
    expect(readPage(html, 'https://acme.com/')).toMatchObject({ emails: ['hello@acme.com'], phones: ['+14045550134'] });
  });

  it('reads a page: the company, its founder and the pages to read next', () => {
    const facts = readPage(
      `<html><head><meta property="og:site_name" content="Acme">
       <script type="application/ld+json">{"@type":"Organization","name":"Acme LLC","telephone":"+1 404 555 0100","sameAs":["https://linkedin.com/company/acme"]}</script></head>
       <body><a href="/contact">Contact</a><a href="https://other.com/about">About</a><p>Write to hello@acme.com</p>
       <div class="team"><div><h3>Jane Doe</h3><p>Co-Founder &amp; CEO</p><a href="https://www.linkedin.com/in/janedoe/">in</a></div>
       <div><h3>Bob Ray</h3><p>Designer</p><a href="https://www.linkedin.com/in/bobray/">in</a></div></div></body></html>`,
      'https://acme.com/',
    );
    expect(facts).toMatchObject({
      emails: ['hello@acme.com'],
      phones: ['+1 404 555 0100'],
      companyName: 'Acme LLC',
      companyLinkedin: 'https://www.linkedin.com/company/acme',
      next: ['https://acme.com/contact'],
    });
    expect(facts.people).toEqual([
      { name: 'Jane Doe', title: 'Co-Founder & CEO', linkedin: 'https://www.linkedin.com/in/janedoe', email: null },
      { name: 'Bob Ray', title: null, linkedin: 'https://www.linkedin.com/in/bobray', email: null },
    ]);
  });
});

describe('Find contact info', () => {
  let user: TestUser;
  let asked: string[];
  let answers: Record<string, { status?: number; body: unknown }>;
  /** What was sent to each service (the last request's body). */
  let sent: Record<string, unknown>;

  beforeEach(async () => {
    pages.clear();
    vi.spyOn(web, 'page').mockImplementation(async (url) => {
      const html = pages.get(url);
      if (!html) throw new BadGatewayError('no page');
      return { finalUrl: url, html };
    });
    vi.spyOn(web, 'rendered').mockResolvedValue(null);
    Object.assign(icypeasWait, { everyMs: 1, maxMs: 2_000 });
    Object.assign(prospeoPace, { gapMs: 0, retryMs: [0, 0, 0] });
    asked = [];
    answers = {};
    sent = {};
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const path = url.hostname + url.pathname;
      if (typeof init?.body === 'string') sent[path] = JSON.parse(init.body);
      // Signing in looks up the address's place; a used key's credits are read again after: not part of this.
      if (url.hostname !== 'ipwho.is' && !/\/(account|usage|account-information|subscription-information|credits)$/.test(url.pathname)) asked.push(path);
      const answer = answers[path] ?? { body: {} };
      return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
    });
    user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
    await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Object.assign(icypeasWait, { everyMs: 3_000, maxMs: 60_000 });
    Object.assign(prospeoPace, { gapMs: 1_100, retryMs: [3_000, 10_000, 30_000] });
  });

  const giveKey = (userId: string, service: string, key = 'test-key-1234') =>
    prisma.userServiceKey.create({ data: { userId, service, keyEncrypted: encryptSecret(key), last4: key.slice(-4) } });

  let n = 0;
  /** A job, and this user's copy of it: the copy's id (the API's). */
  const addJob = async (data: Record<string, unknown> = {}, owner: TestUser = user) => {
    n += 1;
    const row = await prisma.upworkJob.create({
      data: { upworkId: `~01${n}`, url: 'https://www.upwork.com/jobs/~01', title: 'Job', description: REAL, clientCountry: 'United States', clientCity: 'Atlanta', ...data },
    });
    const link = await prisma.upworkJobUser.create({ data: { userId: owner.id, jobId: row.id } });
    return link.id;
  };
  const jobOf = async (id: string) => (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
  const view = async (id: string, who: TestUser = user) => (await who.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body;
  const find = async (id: string, input: StartContactInput, who: TestUser = user) => {
    await (await startContact(who.id, await jobOf(id), input)).done;
    return (await view(id, who)).contact;
  };

  it('reads the client’s website first, for free, and says when the service has no key', async () => {
    pages.set('https://appsbuiltwithai.com/', '<a href="mailto:hello@appsbuiltwithai.com">Mail</a><a href="tel:+14045550134">Call</a><p>a@stranger.com</p>');
    const id = await addJob();
    expect((await view(id)).contact).toMatchObject({ status: 'none', message: null, info: null });
    const contact = await find(id, { service: 'hunter' });
    expect(contact).toMatchObject({ status: 'found', message: 'Add your Hunter key on My profile.', service: 'hunter' });
    expect(contact.info).toMatchObject({
      company: 'Apps Built With AI',
      website: 'https://appsbuiltwithai.com',
      companyEmail: 'hello@appsbuiltwithai.com',
      companyPhone: '+14045550134',
      sources: ['Website'],
    });
    expect(asked).toEqual([]);
  });

  it('runs only the chosen service, with the clicking user’s own key', async () => {
    await giveKey(user.id, 'hunter');
    pages.set('https://appsbuiltwithai.com/', '<p>Hi</p>');
    answers['api.hunter.io/v2/domain-search'] = {
      body: { data: { domain: 'appsbuiltwithai.com', emails: [{ first_name: 'Jane', last_name: 'Doe', value: 'jane@appsbuiltwithai.com', position: 'Founder & CEO' }] } },
    };
    const contact = await find(await addJob(), { service: 'hunter' });
    expect(contact.info).toMatchObject({ name: 'Jane Doe', title: 'Founder & CEO', email: 'jane@appsbuiltwithai.com', sources: ['Hunter'] });
    expect(asked).toEqual(['api.hunter.io/v2/domain-search']);

    // Another job of the same client: the same contact, with nothing asked.
    asked = [];
    const again = await find(await addJob(), { service: 'hunter' });
    expect(again).toMatchObject({ status: 'found', message: 'Already found for another job of this client.', info: { email: 'jane@appsbuiltwithai.com' } });
    expect(asked).toEqual([]);
  });

  it('spends nothing when the service has nothing to look with', async () => {
    await giveKey(user.id, 'prospeo');
    const contact = await find(await addJob({ description: 'Fix my app.', clientName: 'Allan' }), { service: 'prospeo' });
    expect(contact).toMatchObject({ status: 'need_info', message: 'Prospeo needs the person’s LinkedIn, or the company or its website.' });
    expect(asked).toEqual([]);
  });

  it('Icypeas: the CEO with LinkedIn, then the email', async () => {
    await giveKey(user.id, 'icypeas');
    answers['app.icypeas.com/api/find-people'] = {
      body: { success: true, leads: [{ firstname: 'Jane', lastname: 'Doe', lastJobTitle: 'CEO', profileUrl: 'https://www.linkedin.com/in/janedoe' }] },
    };
    answers['app.icypeas.com/api/email-search'] = { body: { success: true, item: { _id: 'abc', status: 'NONE' } } };
    answers['app.icypeas.com/api/bulk-single-searchs/read'] = {
      body: { success: true, items: [{ status: 'FOUND', results: { emails: [{ email: 'jane@appsbuiltwithai.com', certainty: 'ultra_sure' }] } }] },
    };
    const contact = await find(await addJob(), { service: 'icypeas' });
    expect(contact.info).toMatchObject({ name: 'Jane Doe', linkedin: 'https://www.linkedin.com/in/janedoe', email: 'jane@appsbuiltwithai.com', sources: ['Icypeas'] });
  });

  it('goes on with the next key of the service when one is out of credits or busy (several keys, 2026-12-07)', async () => {
    const a = await giveKey(user.id, 'prospeo', 'prospeo-key-AAAA');
    const b = await prisma.userServiceKey.create({ data: { userId: user.id, service: 'prospeo', keyEncrypted: encryptSecret('prospeo-key-BBBB'), last4: 'BBBB', position: 1 } });
    const c = await prisma.userServiceKey.create({ data: { userId: user.id, service: 'prospeo', keyEncrypted: encryptSecret('prospeo-key-CCCC'), last4: 'CCCC', position: 2 } });
    const id = await addJob();
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Jane Doe' }).expect(200);
    const tried: string[] = [];
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      if (url.pathname !== '/enrich-person') return new Response('{}', { status: url.hostname === 'api.prospeo.io' ? 200 : 404 });
      const key = (init.headers as Record<string, string>)['X-KEY']!;
      tried.push(key.slice(-4));
      if (key.endsWith('AAAA')) return new Response('{}', { status: 429 });
      if (key.endsWith('BBBB')) return new Response(JSON.stringify({ error: true, error_code: 'INSUFFICIENT_CREDITS' }), { status: 400 });
      return new Response(JSON.stringify({ error: false, person: { full_name: 'Jane Doe', email: { revealed: true, email: 'jane@appsbuiltwithai.com' } } }));
    });
    const contact = await find(id, { service: 'prospeo' });
    // A 429 is asked again 3 times (waited out) before the key counts as failed.
    expect(tried).toEqual(['AAAA', 'AAAA', 'AAAA', 'AAAA', 'BBBB', 'CCCC']);
    expect(contact).toMatchObject({ status: 'found', info: { email: 'jane@appsbuiltwithai.com' } });
    expect(contact.message).toContain('Prospeo key ····AAAA, ····BBBB failed, so key ····CCCC was used.');
    // The key that worked is the default now; the failed ones follow, each with its reason.
    const keys = await prisma.userServiceKey.findMany({ where: { userId: user.id, service: 'prospeo' }, orderBy: { position: 'asc' } });
    expect(keys.map((k) => k.id)).toEqual([c.id, a.id, b.id]);
    expect(keys.map((k) => k.problem)).toEqual([null, 'Prospeo: too many requests (its rate limit), even after waiting. Try again in a minute.', 'Prospeo has no credits left.']);

    // The next search starts with it.
    tried.length = 0;
    await find(id, { service: 'prospeo', again: true });
    expect(tried).toEqual(['CCCC']);
  });

  it('waits out Prospeo’s rate limit instead of failing, and says when today’s limit is used up (2026-12-07)', async () => {
    const key = await giveKey(user.id, 'prospeo', 'prospeo-key-AAAA');
    const id = await addJob();
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Jane Doe' }).expect(200);
    let calls = 0;
    let daily = false;
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      if (url.pathname !== '/enrich-person') return new Response('{}', { status: url.hostname === 'api.prospeo.io' ? 200 : 404 });
      calls++;
      if (daily) return new Response('{}', { status: 429, headers: { 'x-daily-request-left': '0', 'x-daily-rate-limit': '75', 'x-daily-reset-seconds': '7200' } });
      if (calls === 1) return new Response('{}', { status: 429, headers: { 'x-daily-request-left': '40', 'x-minute-request-left': '3' } });
      return new Response(JSON.stringify({ error: false, person: { full_name: 'Jane Doe', email: { revealed: true, email: 'jane@appsbuiltwithai.com' } } }));
    });
    // Too many at once: asked again, found, the key is fine.
    const contact = await find(id, { service: 'prospeo' });
    expect(calls).toBe(2);
    expect(contact).toMatchObject({ status: 'found', info: { email: 'jane@appsbuiltwithai.com' } });
    expect((await prisma.userServiceKey.findUniqueOrThrow({ where: { id: key.id } })).problem).toBeNull();

    // Today's requests used up: not asked again, said so.
    daily = true;
    calls = 0;
    const later = await find(id, { service: 'prospeo', again: true });
    expect(calls).toBe(1);
    expect(later.message).toContain("Prospeo: today's limit of 75 requests is used up (again in 2 h).");
  });

  it('does not take another person’s number, and notes a refused key on My profile', async () => {
    await giveKey(user.id, 'prospeo');
    const id = await addJob();
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Jane Doe' }).expect(200);
    answers['api.prospeo.io/enrich-person'] = {
      body: { error: false, person: { full_name: 'John Smith', mobile: { revealed: true, mobile: '+1 404-555-0199' } } },
    };
    const contact = await find(id, { service: 'prospeo' });
    expect(contact.info).toMatchObject({ name: 'Jane Doe', phone: null });

    await giveKey(user.id, 'hunter');
    answers['api.hunter.io/v2/email-finder'] = { status: 401, body: {} };
    // A refused key is refused when its credits are read again too.
    answers['api.hunter.io/v2/account'] = { status: 401, body: {} };
    const failed = await find(id, { service: 'hunter' });
    expect(failed.message).toContain('Hunter refused the API key.');
    const me = await user.agent.get('/api/upwork/me').expect(200);
    expect(me.body.keys.find((k: { service: string }) => k.service === 'hunter').problem).toMatch(/^Hunter refused/);
    expect(JSON.stringify(failed)).not.toContain('test-key');
  });

  it('Prospeo: a person with only a first name and a LinkedIn is looked up by the LinkedIn alone', async () => {
    await giveKey(user.id, 'prospeo');
    const id = await addJob({ clientName: 'Matt' });
    const jobId = await jobOf(id);
    await prisma.upworkJob.update({
      where: { id: jobId },
      data: {
        people: [
          {
            id: 'matt', name: 'Matt', title: 'Job poster', company: null, location: null, linkedin: 'https://www.linkedin.com/in/realmattschmitt',
            match: 'strong', reason: 'job poster', source: null, foundBy: 'ChatGPT', right: true, addedAt: new Date().toISOString(),
            contact: { status: 'none', message: null, at: null, by: null, info: null },
          },
        ],
      },
    });
    const findMatt = async () => {
      await (await startContact(user.id, jobId, { service: 'prospeo', personId: 'matt' })).done;
      return (await view(id)).people[0].contact;
    };
    answers['api.prospeo.io/enrich-person'] = {
      body: { error: false, person: { full_name: 'Matt Schmitt', email: { status: 'VERIFIED', revealed: true, email: 'matt@schmittco.com' } } },
    };
    const found = await findMatt();
    expect(sent['api.prospeo.io/enrich-person']).toEqual({ data: { linkedin_url: 'https://www.linkedin.com/in/realmattschmitt' } });
    expect(found).toMatchObject({ status: 'found', info: { name: 'Matt', email: 'matt@schmittco.com', sources: ['Prospeo'] } });

    // No match: it says so, and what was asked.
    answers['api.prospeo.io/enrich-person'] = { status: 400, body: { error: true, error_code: 'NO_MATCH' } };
    const none = await findMatt();
    expect(none.message).toContain('Prospeo has no match for this LinkedIn.');
  });

  it('Prospeo: a LinkedIn it does not know is asked again by the full name at the company; another employer is warned of', async () => {
    await giveKey(user.id, 'prospeo');
    const id = await addJob({ description: 'Need help with a strategy deck.', clientName: 'Keith', clientCompany: 'Sterling Consulting Group' });
    const jobId = await jobOf(id);
    const keith = {
      id: 'keith', name: 'Keith Bailey', title: 'Co-founder', company: 'Sterling Consulting Group', location: null,
      linkedin: 'https://www.linkedin.com/in/keithfbailey', match: 'possible', reason: 'same name', source: null, foundBy: 'ChatGPT',
      right: false, addedAt: new Date().toISOString(), contact: { status: 'none', message: null, at: null, by: null, info: null },
    };
    await prisma.upworkJob.update({ where: { id: jobId }, data: { people: [keith] } });
    const bodies: Array<Record<string, unknown>> = [];
    /** What Prospeo answers: by the LinkedIn, and by the name. */
    const prospeo = (byLinkedin: unknown, byName: unknown) =>
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { data?: Record<string, unknown> };
        if (!new URL(input).pathname.endsWith('/enrich-person')) return new Response('{}', { status: 200 });
        bodies.push(body.data ?? {});
        const answer = body.data?.['linkedin_url'] ? byLinkedin : byName;
        return new Response(JSON.stringify(answer ?? { error: true, error_code: 'NO_MATCH' }), { status: answer ? 200 : 400 });
      });
    const findKeith = async () => {
      bodies.length = 0;
      await (await startContact(user.id, jobId, { service: 'prospeo', personId: 'keith' })).done;
      return (await view(id)).people[0].contact;
    };

    // Neither: both were asked, and the card says so.
    prospeo(null, null);
    const none = await findKeith();
    expect(bodies).toEqual([
      { linkedin_url: 'https://www.linkedin.com/in/keithfbailey' },
      { full_name: 'Keith Bailey', company_name: 'Sterling Consulting Group' },
    ]);
    expect(none.message).toContain('Prospeo has no match for this LinkedIn, nor for Keith Bailey at Sterling Consulting Group.');

    // Found by the name, with another LinkedIn: taken, with a warning.
    prospeo(null, {
      error: false,
      person: { full_name: 'Keith Bailey', linkedin_url: 'https://www.linkedin.com/in/keith-bailey-scg', email: { revealed: true, email: 'keith@sterlingcg.com' } },
      company: { name: 'Sterling Consulting Group', domain: 'sterlingcg.com' },
    });
    const byName = await findKeith();
    expect(byName).toMatchObject({ status: 'found', info: { email: 'keith@sterlingcg.com', sources: ['Prospeo'] } });
    expect(byName.message).toContain('Prospeo does not know this LinkedIn: found by the name at Sterling Consulting Group.');
    expect(byName.info.warning).toContain('with another LinkedIn: https://www.linkedin.com/in/keith-bailey-scg');

    // Found by the LinkedIn, working somewhere else: warned, and not asked again.
    prospeo(
      {
        error: false,
        person: {
          full_name: 'Keith Bailey',
          email: { revealed: true, email: 'keith@keithbaileycommunications.com' },
          job_history: [{ company_name: 'Keith Bailey Communications', current: true }, { company_name: 'Decker Communications', current: false }],
        },
        company: { name: 'Keith Bailey Communications', domain: 'keithbaileycommunications.com' },
      },
      null,
    );
    const other = await findKeith();
    expect(bodies).toHaveLength(1);
    expect(other.info.warning).toBe('Prospeo says this LinkedIn is Keith Bailey at Keith Bailey Communications, not Sterling Consulting Group. It may be another person.');
    // The person is a weak match now: a proposal gets only the company (proposal.service personOf).
    expect((await view(id)).people[0].weak).toBe(other.info.warning);

    // The same company: no warning (the old one goes).
    prospeo(
      { error: false, person: { full_name: 'Keith Bailey', email: { revealed: true, email: 'kb@sterlingcg.com' } }, company: { name: 'Sterling Consulting', domain: 'sterlingcg.com' } },
      null,
    );
    expect((await findKeith()).info.warning).toBeNull();
    // No doubt any more: no longer a weak match.
    expect((await view(id)).people[0].weak).toBeNull();
  });

  describe('SignalHire (2026-12-08)', () => {
    const SH = 'www.signalhire.com/api/v1/candidate';
    const candidate = {
      fullName: 'Robin Neuss',
      headLine: 'Founder at Wow House Studio',
      contacts: [
        { type: 'email', value: 'robin@gmail.com', rating: 70, subType: 'personal' },
        { type: 'email', value: 'robin@wowhouse.studio', rating: 100, subType: 'work' },
        { type: 'phone', value: '+1 512 555 0144', rating: 100, subType: 'work_phone' },
        { type: 'phone', value: '+1 512 555 0199', rating: 100, subType: 'mobile' },
      ],
      social: [{ type: 'li', link: 'https://www.linkedin.com/in/robin-neuss', rating: 100 }],
      experience: [{ position: 'Founder', company: 'Wow House Studio', current: true, website: 'wowhouse.studio' }],
    };
    afterEach(() => {
      vi.restoreAllMocks();
      signalhireWait.maxMs = 90_000;
    });

    it('by the LinkedIn, answered at once from its records when romva has no public address', async () => {
      vi.spyOn(signalhireAddress, 'base').mockReturnValue(null);
      await giveKey(user.id, 'signalhire');
      const id = await addJob({ clientCompany: 'Wow House Studio', description: 'Fix the site.' });
      await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Robin Sisk', linkedin: 'https://www.linkedin.com/in/robin-neuss' }).expect(200);
      answers[`${SH}/search`] = { body: [{ item: 'https://www.linkedin.com/in/robin-neuss', status: 'success', candidate }] };
      const contact = await find(id, { service: 'signalhire', again: true });
      expect(sent[`${SH}/search`]).toEqual({ items: ['https://www.linkedin.com/in/robin-neuss'], withoutWaterfall: true });
      expect(contact).toMatchObject({ status: 'found', message: 'SignalHire found Robin Neuss by this LinkedIn.' });
      // The work email and the mobile first; every one kept.
      expect(contact.info).toMatchObject({ email: 'robin@wowhouse.studio', phone: '+1 512 555 0199', sources: expect.arrayContaining(['SignalHire']), warning: null });
      expect(contact.info.emails).toEqual(expect.arrayContaining(['robin@wowhouse.studio', 'robin@gmail.com']));
      expect(contact.info.phones).toEqual(expect.arrayContaining(['+1 512 555 0199', '+1 512 555 0144']));
    });

    it('waits for its answer at romva’s own address (fresh contacts), and ignores one nobody waits for', async () => {
      vi.spyOn(signalhireAddress, 'base').mockReturnValue('https://romva.test');
      await giveKey(user.id, 'signalhire');
      const id = await addJob({ clientCompany: 'Wow House Studio', description: 'Fix the site.' });
      await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Robin Neuss', linkedin: 'https://www.linkedin.com/in/robin-neuss' }).expect(200);
      let callback = '';
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input);
        if (url.pathname === '/api/v1/candidate/search') {
          callback = (JSON.parse(String(init?.body)) as { callbackUrl: string }).callbackUrl;
          // SignalHire sends the answer a moment later, without signing in.
          setTimeout(() => {
            void user.agent.post(callback.replace('https://romva.test', '')).send([{ item: 'x', status: 'success', candidate }]).then(() => undefined);
          }, 20);
          return new Response(JSON.stringify({ requestId: 7 }), { status: 201 });
        }
        return new Response('{}', { status: 200 });
      });
      const contact = await find(id, { service: 'signalhire', again: true });
      expect(callback).toMatch(/^https:\/\/romva\.test\/api\/upwork\/signalhire\/answer\/[0-9a-f]{48}$/);
      expect(contact.info).toMatchObject({ email: 'robin@wowhouse.studio', phone: '+1 512 555 0199' });
      // Late or made up: 200 (SignalHire wants it), nothing done.
      await user.agent.post(callback.replace('https://romva.test', '')).send([]).expect(200);
      await user.agent.post('/api/upwork/signalhire/answer/nope').send([]).expect(200);

      // No answer in time: said so.
      signalhireWait.maxMs = 50;
      vi.stubGlobal('fetch', async (input: string) =>
        new Response(JSON.stringify(new URL(input).pathname.endsWith('/search') ? { requestId: 8 } : {}), { status: new URL(input).pathname.endsWith('/search') ? 201 : 200 }),
      );
      const lateId = await addJob({ clientCompany: 'Wow House Studio', description: 'x' });
      await user.agent.put(`/api/upwork/jobs/${lateId}/contact`).send({ name: 'Robin Neuss', linkedin: 'https://www.linkedin.com/in/robin-neuss' }).expect(200);
      const late = await find(lateId, { service: 'signalhire', again: true });
      expect(late.message).toContain('SignalHire did not send its answer within 0 s. Try again later.');
    });

    it('no LinkedIn: its people search at the company (the name, then the top), then the one picked by its uid', async () => {
      vi.spyOn(signalhireAddress, 'base').mockReturnValue(null);
      await giveKey(user.id, 'signalhire');
      const id = await addJob({ clientCompany: 'Kohabit', clientName: 'Benjamin', description: 'Condo app design.' });
      const bodies: unknown[] = [];
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const path = new URL(input).pathname;
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        if (path.endsWith('/searchByQuery')) {
          bodies.push(body);
          return new Response(JSON.stringify({ requestId: 1, total: 2, profiles: [
            { uid: 'u-cto', fullName: 'Marc Roy', experience: [{ company: 'Kohabit', title: 'CTO' }] },
            { uid: 'u-ben', fullName: 'Benjamin Desmarez', experience: [{ company: 'Kohabit', title: 'Co-Founder & CEO' }] },
          ] }), { status: 200 });
        }
        if (path.endsWith('/candidate/search')) {
          bodies.push(body);
          return new Response(JSON.stringify([{ item: 'u-ben', status: 'success', candidate: { fullName: 'Benjamin Desmarez', contacts: [{ type: 'email', value: 'ben@kohabit.ca', rating: 100, subType: 'work' }], social: [], experience: [{ position: 'CEO', company: 'Kohabit', current: true }] } }]), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      });
      const contact = await find(id, { service: 'signalhire', again: true });
      expect(bodies).toEqual([
        { currentCompany: '"Kohabit"', size: 10, currentTitle: '(Founder OR "Co-Founder" OR Owner OR CEO OR "Chief Executive Officer" OR President OR "Managing Director")' },
        { items: ['u-ben'], withoutWaterfall: true },
      ]);
      expect(contact.info).toMatchObject({ name: 'Benjamin Desmarez', email: 'ben@kohabit.ca', sources: expect.arrayContaining(['SignalHire']), sure: false });
      expect(contact.message).toBe('SignalHire’s people search at Kohabit found Benjamin Desmarez, Co-Founder & CEO.');
    });

    it('says plainly when the one it lists has no contacts, and when the day’s searches are used up', async () => {
      vi.spyOn(signalhireAddress, 'base').mockReturnValue(null);
      await giveKey(user.id, 'signalhire');
      answers[`${SH}/searchByQuery`] = { body: { requestId: 1, total: 1, profiles: [{ uid: 'u-r', fullName: 'Robin Sisk', experience: [{ company: 'Wow House Studio', title: 'Founder' }] }] } };
      answers[`${SH}/search`] = { body: [{ item: 'u-r', status: 'failed' }] };
      const none = await find(await addJob({ clientCompany: 'Wow House Studio', clientName: 'Robin Sisk', description: 'x' }), { service: 'signalhire', again: true });
      expect(sent[`${SH}/searchByQuery`]).toEqual({ currentCompany: '"Wow House Studio"', size: 10, fullName: 'Robin Sisk' });
      expect(none.message).toContain('SignalHire’s people search at Wow House Studio lists Robin Sisk, Founder, but SignalHire has no contact details for them.');

      answers[`${SH}/searchByQuery`] = { status: 402, body: {} };
      const used = await find(await addJob({ clientCompany: 'Wow House Studio', clientName: 'Robin Sisk', description: 'y' }), { service: 'signalhire', again: true });
      expect(used.message).toContain('SignalHire: today’s people searches are used up (its daily search limit).');
    });
  });

  describe('Prospeo with the role and the company: "Founder, Kohabit" (2026-12-08)', () => {
    /** The card the quick find made: the company only in the title, the job without one. */
    const benjamin = {
      id: 'ben', name: 'Benjamin Desmarez', title: 'Founder, Kohabit', role: 'poster', company: null, location: 'Montreal, Canada', linkedin: null,
      match: 'possible', reason: 'Desmarez founded Kohabit in Montreal', source: null, foundBy: 'Job page', right: false,
      addedAt: new Date().toISOString(), contact: { status: 'none', message: null, at: null, by: null, info: null },
    };
    const lead = (id: string, name: string, title: string, company = 'Kohabit', linkedin: string | null = null) => ({
      person: { person_id: id, full_name: name, current_job_title: title, linkedin_url: linkedin, email: { status: 'VERIFIED', revealed: false } },
      company: { name: company, domain: `${company.toLowerCase()}.ca`, website: `https://${company.toLowerCase()}.ca` },
    });
    let calls: Array<{ path: string; body: Record<string, unknown> }>;
    /** Prospeo: enrich by the name, by the id (each id its email), and the people search. */
    const prospeo = (byName: unknown, search: unknown, emails: Record<string, string>) =>
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const path = new URL(input).pathname;
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        if (path === '/account-information') return new Response('{}', { status: 200 });
        calls.push({ path, body });
        const no = (code: string) => new Response(JSON.stringify({ error: true, error_code: code }), { status: 400 });
        if (path === '/search-person') {
          // Its name filter: only those full names (as Prospeo has them) come back.
          const named = (body['filters'] as { person_name?: { include: string[] } } | undefined)?.person_name?.include ?? null;
          const rows = ((search as { results?: Array<{ person: { full_name: string } }> } | null)?.results ?? []).filter((r) => !named || named.includes(r.person.full_name));
          return rows.length ? new Response(JSON.stringify({ ...(search as object), results: rows }), { status: 200 }) : no('NO_RESULTS');
        }
        const data = (body['data'] ?? {}) as Record<string, string>;
        if (data['person_id']) {
          const email = emails[data['person_id']];
          const found = ((search as { results?: Array<{ person: { person_id: string } }> } | null)?.results ?? []).find((r) => r.person.person_id === data['person_id']);
          return email && found
            ? new Response(JSON.stringify({ error: false, person: { ...found.person, email: { revealed: true, email } } }), { status: 200 })
            : no('NO_MATCH');
        }
        return byName ? new Response(JSON.stringify(byName), { status: 200 }) : no('NO_MATCH');
      });
    const setUp = async (people: unknown[], job: Record<string, unknown> = {}) => {
      if (!(await prisma.userServiceKey.count({ where: { userId: user.id, service: 'prospeo' } }))) await giveKey(user.id, 'prospeo');
      const id = await addJob({ description: 'Condo app design.', clientName: 'Benjamin', clientCity: 'Montreal', clientCountry: 'Canada', ...job });
      const jobId = await jobOf(id);
      await prisma.upworkJob.update({ where: { id: jobId }, data: { people: people as never } });
      return { id, jobId };
    };
    const findFor = async (id: string, jobId: string, personId: string | null) => {
      calls = [];
      await (await startContact(user.id, jobId, { service: 'prospeo', personId, again: true })).done;
      const job = await view(id);
      return personId ? job.people.find((p: { id: string }) => p.id === personId).contact : job.contact;
    };

    it('takes the company from the title, and asks Prospeo for the full name there', async () => {
      const { id, jobId } = await setUp([benjamin]);
      expect((await view(id)).people[0].company).toBe('Kohabit');
      prospeo({ error: false, person: { full_name: 'Benjamin Desmarez', email: { revealed: true, email: 'ben@kohabit.ca' } }, company: { name: 'Kohabit', domain: 'kohabit.ca' } }, null, {});
      const found = await findFor(id, jobId, 'ben');
      expect(calls).toEqual([{ path: '/enrich-person', body: { data: { full_name: 'Benjamin Desmarez', company_name: 'Kohabit' } } }]);
      expect(found).toMatchObject({ status: 'found', info: { email: 'ben@kohabit.ca', sources: ['Prospeo'] } });
    });

    it('the full name unknown there: its people search by the role, then the email by Prospeo’s id', async () => {
      const { id, jobId } = await setUp([benjamin]);
      prospeo(null, { error: false, results: [lead('p-cto', 'Marc Roy', 'CTO'), lead('p-ben', 'Benjamin Desmarez', 'Co-Founder & CEO', 'Kohabit', 'https://www.linkedin.com/in/bdesmarez')] }, { 'p-ben': 'benjamin@kohabit.ca' });
      const found = await findFor(id, jobId, 'ben');
      // By the name there first (Prospeo's name filter), whatever their role.
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/enrich-person']);
      expect(calls[1]!.body).toEqual({ page: 1, filters: { company: { names: { include: ['Kohabit'] } }, person_name: { include: ['Benjamin Desmarez', 'Ben Desmarez'] } } });
      expect(calls[2]!.body).toEqual({ data: { person_id: 'p-ben' } });
      expect(found).toMatchObject({
        status: 'found',
        info: { name: 'Benjamin Desmarez', email: 'benjamin@kohabit.ca', linkedin: 'https://www.linkedin.com/in/bdesmarez', sources: ['Prospeo'], sure: false, warning: null },
      });
      expect(found.message).toContain('Prospeo has no match for Benjamin Desmarez at Kohabit. Prospeo’s people search at Kohabit (Founder) found Benjamin Desmarez, Co-Founder & CEO.');

      // Another last name with the first name: taken with a warning (a weak match); nobody of that name: nothing taken.
      const second = await setUp([benjamin]);
      prospeo(null, { error: false, results: [lead('p-b2', 'Benjamin Tremblay', 'Founder')] }, { 'p-b2': 'bt@kohabit.ca' });
      const other = await findFor(second.id, second.jobId, 'ben');
      expect(other.info.warning).toBe('Possible match: Prospeo has no Benjamin Desmarez at Kohabit, but found Benjamin Tremblay (Founder) there, with the same first name. It may be another person.');
      expect(other.info.email).toBe('bt@kohabit.ca');
      expect((await view(second.id)).people[0].weak).toBe(other.info.warning);
      const third = await setUp([benjamin]);
      prospeo(null, { error: false, results: [lead('p-cto', 'Marc Roy', 'CTO')] }, { 'p-cto': 'marc@kohabit.ca' });
      const none = await findFor(third.id, third.jobId, 'ben');
      // Not there by the name: then its founders and chiefs.
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/search-person']);
      expect(calls[2]!.body).toEqual({ page: 1, filters: { company: { names: { include: ['Kohabit'] } }, person_seniority: { include: ['Founder/Owner', 'C-Suite'] } } });
      expect(none.message).toContain('Prospeo’s people search at Kohabit (Founder) found 1, none named Benjamin.');
    });

    it('the LinkedIn and the name unknown to Prospeo: its people search finds them by their own LinkedIn, under a new name (Robin Sisk → Neuss)', async () => {
      const robin = {
        ...benjamin, id: 'robin', name: 'Robin Sisk', title: 'COO / Co-Founder / Marketing & Strategy at Wow House Studio', company: 'Wow House Studio',
        linkedin: 'https://www.linkedin.com/in/robinsisk', match: 'strong',
      };
      const { id, jobId } = await setUp([robin], { clientCompany: 'Wow House Studio', clientName: 'Jonah' });
      prospeo(
        null,
        { error: false, results: [lead('p-j', 'Jonah Neuss', 'CEO & Co-Founder', 'Wow House Studio'), lead('p-r', 'Robin Neuss', 'Founder', 'Wow House Studio', 'https://www.linkedin.com/in/robinsisk/')] },
        { 'p-r': 'robin@wowhouse.studio' },
      );
      const found = await findFor(id, jobId, 'robin');
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/enrich-person', '/search-person', '/search-person', '/enrich-person']);
      expect(calls[4]!.body).toEqual({ data: { person_id: 'p-r' } });
      expect(found).toMatchObject({ status: 'found', info: { email: 'robin@wowhouse.studio', warning: null } });
      expect(found.message).toContain('Prospeo has no match for this LinkedIn, nor for Robin Sisk at Wow House Studio.');
      expect(found.message).toContain('found Robin Neuss, Founder (the same LinkedIn; the name is Robin Neuss now).');
      expect((await view(id)).people[0].weak).toBeNull();
    });

    it('a small company’s people listed only as "Robin S." with nothing behind them (real Prospeo answer, 2026-12-08): said plainly, no weak match', async () => {
      const robin = { ...benjamin, id: 'robin', name: 'Robin Sisk', title: 'COO at Wow House Studio', company: 'Wow House Studio', linkedin: 'https://www.linkedin.com/in/robinsisk', match: 'strong' };
      const { id, jobId } = await setUp([robin], { clientCompany: 'Wow House Studio' });
      const gated = (pid: string, first: string, last: string) => ({
        person: { person_id: pid, first_name: first, last_name: last, full_name: `${first} ${last}`, linkedin_url: null, current_job_title: null, job_history: [], gated: true, email: { status: 'UNAVAILABLE', revealed: null, email: null } },
        company: { name: 'Wow House Studio', domain: 'wowhouse.studio', website: 'https://wowhouse.studio' },
      });
      prospeo(null, { error: false, results: [gated('p-r', 'Robin', 'S.'), gated('p-j', 'Jonah', 'N.')] }, {});
      const contact = await findFor(id, jobId, 'robin');
      // The search says UNAVAILABLE: no lookup by its id (nothing to get).
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/enrich-person', '/search-person', '/search-person']);
      // Her LinkedIn was known already: no email added.
      expect(contact.info.email).toBeNull();
      expect(contact.message).toContain('found Robin S., but Prospeo has no email for them (its search says email: UNAVAILABLE).');
      expect((await view(id)).people[0].weak).toBeNull();
    });

    it('picks the one who really works there: a verified email, not a listed "CEO" without one (real Intercom answer, 2026-12-08)', async () => {
      const row = (pid: string, name: string, title: string, status: string) => ({
        person: { person_id: pid, full_name: name, current_job_title: title, linkedin_url: `https://www.linkedin.com/in/${pid}`, email: { status, revealed: false }, mobile: { status: 'UNAVAILABLE' } },
        company: { name: 'Intercom', domain: 'intercom.io', website: 'https://intercom.com' },
      });
      const { id, jobId } = await setUp([], { clientCompany: 'Intercom', clientName: null, description: 'About us: https://intercom.com/' });
      prospeo(null, { error: false, results: [row('mara', 'Mara Agazzone', 'CEO', 'UNAVAILABLE'), row('fergal', 'Fergal Reid', 'Chief AI Officer', 'VERIFIED')] }, { fergal: 'fergal@intercom.io' });
      const found = await findFor(id, jobId, null);
      expect(calls.map((c) => c.path)).toEqual(['/search-person', '/enrich-person']);
      expect(calls[1]!.body).toEqual({ data: { person_id: 'fergal' } });
      expect(found.info).toMatchObject({ name: 'Fergal Reid', email: 'fergal@intercom.io' });

      // Only the one without: no lookup, said why; a stranger's LinkedIn is not kept as the client's.
      const second = await setUp([], { clientCompany: 'Intercom', clientName: null, description: 'About us: https://intercom.com/ ' });
      prospeo(null, { error: false, results: [row('mara', 'Mara Agazzone', 'CEO', 'UNAVAILABLE')] }, {});
      const none = await findFor(second.id, second.jobId, null);
      expect(calls.map((c) => c.path)).toEqual(['/search-person']);
      expect(none.message).toContain('found Mara Agazzone, CEO, but Prospeo has no email for them (its search says email: UNAVAILABLE).');
      expect(none.info).toMatchObject({ email: null, linkedin: null });
    });

    it('a similar name from Prospeo (asked by the full name): its email kept, and the card says why it is only possible', async () => {
      const { id, jobId } = await setUp([benjamin]);
      prospeo({ error: false, person: { full_name: 'Benoit Desmarez', current_job_title: 'Founder', email: { revealed: true, email: 'benoit@kohabit.ca' } }, company: { name: 'Kohabit' } }, null, {});
      const found = await findFor(id, jobId, 'ben');
      expect(found).toMatchObject({ status: 'found', info: { email: 'benoit@kohabit.ca', sure: false } });
      expect(found.info.warning).toBe('Possible match: asked for Benjamin Desmarez at Kohabit, Prospeo gave Benoit Desmarez (Founder) at Kohabit, a similar name. It may be another person.');
      expect((await view(id)).people[0].weak).toBe(found.info.warning);

      // A short form of the first name ("Ben" for "Benjamin") is the same name: no doubt.
      const second = await setUp([benjamin]);
      prospeo({ error: false, person: { full_name: 'Ben Desmarez', current_job_title: 'Founder', email: { revealed: true, email: 'ben@kohabit.ca' } }, company: { name: 'Kohabit' } }, null, {});
      const same = await findFor(second.id, second.jobId, 'ben');
      expect(same.info).toMatchObject({ email: 'ben@kohabit.ca', warning: null });
    });

    it('short first names: "Mike Lancia" is asked as "Michael Lancia" too, and taken as the same person (2026-12-08)', async () => {
      const mike = { ...benjamin, id: 'mike', name: 'Mike Lancia', title: null, company: 'Zyntra' };
      const { id, jobId } = await setUp([mike], { clientCompany: 'Zyntra', clientName: 'Mike' });
      prospeo(null, { error: false, results: [lead('p-m', 'Michael Lancia', 'Founder', 'Zyntra')] }, { 'p-m': 'michael@zyntra.ca' });
      const found = await findFor(id, jobId, 'mike');
      expect(calls[1]!.body).toEqual({ page: 1, filters: { company: { names: { include: ['Zyntra'] } }, person_name: { include: ['Mike Lancia', 'Michael Lancia'] } } });
      expect(found.info).toMatchObject({ email: 'michael@zyntra.ca', warning: null });
    });

    it('an "Owner" of a company of hundreds is not its owner: the chief with a verified email is taken (Intercom, 2026-12-08)', async () => {
      const row = (pid: string, name: string, title: string, status: string) => ({
        person: { person_id: pid, full_name: name, current_job_title: title, linkedin_url: null, email: { status, revealed: false } },
        company: { name: 'Intercom', domain: 'intercom.io', website: 'https://intercom.com', employee_count: 1117 },
      });
      const { id, jobId } = await setUp([], { clientCompany: 'Intercom', clientName: null, description: 'About us: https://intercom.com/' });
      prospeo(null, { error: false, results: [row('eugene', 'Eugene Potemkin', 'Owner', 'VERIFIED'), row('jordan', 'Jordan Neill', 'COO', 'VERIFIED')] }, { jordan: 'jordan@intercom.io', eugene: 'eugene@intercom.com' });
      const found = await findFor(id, jobId, null);
      expect(found.info).toMatchObject({ name: 'Jordan Neill', email: 'jordan@intercom.io' });

      // A small company's owner is its owner.
      const small = (pid: string, name: string, title: string) => ({ ...row(pid, name, title, 'VERIFIED'), company: { name: 'Brightleaf', website: 'https://brightleaf.co', employee_count: 6 } });
      const second = await setUp([], { clientCompany: 'Brightleaf', clientName: null, description: 'About us: https://brightleaf.co/' });
      prospeo(null, { error: false, results: [small('ops', 'Ann Lee', 'COO'), small('own', 'Tom Ray', 'Owner')] }, { own: 'tom@brightleaf.co', ops: 'ann@brightleaf.co' });
      expect((await findFor(second.id, second.jobId, null)).info).toMatchObject({ name: 'Tom Ray', email: 'tom@brightleaf.co' });
    });

    it('nobody at the website: the company by its name, but not another company of that name (2026-12-08)', async () => {
      const at = (pid: string, name: string, site: string | null) => ({
        person: { person_id: pid, full_name: name, current_job_title: 'Founder', linkedin_url: null, email: { status: 'VERIFIED', revealed: false } },
        company: { name: 'MVP Home Inspections', ...(site ? { website: `https://${site}`, domain: site } : {}) },
      });
      // Prospeo: nobody with the website; by the name, one with no website and one of another company.
      const byName = { error: false, results: [at('p-other', 'Nick Other', 'mvp-inspect.com'), at('p-nick', 'Nick Bawadi', null)] };
      const { id, jobId } = await setUp([], { clientCompany: 'MVP Home Inspections', clientName: 'Nick Bawadi', description: 'Our website is https://mvphomeinspections.com/' });
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const path = new URL(input).pathname;
        const body = JSON.parse(String(init?.body ?? '{}')) as { data?: Record<string, string>; filters?: { company?: { websites?: unknown } } };
        if (path === '/account-information') return new Response('{}', { status: 200 });
        calls.push({ path, body: body as Record<string, unknown> });
        const no = (code: string) => new Response(JSON.stringify({ error: true, error_code: code }), { status: 400 });
        if (path === '/search-person') return body.filters?.company?.websites ? no('NO_RESULTS') : new Response(JSON.stringify(byName), { status: 200 });
        if (body.data?.['person_id'] === 'p-nick') return new Response(JSON.stringify({ error: false, person: { full_name: 'Nick Bawadi', email: { revealed: true, email: 'nick@mvphomeinspections.com' } } }), { status: 200 });
        return no('NO_MATCH');
      });
      const found = await findFor(id, jobId, null);
      // The poster by name first (one request: the website), then the searches: at the website, then by the company's name.
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/search-person', '/search-person', '/enrich-person']);
      expect(calls[0]!.body).toEqual({ data: { full_name: 'Nick Bawadi', company_website: 'mvphomeinspections.com' } });
      expect(calls[3]!.body).toEqual({ page: 1, filters: { company: { names: { include: ['MVP Home Inspections'] } }, person_name: { include: ['Nick Bawadi', 'Nicholas Bawadi'] } } });
      expect(found.info).toMatchObject({ name: 'Nick Bawadi', email: 'nick@mvphomeinspections.com', sure: false });
      expect(found.message).toContain('Prospeo’s people search at the name MVP Home Inspections (it has no company with the website mvphomeinspections.com) found Nick Bawadi');
    });

    it('a first name only ("Ben"): the person of that first name at the company itself, before one at "Kohabit Shoes"', async () => {
      const ben = { ...benjamin, id: 'b', name: 'Ben', title: null, match: 'strong' };
      const { id, jobId } = await setUp([ben], { clientCompany: 'Kohabit' });
      prospeo(
        null,
        { error: false, results: [lead('p-x', 'Ben Other', 'Founder', 'Kohabit Shoes'), lead('p-ceo', 'Alice Martin', 'CEO'), lead('p-ben', 'Benjamin Desmarez', 'Founder')] },
        { 'p-ben': 'benjamin@kohabit.ca', 'p-x': 'ben@shoes.com' },
      );
      const found = await findFor(id, jobId, 'b');
      expect(calls.map((c) => c.path)).toEqual(['/search-person', '/enrich-person']);
      expect(calls[1]!.body).toEqual({ data: { person_id: 'p-ben' } });
      expect(found).toMatchObject({ status: 'found', info: { name: 'Benjamin Desmarez', email: 'benjamin@kohabit.ca', sure: false } });
      expect(found.info.warning).toBe('Possible match: Prospeo’s people search found Benjamin Desmarez (Founder) at Kohabit: only the first name “Ben” and the company fit. It may be another person.');
    });

    it('the job’s own contact with no name: the founder or CEO at the company’s website; nobody there costs nothing', async () => {
      const { id, jobId } = await setUp([], { clientName: null, description: 'About us: https://kohabit.ca/' });
      prospeo(null, { error: false, results: [lead('p-cto', 'Marc Roy', 'CTO'), lead('p-ceo', 'Alice Martin', 'Founder & CEO')] }, { 'p-ceo': 'alice@kohabit.ca' });
      const found = await findFor(id, jobId, null);
      expect(calls[0]!.body).toMatchObject({ filters: { company: { websites: { include: ['kohabit.ca'] } } } });
      expect(found).toMatchObject({ status: 'found', info: { name: 'Alice Martin', title: 'Founder & CEO', email: 'alice@kohabit.ca' } });

      const empty = await setUp([], { clientName: null, clientCompany: 'Kohabit', description: 'Condo app.' });
      prospeo(null, null, {});
      const none = await findFor(empty.id, empty.jobId, null);
      expect(calls.map((c) => c.path)).toEqual(['/search-person']);
      expect(none).toMatchObject({ status: 'not_found' });
      expect(none.message).toContain('Prospeo’s people search at Kohabit found nobody.');
    });
  });

  it('reads Prospeo’s email in any shape it comes, and says what Prospeo answered when there is none (2026-12-08)', async () => {
    await giveKey(user.id, 'prospeo');
    const id = await addJob();
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Jerome Licata', linkedin: 'https://www.linkedin.com/in/jeromelicata' }).expect(200);
    const answer = (email: unknown) => {
      answers['api.prospeo.io/enrich-person'] = { body: { error: false, person: { full_name: 'Jerome Licata', linkedin_url: 'https://www.linkedin.com/in/jeromelicata', email } } };
    };
    // A plain address, and one without "revealed": taken.
    answer('jerome@appsbuiltwithai.com');
    expect((await find(id, { service: 'prospeo', again: true })).info.email).toBe('jerome@appsbuiltwithai.com');
    answer({ status: 'VERIFIED', email: 'jl@appsbuiltwithai.com' });
    expect((await find(id, { service: 'prospeo', again: true })).info.emails).toContain('jl@appsbuiltwithai.com');
    // None: Prospeo's own word is said.
    answer({ status: 'UNAVAILABLE', revealed: false });
    const none = await find(id, { service: 'prospeo', again: true });
    expect(none.message).toContain('Prospeo has no email for Jerome Licata. Its answer: email status UNAVAILABLE, not revealed.');
  });

  it('asks Prospeo for the email only, or (the key set to phone) only a person with a mobile; keeps every email and phone', async () => {
    const key = await giveKey(user.id, 'prospeo');
    const id = await addJob();
    const jobId = await jobOf(id);
    await prisma.upworkJob.update({
      where: { id: jobId },
      data: {
        people: [
          {
            id: 'jane', name: 'Jane Doe', title: 'Founder', company: 'Apps Built With AI', location: null, linkedin: 'https://www.linkedin.com/in/janedoe',
            match: 'strong', reason: 'same company', source: null, foundBy: 'ChatGPT', right: true, addedAt: new Date().toISOString(),
            contact: { status: 'none', message: null, at: null, by: null, info: null },
          },
        ],
      },
    });
    // The picked person's contact, as the job page shows it.
    const find = async (_id: string, input: StartContactInput) => {
      await (await startContact(user.id, jobId, { ...input, personId: 'jane' })).done;
      return (await view(id)).people[0].contact;
    };
    const prospeo = (person: Record<string, unknown>) => {
      answers['api.prospeo.io/enrich-person'] = { body: { error: false, person: { full_name: 'Jane Doe', ...person } } };
    };
    prospeo({ email: { revealed: true, email: 'jane@appsbuiltwithai.com' } });
    const byEmail = await find(id, { service: 'prospeo' });
    expect(byEmail.info).toMatchObject({ email: 'jane@appsbuiltwithai.com', phone: null });
    expect(sent['api.prospeo.io/enrich-person']).not.toHaveProperty('enrich_mobile');
    expect(sent['api.prospeo.io/enrich-person']).not.toHaveProperty('only_verified_mobile');

    // Found again with another email: it is the one shown, and the first one is kept.
    prospeo({ email: { revealed: true, email: 'jane.doe@appsbuiltwithai.com' } });
    const again = await find(id, { service: 'prospeo', again: true });
    expect(again.info.email).toBe('jane.doe@appsbuiltwithai.com');
    expect(again.info.emails).toEqual(['jane.doe@appsbuiltwithai.com', 'jane@appsbuiltwithai.com']);

    // The key set to phone: the phone comes with its email, which becomes the email shown.
    await user.agent.patch('/api/me/keys/prospeo').send({ finds: 'phone' }).expect(200);
    expect((await prisma.userServiceKey.findUniqueOrThrow({ where: { id: key.id } })).finds).toBe('phone');
    prospeo({ mobile: { revealed: true, mobile_international: '+1 404-555-0177' }, email: { revealed: true, email: 'jd@appsbuiltwithai.com' } });
    const byPhone = await find(id, { service: 'prospeo', again: true });
    expect(sent['api.prospeo.io/enrich-person']).toMatchObject({ enrich_mobile: true, only_verified_mobile: true });
    expect(byPhone.info).toMatchObject({ email: 'jd@appsbuiltwithai.com', phone: '+1 404-555-0177' });
    expect(byPhone.info.emails).toEqual(['jd@appsbuiltwithai.com', 'jane.doe@appsbuiltwithai.com', 'jane@appsbuiltwithai.com']);

    // Another phone later: shown, the first one kept.
    prospeo({ mobile: { revealed: true, mobile_international: '+1 404-555-0188' } });
    const second = await find(id, { service: 'prospeo', again: true });
    expect(second.info.phone).toBe('+1 404-555-0188');
    expect(second.info.phones).toEqual(['+1 404-555-0188', '+1 404-555-0177']);
    expect(second.info.email).toBe('jd@appsbuiltwithai.com');
    // The phone came without an email: the card says Prospeo had none, so it is not taken for one lost here.
    expect(second.message).toContain('Prospeo has no email for Jane Doe (only the phone).');
    expect(second.message).toContain('Its answer: no email in its answer.');

    prospeo({ mobile: { revealed: true, mobile_international: '+1 404-555-0199' }, email: { status: 'VERIFIED', revealed: false } });
    const hidden = await find(id, { service: 'prospeo', again: true });
    expect(hidden.message).toContain('Prospeo has an email for Jane Doe but did not reveal it.');
  });

  it('sets what a Prospeo key finds only for a saved Prospeo key', async () => {
    await user.agent.patch('/api/me/keys/prospeo').send({ finds: 'phone' }).expect(400);
    await giveKey(user.id, 'hunter');
    await user.agent.patch('/api/me/keys/hunter').send({ finds: 'phone' }).expect(400);
    await user.agent.patch('/api/me/keys/prospeo').send({ finds: 'fax' }).expect(400);
    await user.agent.patch('/api/me/keys/prospeo').send({}).expect(400);
    await giveKey(user.id, 'prospeo');
    const me = await user.agent.get('/api/upwork/me').expect(200);
    expect(me.body.keys.find((k: { service: string }) => k.service === 'prospeo').finds).toBe('email');
    expect(me.body.keys.find((k: { service: string }) => k.service === 'hunter').finds).toBeNull();
    const saved = await user.agent.patch('/api/me/keys/prospeo').send({ finds: 'phone' }).expect(200);
    expect(saved.body).toMatchObject({ service: 'prospeo', finds: 'phone' });
  });

  it('keeps what was typed in by hand, and removes it when emptied', async () => {
    const id = await addJob();
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ email: 'nope' }).expect(400);
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ linkedin: 'https://x.com/jane' }).expect(400);
    const saved = await user.agent
      .put(`/api/upwork/jobs/${id}/contact`)
      .send({ name: 'Jane Doe', phone: '+1 (404) 555-0111', linkedin: 'linkedin.com/in/janedoe/', website: 'appsbuiltwithai.com' })
      .expect(200);
    expect(saved.body.contact).toMatchObject({
      status: 'found',
      info: { phone: '+1 (404) 555-0111', linkedin: 'https://www.linkedin.com/in/janedoe', website: 'https://appsbuiltwithai.com', mode: 'manual', sources: ['By hand'] },
    });
    pages.set('https://appsbuiltwithai.com/', '<a href="mailto:hello@appsbuiltwithai.com">Mail</a>');
    const contact = await find(id, { service: 'tavily' });
    expect(contact.info).toMatchObject({ name: 'Jane Doe', phone: '+1 (404) 555-0111', companyEmail: 'hello@appsbuiltwithai.com', mode: 'manual' });

    const emptied = await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({}).expect(200);
    expect(emptied.body.contact).toMatchObject({ status: 'none', info: null });
  });

  it('finds one person’s contact, and two people at once keep both', async () => {
    await giveKey(user.id, 'hunter');
    const id = await addJob();
    const jobId = await jobOf(id);
    const person = (name: string, linkedin: string) => ({
      id: name.split(' ')[0]!.toLowerCase(), name, title: 'Founder', company: 'Apps Built With AI', location: null, linkedin, match: 'strong',
      reason: 'same company', source: null, foundBy: 'ChatGPT', right: false, addedAt: new Date().toISOString(),
      contact: { status: 'none', message: null, at: null, by: null, info: null },
    });
    await prisma.upworkJob.update({
      where: { id: jobId },
      data: { people: [person('Jane Doe', 'https://www.linkedin.com/in/janedoe'), person('Sam Poe', 'https://www.linkedin.com/in/sampoe')] },
    });
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      const name = url.searchParams.get('full_name') ?? '';
      const [first, last] = name.split(' ');
      return new Response(JSON.stringify({ data: { first_name: first, last_name: last, email: `${first?.toLowerCase()}@appsbuiltwithai.com` } }), { status: 200 });
    });
    const [a, b] = await Promise.all([
      startContact(user.id, jobId, { service: 'hunter', personId: 'jane' }),
      startContact(user.id, jobId, { service: 'hunter', personId: 'sam' }),
    ]);
    await Promise.all([a.done, b.done]);
    const people = (await view(id)).people as Array<{ id: string; contact: { status: string; info: { email: string } } }>;
    expect(people.find((p) => p.id === 'jane')?.contact).toMatchObject({ status: 'found', info: { email: 'jane@appsbuiltwithai.com' } });
    expect(people.find((p) => p.id === 'sam')?.contact).toMatchObject({ status: 'found', info: { email: 'sam@appsbuiltwithai.com' } });

    await user.agent.patch(`/api/upwork/jobs/${id}/people/sam`).send({ right: true }).expect(200);
    const marked = await user.agent.patch(`/api/upwork/jobs/${id}/people/jane`).send({ right: true }).expect(200);
    expect(marked.body.people.filter((p: { right: boolean }) => p.right).map((p: { id: string }) => p.id)).toEqual(['jane']);
    const removed = await user.agent.delete(`/api/upwork/jobs/${id}/people/sam`).expect(200);
    expect(removed.body.people).toHaveLength(1);
    await user.agent.put(`/api/upwork/jobs/${id}/people/jane/contact`).send({ phone: '+1 404 555 0100' }).expect(200);
    const typed = await view(id);
    expect(typed.people[0].contact).toMatchObject({ status: 'found', info: { phone: '+1 404 555 0100', mode: 'manual' } });
  });

  it('asks an AI with the user’s key, keeping only details it gives a page for', async () => {
    await giveKey(user.id, 'openai');
    await keyOn(user.id, 'chatgpt', ['contactAi']);
    const ask = vi.fn(async () =>
      JSON.stringify({
        name: 'Jane Doe',
        email: { value: 'jane@appsbuiltwithai.com', source: 'https://appsbuiltwithai.com/team' },
        phone: { value: '+1 404 555 0177', source: '' },
        linkedin: { value: 'https://www.linkedin.com/in/...', source: 'https://example.com' },
      }),
    );
    providers.chatgpt = { ask, check: async () => ({}) };
    const contact = await find(await addJob(), { service: 'chatgpt' });
    expect(contact).toMatchObject({ status: 'found', service: 'chatgpt', via: 'api' });
    expect(contact.info).toMatchObject({ email: 'jane@appsbuiltwithai.com', phone: null, linkedin: null });
    expect(contact.info.sources).toContain('ChatGPT (not checked)');
    delete providers.chatgpt;
  });

  it('is only for the job’s users; a second click waits for the search that runs', async () => {
    const id = await addJob();
    const other = await createUser();
    await prisma.user.update({ where: { id: other.id }, data: { upworkRole: 'USER' } });
    await other.agent.post('/api/auth/login').send({ email: other.email, password: other.password }).expect(200);
    await other.agent.post(`/api/upwork/jobs/${id}/contact/find`).send({ service: 'hunter' }).expect(404);
    await other.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'X' }).expect(404);

    const jobId = await jobOf(id);
    await prisma.upworkJob.update({ where: { id: jobId }, data: { contactStatus: 'finding', contactAt: new Date(), contactBy: 'hunter' } });
    const waiting = await user.agent.post(`/api/upwork/jobs/${id}/contact/find`).send({ service: 'hunter' }).expect(202);
    expect(waiting.body.contact.status).toBe('finding');
    // Cut off by a restart: shown as failed, and it can be started again.
    await prisma.upworkJob.update({ where: { id: jobId }, data: { contactAt: new Date(Date.now() - 10 * 60_000) } });
    const list = await user.agent.get('/api/upwork/jobs').expect(200);
    expect(list.body.items[0].contact.status).toBe('failed');
    await user.agent.post(`/api/upwork/jobs/${id}/contact/find`).send({}).expect(400);
    const started = await user.agent.post(`/api/upwork/jobs/${id}/contact/find`).send({ service: 'hunter' }).expect(202);
    expect(started.body.id).toBe(id);
    expect(started.body.done).toBeUndefined();
    await vi.waitFor(async () =>
      expect((await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } })).contactStatus).not.toBe('finding'),
    );
    expect((await user.agent.get('/api/upwork/contact-services').expect(200)).body).toEqual({ website: true, hunter: false, tavily: false, prospeo: false, icypeas: false, signalhire: false });
  });
});
