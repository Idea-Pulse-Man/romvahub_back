import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { BadGatewayError } from '../src/http/errors.js';
import { prisma } from '../src/prisma.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { providers } from '../src/ai/web-search/index.js';
import { EMPTY_CONTACT, companyByDomain, companyInTitle, goodEmail, goodPhone, isSharedHost, linkedinUrl, linkText, ownWebsite, plainSentence, readPage, realCompany, splitTitle, withoutFamous } from '../src/upwork/contact-text.js';
import { addPeople, peopleOf } from '../src/upwork/people.js';
import { posterPerson } from '../src/upwork/linkedin.service.js';
import { parseLinkedinAnswer } from '../src/upwork/questions.js';
import { icypeasWait, markdownToHtml, prospeoPace, signalhireWait, web } from '../src/upwork/contact-sources.js';
import { signalhireAddress } from '../src/upwork/signalhire-callback.js';
import { nearness, sizeClass, startContact, type StartContactInput } from '../src/upwork/contact.service.js';
import { countryCode } from '../src/upwork/countries.js';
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
    // Nor a short form (12-22: "CAD", then "LLM" with the website rational.is).
    for (const word of ['CAD', 'LLM', 'LLMs', 'AI', 'AI/ML', 'RAG']) expect(realCompany(word)).toBeNull();
    expect(realCompany('LLM Labs')).toBe('LLM Labs');
    // Nor a kind of work (12-22: "Backend Development", from a past job's title).
    for (const work of ['Backend Development', 'Full-Stack Development', 'Trading Software', 'Web Design Services', 'DevOps', 'DevOps Engineer', 'TypeScript', 'PostgreSQL', 'FinTech', 'ManyChat', 'VoIP', 'Pty Ltd', 'White-Label Agency']) expect(realCompany(work)).toBeNull();
    for (const name of ['Dovetail Development', 'Backend Development LLC', 'OnIndus', 'DevOps Labs', 'Bright Digital Marketing']) expect(realCompany(name)).toBe(name);
    // Nor a famous company the job works with (12-22: "Unity" and unity.com on Salim's job).
    for (const name of ['Unity', 'Unity Technologies', 'Shopify', 'Google LLC']) expect(realCompany(name), name).toBeNull();
    for (const name of ['Unity Wellness', 'Appleton Homes']) expect(realCompany(name)).toBe(name);
    for (const site of ['unity.com', 'assetstore.unity.com', 'manychat.com', 'huggingface.co']) expect(isSharedHost(site), site).toBe(true);
    for (const site of ['unitywellness.com', 'unity.de', 'decodingmoneyserenity.com']) expect(isSharedHost(site), site).toBe(false);
    expect(ownWebsite('We are building a game. Our website: https://unity.com/games', 'Unity')).toBeNull();
    const answer = parseLinkedinAnswer(
      JSON.stringify({
        poster_name: 'Salim',
        company: { name: 'Unity', website: 'https://unity.com', email: { value: 'press@unity.com', source: 'https://unity.com/contact' } },
        people: [
          { name: 'Matt Bromberg', role: 'ceo', title: 'CEO', company: 'Unity', reason: 'CEO of Unity', match: 'strong', source: 'https://unity.com/about' },
          { name: 'Salim Haddad', role: 'other', title: 'Studio lead', company: 'Haddad Games', reason: 'Same name', match: 'strong', source: 'https://haddad.example/about' },
        ],
      }),
    )!;
    expect(answer.client).toMatchObject({ posterName: 'Salim', company: null, website: null, companyEmail: null });
    expect(peopleOf(addPeople([], answer.people, 'Gemini')).map((person) => person.name)).toEqual(['Salim Haddad']);
    // One saved before, without a new search; typed by hand stays.
    const old = { ...EMPTY_CONTACT, company: 'Unity', website: 'https://unity.com', companyEmail: 'press@unity.com', email: 'salim@haddad.example', emails: ['salim@haddad.example', 'press@unity.com'] };
    expect(withoutFamous(old)).toMatchObject({ company: null, website: null, companyEmail: null, email: 'salim@haddad.example', emails: ['salim@haddad.example'] });
    expect(withoutFamous({ ...old, mode: 'manual' }).company).toBe('Unity');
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

describe('Prospeo: places and company sizes', () => {
  it('reads Upwork’s company size', () => {
    expect(sizeClass('Small company (2-9 people)')).toBe('small');
    expect(sizeClass('2 people')).toBe('small');
    expect(sizeClass(null)).toBe('small');
    expect(sizeClass('Mid-sized company (10-99 people)')).toBe('mid');
    expect(sizeClass('Large company (1,000+ people)')).toBe('big');
    expect(sizeClass('Enterprise')).toBe('big');
  });

  it('says how near two places are: the city, the state, the country, or another country', () => {
    const at = (city: string | null, state: string | null, country: string | null) => ({ city, state, country });
    expect(nearness(at('Sandy Springs', 'Georgia', 'United States'), at('sandy springs', null, 'USA'))).toBe(3);
    expect(nearness(at('Atlanta', 'Georgia', 'United States'), at('Sandy Springs', 'Georgia', 'United States'))).toBe(2);
    expect(nearness(at('Austin', 'Texas', 'United States'), at(null, null, 'US'))).toBe(1);
    expect(nearness(at('London', null, 'United Kingdom'), at(null, null, 'UK'))).toBe(1);
    expect(nearness(at('Paris', null, 'France'), at('Paris', 'Texas', 'United States'))).toBe(-1);
    expect(nearness(at(null, null, null), at('Paris', null, 'France'))).toBe(0);
  });

  it('takes Upwork’s three letters for the countries they are: GBR is the United Kingdom (real jobs, 2026-12-09)', () => {
    expect(countryCode('GBR')).toBe('GB');
    expect(countryCode('United Kingdom')).toBe('GB');
    expect(countryCode('England')).toBe('GB');
    expect(countryCode('UK')).toBe('GB');
    expect(countryCode('AUS')).toBe('AU');
    expect(countryCode('POL')).toBe('PL');
    expect(countryCode('CAN')).toBe('CA');
    expect(countryCode('USA')).toBe('US');
    expect(countryCode('Macedonia')).toBe('MK');
    expect(countryCode('U Arab')).toBe('AE');
    expect(countryCode('Saint Kitts and Nevis')).toBe(countryCode('St. Kitts & Nevis'));
    expect(countryCode('Ontario')).toBeNull();
    const at = (city: string | null, state: string | null, country: string | null) => ({ city, state, country });
    expect(nearness(at('London', 'England', 'United Kingdom'), at('London', null, 'GBR'))).toBe(3);
    expect(nearness(at('Brisbane', 'Queensland', 'Australia'), at('Sydney', null, 'AUS'))).toBe(1);
    expect(nearness(at('Warsaw', null, 'Poland'), at('Gliwice', null, 'POL'))).toBe(1);
    expect(nearness(at('Toronto', 'Ontario', 'Canada'), at(null, null, 'USA'))).toBe(-1);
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
    expect(contact).toMatchObject({ status: 'need_info', message: 'Prospeo needs the person’s LinkedIn, or the company or its website (or their full name and the client’s city).' });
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

  it('one man on three cards (12-23): "Said", "Arislanov" and "Saidakhmad Arislanov" on said-arislanov-… are one; Merge does the rest by hand', async () => {
    const linkedin = 'https://www.linkedin.com/in/said-arislanov-65758bba';
    const none = { status: 'none', message: null, at: null, by: null, info: null };
    const on = (email: string) => ({ ...none, status: 'found', info: { ...EMPTY_CONTACT, linkedin, email, emails: [email] } }) as unknown as Prisma.InputJsonObject;
    const poster = (cid: string, name: string, contact: Prisma.InputJsonObject = none, extra = {}) => ({ id: cid, name, role: 'poster', match: 'strong', reason: 'r', foundBy: 'Job page', addedAt: new Date().toISOString(), contact, ...extra });
    const three = [poster('a', 'Arislanov', on('said@asosystems.com')), poster('b', 'Said'), poster('c', 'Saidakhmad Arislanov', on('stars3@asosystems.com'), { title: 'Founder' })];
    for (const order of [three, [...three].reverse(), [three[1], three[2], three[0]]]) {
      const people = peopleOf(structuredClone(order));
      expect(people.map((p) => p.name)).toEqual(['Saidakhmad Arislanov']);
      expect(people[0]!.contact.info!.emails).toEqual(expect.arrayContaining(['said@asosystems.com', 'stars3@asosystems.com']));
    }
    expect(peopleOf(structuredClone(three.slice(0, 2))).map((p) => p.name)).toEqual(['Said Arislanov']);
    // Another first name on that LinkedIn is someone else.
    expect(peopleOf([poster('a', 'Said Arislanov', on('said@asosystems.com')), poster('b', 'Olga')])).toHaveLength(2);

    const id = await addJob({ clientName: 'Mike' });
    const jobId = await jobOf(id);
    await prisma.upworkJob.update({ where: { id: jobId }, data: { people: [poster('m', 'Mike'), poster('w', 'Xin Wang', { ...none, status: 'found', info: { ...EMPTY_CONTACT, email: 'xin@wang.example', emails: ['xin@wang.example'] } as unknown as Prisma.InputJsonObject })] } });
    await user.agent.post(`/api/upwork/jobs/${id}/people/m/merge`).send({ withId: 'nobody' }).expect(404);
    const merged = (await user.agent.post(`/api/upwork/jobs/${id}/people/m/merge`).send({ withId: 'w' }).expect(200)).body.people;
    expect(merged).toMatchObject([{ id: 'm', name: 'Xin Wang', aka: ['Mike'], contact: { info: { email: 'xin@wang.example' } } }]);
    // Found under the old name again: still that card.
    const again = peopleOf([...merged, poster('x', 'Mike')]);
    expect(again.map((p) => p.name)).toEqual(['Xin Wang']);
  });

  it('a last name alone or mistyped on the job page is the full name’s card (12-29: "Cresi", Michael Cresci); near first names are not', async () => {
    const none = { status: 'none', message: null, at: null, by: null, info: null };
    const card = (cid: string, name: string, extra = {}) => ({ id: cid, name, role: 'poster', match: 'strong', reason: 'r', foundBy: 'Job page', addedAt: new Date().toISOString(), contact: none, ...extra });
    const michael = card('m', 'Michael Cresci', { linkedin: 'https://www.linkedin.com/in/michaelcresci', title: 'President' });
    const namesOf = (...cards: unknown[]) => peopleOf(structuredClone(cards)).map((p) => p.name);
    for (const word of ['Cresi', 'Cresci', 'Micheal']) {
      expect(namesOf(michael, card('c', word))).toEqual(['Michael Cresci']);
      expect(namesOf(card('c', word), michael)).toEqual(['Michael Cresci']);
    }
    expect(namesOf(card('a', 'Maria Lopez'), card('b', 'Marina'))).toHaveLength(2);
    expect(namesOf(card('a', 'Kevin Martin'), card('b', 'Martin'), card('c', 'Martin Smith'))).toHaveLength(2);
    expect(namesOf(michael, card('c', 'Cresi', { linkedin: 'https://www.linkedin.com/in/ana-cresi' }))).toHaveLength(2);
    expect(namesOf(card('a', 'Martin'), card('b', 'Luis Marin', { role: 'ceo' }))).toHaveLength(2);
    expect(namesOf(card('a', 'Marin'), card('b', 'Luis Marin', { role: 'ceo' }))).toEqual(['Luis Marin']);
    // An unsure full name stays unsure in both orders.
    const maybe = { ...michael, match: 'possible' };
    for (const cards of [[maybe, card('c', 'Cresi')], [card('c', 'Cresi'), maybe]]) expect(peopleOf(structuredClone(cards))).toMatchObject([{ name: 'Michael Cresci', match: 'possible' }]);

    const id = await addJob({ clientName: 'Michael', clientNames: ['Michael', 'Cresi'] });
    const jobId = await jobOf(id);
    await prisma.upworkJob.update({ where: { id: jobId }, data: { people: [michael, card('c', 'Cresi')] as Prisma.InputJsonValue } });
    expect(await posterPerson(jobId, 'Cresi')).toBe('m');
    expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body).toMatchObject({ client: { names: ['Michael'] } });
  });

  it('Icypeas with only a LinkedIn: reads it, then asks for the email at the employer’s website it names', async () => {
    await giveKey(user.id, 'icypeas');
    const linkedin = 'https://www.linkedin.com/in/darnellcameron';
    const id = await addJob({ description: 'Fix my app.', clientName: 'Cameron' });
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ linkedin }).expect(200);
    answers['app.icypeas.com/api/scrape/profile'] = {
      body: {
        success: true,
        status: 'FOUND',
        result: {
          firstname: 'Darnell',
          lastname: 'Cameron',
          headline: 'Sales manager',
          url: linkedin,
          worksFor: [
            { name: 'IcyPace', jobTitle: 'Sales Manager', endDate: '0000-01-01T00:00:00.000Z', company: { name: 'IcyPace', website: 'https://www.icypace.com' } },
            { name: 'Old Co', jobTitle: 'Rep', endDate: '2020-01-01T00:00:00.000Z', company: { name: 'Old Co', website: 'https://oldco.com' } },
          ],
        },
      },
    };
    answers['app.icypeas.com/api/email-search'] = { body: { success: true, item: { _id: 'abc', status: 'NONE' } } };
    answers['app.icypeas.com/api/bulk-single-searchs/read'] = {
      body: { success: true, items: [{ status: 'FOUND', results: { emails: [{ email: 'darnell@icypace.com', certainty: 'ultra_sure' }] } }] },
    };
    const contact = await find(id, { service: 'icypeas' });
    expect(asked).toEqual(['app.icypeas.com/api/scrape/profile', 'app.icypeas.com/api/email-search', 'app.icypeas.com/api/bulk-single-searchs/read']);
    expect(sent['app.icypeas.com/api/email-search']).toEqual({ firstname: 'Darnell', lastname: 'Cameron', domainOrCompany: 'icypace.com' });
    expect(contact.info).toMatchObject({ name: 'Darnell Cameron', title: 'Sales Manager', linkedin, email: 'darnell@icypace.com', sources: expect.arrayContaining(['Icypeas']) });
    expect(contact.message).toContain('Icypeas read this LinkedIn: Darnell Cameron at IcyPace, no email on it. Icypeas found darnell@icypace.com for Darnell Cameron at icypace.com.');
  });

  it('Icypeas: the LinkedIn’s full name (nickname left out) replaces a short card name, and its company without a website is asked', async () => {
    await giveKey(user.id, 'icypeas');
    const linkedin = 'https://www.linkedin.com/in/abharris';
    const id = await addJob({ description: 'Plan my tours.', clientName: 'Ab' });
    const jobId = await jobOf(id);
    const ab = { id: 'ab', name: 'Ab', title: 'Job poster', company: null, location: null, linkedin, match: 'strong', reason: null, source: null, foundBy: 'ChatGPT', right: true, addedAt: new Date().toISOString() };
    await prisma.upworkJob.update({ where: { id: jobId }, data: { people: [{ ...ab, contact: { status: 'none', message: null, at: null, by: null, info: null } }] } });
    answers['app.icypeas.com/api/scrape/profile'] = {
      body: { success: true, status: 'FOUND', result: { firstname: 'Abby "Ab Traxx"', lastname: 'Harris', worksFor: [{ endDate: '0000-01-01T00:00:00.000Z', company: { name: 'Astor Row Tour' } }] } },
    };
    answers['app.icypeas.com/api/email-search'] = { body: { success: true, item: { _id: 'abc', status: 'NONE' } } };
    answers['app.icypeas.com/api/bulk-single-searchs/read'] = { body: { success: true, items: [{ status: 'NOT_FOUND', results: { emails: [] } }] } };
    await (await startContact(user.id, jobId, { service: 'icypeas', personId: 'ab' })).done;
    const person = (await view(id)).people[0];
    expect(sent['app.icypeas.com/api/email-search']).toEqual({ firstname: 'Abby', lastname: 'Harris', domainOrCompany: 'Astor Row Tour' });
    expect(person.name).toBe('Abby Harris');
    expect(person.contact.message).toContain('Icypeas read this LinkedIn: Abby Harris at Astor Row Tour, no email on it.');
  });

  it('Icypeas: an email on the LinkedIn itself ends the search', async () => {
    await giveKey(user.id, 'icypeas');
    const linkedin = 'https://www.linkedin.com/in/darnellcameron';
    const id = await addJob({ description: 'Fix my app.', clientName: 'Cameron' });
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ linkedin }).expect(200);
    answers['app.icypeas.com/api/scrape/profile'] = {
      body: { success: true, status: 'FOUND', result: { firstname: 'Darnell', lastname: 'Cameron', linkedinEmail: 'Darnell@IcyPace.com', ContactInfo: { phoneNumber: '+1 410 555 0134' }, worksFor: [] } },
    };
    const contact = await find(id, { service: 'icypeas' });
    expect(asked).toEqual(['app.icypeas.com/api/scrape/profile']);
    expect(contact.info).toMatchObject({ name: 'Darnell Cameron', email: 'darnell@icypace.com', phone: '+1 410 555 0134', linkedin });

    // Not known to Icypeas, and nothing else to look with: said.
    asked = [];
    const other = await addJob({ description: 'Fix my web app.', clientName: 'Cameron' });
    await user.agent.put(`/api/upwork/jobs/${other}/contact`).send({ linkedin: 'https://www.linkedin.com/in/nobody-here' }).expect(200);
    answers['app.icypeas.com/api/scrape/profile'] = { body: { success: true, status: 'NOT_FOUND', result: null } };
    const none = await find(other, { service: 'icypeas' });
    expect(asked).toEqual(['app.icypeas.com/api/scrape/profile']);
    expect(none.message).toContain('Icypeas does not know this LinkedIn.');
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
    // Their own LinkedIn's record spells out the short name, as Icypeas' does (2026-12-16).
    expect(found).toMatchObject({ status: 'found', info: { name: 'Matt Schmitt', email: 'matt@schmittco.com', sources: ['Prospeo'] } });
    expect((await view(id)).people[0].name).toBe('Matt Schmitt');

    // No match: it says so, and what was asked.
    answers['api.prospeo.io/enrich-person'] = { status: 400, body: { error: true, error_code: 'NO_MATCH' } };
    const none = await findMatt();
    // Now asked by the full name too ("Matt Schmitt", from the first search).
    expect(none.message).toContain('Prospeo has no match for this LinkedIn, nor for Matt Schmitt');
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

    // Found by the LinkedIn, working somewhere else: still them (Prospeo's company may be an old one, user 2026-12-09).
    // Taken and shown, with the card's warning saying so; not asked again.
    const atOther = {
      error: false,
      person: {
        full_name: 'Keith Bailey',
        email: { revealed: true, email: 'keith@keithbaileycommunications.com' },
        job_history: [{ company_name: 'Keith Bailey Communications', current: true }, { company_name: 'Decker Communications', current: false }],
      },
      company: { name: 'Keith Bailey Communications', domain: 'keithbaileycommunications.com' },
    };
    prospeo(atOther, null);
    const other = await findKeith();
    expect(bodies).toHaveLength(1);
    expect(other).toMatchObject({
      status: 'found',
      info: {
        email: 'keith@keithbaileycommunications.com',
        warning:
          'Prospeo’s record of this LinkedIn has Keith Bailey at Keith Bailey Communications, not Sterling Consulting Group: Prospeo’s company may be an old one. The email is at keithbaileycommunications.com.',
      },
    });
    expect((await view(id)).people[0].weak).toBe(other.info.warning);

    // That record without an email (real card, 2026-12-09: Andre Alexopoulos, SMSGlobal / BIQc): the LinkedIn's full
    // name at the job's company, and its email taken from there.
    prospeo(
      { ...atOther, person: { ...atOther.person, email: { status: 'UNAVAILABLE', revealed: false }, mobile: { revealed: true, mobile_international: '+1 404 555 0101' } } },
      {
        error: false,
        person: { full_name: 'Keith Bailey', linkedin_url: 'https://www.linkedin.com/in/keithfbailey', email: { revealed: true, email: 'keith@sterlingcg.com' } },
        company: { name: 'Sterling Consulting Group', domain: 'sterlingcg.com' },
      },
    );
    const there = await findKeith();
    // The website from the email found at the company (sterlingcg.com), never from the one at his other company (2026-12-16).
    expect(bodies[0]).toMatchObject({ company_website: 'sterlingcg.com' });
    expect(bodies[1]).toEqual({ full_name: 'Keith Bailey', company_website: 'sterlingcg.com' });
    expect(there).toMatchObject({ status: 'found', info: { email: 'keith@sterlingcg.com', phone: '+1 404 555 0101' } });
    expect(there.info.warning).toBe(
      'Prospeo’s record of this LinkedIn has Keith Bailey at Keith Bailey Communications, not Sterling Consulting Group: Prospeo’s company may be an old one.',
    );
    expect(there.message).toContain('By the name, Prospeo found Keith Bailey at Sterling Consulting Group: the email is from there.');

    // The same company: no warning (the old one goes).
    prospeo(
      { error: false, person: { full_name: 'Keith Bailey', email: { revealed: true, email: 'kb@sterlingcg.com' } }, company: { name: 'Sterling Consulting', domain: 'sterlingcg.com' } },
      null,
    );
    expect((await findKeith()).info.warning).toBeNull();
    // No doubt any more: no longer a weak match.
    expect((await view(id)).people[0].weak).toBeNull();
  });

  /** A card on a job (`people` JSON), its contact not searched yet unless `info` is given. */
  const personRow = (id: string, name: string, more: Record<string, unknown> = {}, info: unknown = null) =>
    ({
      id, name, title: null, company: null, location: null, linkedin: null, match: 'strong', reason: 'x', source: null, foundBy: 'ChatGPT', right: true,
      addedAt: new Date().toISOString(), contact: { status: info ? 'found' : 'none', message: null, at: null, by: null, info }, ...more,
    }) as never;

  it('a card at another company than the job’s: asked at its own first, then the job’s; the AI’s website is asked and kept (2026-12-16)', async () => {
    await giveKey(user.id, 'prospeo');
    const id = await addJob({ description: 'Need a CRM.', clientName: 'John', clientCompany: 'Grace Auto Sales' });
    const jobId = await jobOf(id);
    await prisma.upworkJob.update({
      where: { id: jobId },
      data: {
        // Find people's website for the client's company (not typed in), and a card at another company.
        contact: { ...EMPTY_CONTACT, website: 'https://graceautorva.com', sources: ['ChatGPT (not checked)'] },
        people: [personRow('jf', 'John Foley', { title: 'Co-Founder & CEO', company: 'Recharged', website: 'https://recharged.com', right: false })],
      },
    });
    answers['api.prospeo.io/enrich-person'] = { status: 400, body: { error: true, error_code: 'NO_MATCH' } };
    answers['api.prospeo.io/search-person'] = { status: 400, body: { error: true, error_code: 'NO_RESULTS' } };
    const bodies: Array<{ path: string; body: Record<string, unknown> }> = [];
    const fetchBefore = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (typeof init?.body === 'string') bodies.push({ path: new URL(input).pathname, body: JSON.parse(init.body) as Record<string, unknown> });
      return fetchBefore(input, init);
    });
    await (await startContact(user.id, jobId, { service: 'prospeo', personId: 'jf' })).done;
    expect(bodies.filter((b) => b.path === '/enrich-person').slice(0, 2).map((b) => b.body['data'])).toEqual([
      { full_name: 'John Foley', company_website: 'recharged.com' },
      { full_name: 'John Foley', company_website: 'graceautorva.com' },
    ]);
    // The job's own contact: asked at the AI's website, which stays on it.
    bodies.length = 0;
    await (await startContact(user.id, jobId, { service: 'prospeo', personId: null })).done;
    expect(bodies.find((b) => b.path === '/search-person')?.body).toMatchObject({ filters: { company: { websites: { include: ['graceautorva.com'] } } } });
    expect((await view(id)).contact.info.website).toBe('https://graceautorva.com');
  });

  it('Icypeas with a first name only: the full name from its people search at the company first; an AI’s email does not stop it (2026-12-16)', async () => {
    await giveKey(user.id, 'icypeas');
    const id = await addJob({ description: 'Grow my agency.', clientName: 'Markos', clientCompany: 'Xprez Marketing' });
    const jobId = await jobOf(id);
    const ai = { ...EMPTY_CONTACT, name: 'Markos', email: 'markos@oldjob.com', emails: ['markos@oldjob.com'], sources: ['ChatGPT (not checked)'], emailBy: 'ChatGPT (not checked)' };
    await prisma.upworkJob.update({ where: { id: jobId }, data: { people: [personRow('mk', 'Markos', { title: 'Job poster', foundBy: 'Job page' }, ai)] } });
    answers['app.icypeas.com/api/find-people'] = { body: { success: true, leads: [{ firstname: 'Markos', lastname: 'Pappas', lastJobTitle: 'Founder' }] } };
    answers['app.icypeas.com/api/email-search'] = { body: { success: true, item: { _id: 'abc', status: 'NONE' } } };
    answers['app.icypeas.com/api/bulk-single-searchs/read'] = {
      body: { success: true, items: [{ status: 'FOUND', results: { emails: [{ email: 'markos@xprezmarketing.com', certainty: 'ultra_sure' }] } }] },
    };
    await (await startContact(user.id, jobId, { service: 'icypeas', personId: 'mk' })).done;
    expect(sent['app.icypeas.com/api/find-people']).toMatchObject({ query: { firstname: { include: ['Markos'] } } });
    expect(sent['app.icypeas.com/api/email-search']).toEqual({ firstname: 'Markos', lastname: 'Pappas', domainOrCompany: 'Xprez Marketing' });
    const info = (await view(id)).people[0].contact.info;
    expect(info).toMatchObject({ name: 'Markos Pappas', email: 'markos@xprezmarketing.com' });
    expect(info.emails).toContain('markos@oldjob.com');
  });

  it('the next service for the email: Prospeo knows them but has no email, Icypeas finds it at the website Prospeo told (2026-12-16)', async () => {
    await giveKey(user.id, 'prospeo');
    await giveKey(user.id, 'icypeas');
    const id = await addJob({ description: 'Fix my repair shop site.', clientName: 'Jason', clientCompany: 'NWA Cell Phone Repair' });
    const jobId = await jobOf(id);
    const linkedin = 'https://www.linkedin.com/in/jason-coleman-11943597';
    await prisma.upworkJob.update({ where: { id: jobId }, data: { people: [personRow('jc', 'Jason Coleman', { title: 'Founder', company: 'NWA Cell Phone Repair', linkedin })] } });
    answers['api.prospeo.io/enrich-person'] = {
      body: { error: false, person: { full_name: 'Jason Coleman', linkedin_url: linkedin, email: { status: 'UNAVAILABLE', revealed: false } }, company: { name: 'NWA Cell Phone Repair', domain: 'nwacpr.com' } },
    };
    answers['api.prospeo.io/search-person'] = { status: 400, body: { error: true, error_code: 'NO_RESULTS' } };
    answers['app.icypeas.com/api/scrape/profile'] = { body: { success: true, status: 'NOT_FOUND', result: null } };
    answers['app.icypeas.com/api/email-search'] = { body: { success: true, item: { _id: 'abc', status: 'NONE' } } };
    answers['app.icypeas.com/api/bulk-single-searchs/read'] = {
      body: { success: true, items: [{ status: 'FOUND', results: { emails: [{ email: 'jason@nwacpr.com', certainty: 'ultra_sure' }] } }] },
    };
    await (await startContact(user.id, jobId, { service: 'prospeo', personId: 'jc' })).done;
    const contact = (await view(id)).people[0].contact;
    expect(sent['app.icypeas.com/api/email-search']).toEqual({ firstname: 'Jason', lastname: 'Coleman', domainOrCompany: 'nwacpr.com' });
    expect(contact.info).toMatchObject({ email: 'jason@nwacpr.com', sources: ['Prospeo', 'Icypeas'] });
    expect(contact.message).toContain('Then Icypeas: Icypeas');
  });

  it('Icypeas out of credits (a 200 with success: false) goes on with the next key too (2026-12-23)', async () => {
    const a = await giveKey(user.id, 'icypeas', 'icypeas-key-AAAA');
    const b = await prisma.userServiceKey.create({ data: { userId: user.id, service: 'icypeas', keyEncrypted: encryptSecret('icypeas-key-BBBB'), last4: 'BBBB', position: 1 } });
    const id = await addJob();
    await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Jane Doe' }).expect(200);
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const path = new URL(input).pathname;
      if (path === '/api/email-search') {
        const empty = (init.headers as Record<string, string>)['authorization']!.endsWith('AAAA');
        return new Response(JSON.stringify(empty ? { success: false, error: 'insufficient_credits' } : { success: true, item: { _id: 'x1' } }));
      }
      if (path === '/api/bulk-single-searchs/read') return new Response(JSON.stringify({ items: [{ status: 'DEBITED', results: { emails: [{ email: 'jane@appsbuiltwithai.com', certainty: 'ultra_sure' }] } }] }));
      return new Response('{}', { status: 404 });
    });
    const contact = await find(id, { service: 'icypeas' });
    expect(contact).toMatchObject({ status: 'found', info: { email: 'jane@appsbuiltwithai.com' } });
    expect(contact.message).toContain('Icypeas key ····AAAA failed, so key ····BBBB was used.');
    const keys = await prisma.userServiceKey.findMany({ where: { userId: user.id, service: 'icypeas' }, orderBy: { position: 'asc' } });
    expect(keys.map((k) => k.id)).toEqual([b.id, a.id]);
  });

  describe('ContactOut (2026-12-23)', () => {
    const CO = 'api.contactout.com/v1/people';
    const LI = 'https://www.linkedin.com/in/robin-neuss';

    it('by the LinkedIn: the checked work email first, every one kept; no credits goes on with the next key', async () => {
      await giveKey(user.id, 'contactout', 'contactout-key-AAAA');
      await prisma.userServiceKey.create({ data: { userId: user.id, service: 'contactout', keyEncrypted: encryptSecret('contactout-key-BBBB'), last4: 'BBBB', position: 1 } });
      const id = await addJob({ clientCompany: 'Wow House Studio', description: 'Fix the site.' });
      await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Robin Neuss', linkedin: LI }).expect(200);
      const asked: string[] = [];
      vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
        const url = new URL(input);
        if (url.pathname !== '/v1/people/linkedin') return new Response('{}', { status: 404 });
        const key = (init.headers as Record<string, string>)['token']!.slice(-4);
        asked.push(`${key} ${url.searchParams.get('include_phone')}`);
        if (key === 'AAAA') return new Response(JSON.stringify({ status_code: 403, message: "You're out of credits, please email your sales manager" }), { status: 403 });
        return new Response(JSON.stringify({ status_code: 200, profile: {
          url: LI, email: ['robin@gmail.com', 'info@wowhouse.studio', 'robin@wowhouse.studio'], work_email: ['info@wowhouse.studio', 'robin@wowhouse.studio'],
          work_email_status: { 'info@wowhouse.studio': 'Unverified', 'robin@wowhouse.studio': 'Verified' }, personal_email: ['robin@gmail.com'], phone: ['+15125550199'],
        } }));
      });
      const contact = await find(id, { service: 'contactout', again: true });
      // Out of credits: asked again without the phone (its own credits), then the next key.
      expect(asked).toEqual(['AAAA true', 'AAAA false', 'BBBB true']);
      expect(contact).toMatchObject({ status: 'found', info: { name: 'Robin Neuss', email: 'robin@wowhouse.studio', sources: expect.arrayContaining(['ContactOut']) } });
      expect(contact.info.phone).toContain('512');
      expect(contact.info.emails).toEqual(expect.arrayContaining(['robin@wowhouse.studio', 'robin@gmail.com']));
      expect(contact.message).toContain('ContactOut key ····AAAA failed, so key ····BBBB was used.');
    });

    it('no LinkedIn: the full name at the company; no name: its people search, then the one picked', async () => {
      await giveKey(user.id, 'contactout');
      answers[`${CO}/enrich`] = { body: { status_code: 200, profile: { url: LI, full_name: 'Robin Neuss', work_email: ['robin@wowhouse.studio'], phone: [], company: { name: 'Wow House Studio' } } } };
      const byName = await find(await addJob({ clientCompany: 'Wow House Studio', clientName: 'Robin Neuss', description: 'x' }), { service: 'contactout', again: true });
      expect(sent[`${CO}/enrich`]).toEqual({ full_name: 'Robin Neuss', company: ['Wow House Studio'], include: ['work_email', 'personal_email', 'phone'] });
      expect(byName.info).toMatchObject({ name: 'Robin Neuss', email: 'robin@wowhouse.studio', linkedin: LI });

      answers[`${CO}/search`] = { body: { status_code: 200, profiles: { 'https://linkedin.com/in/ben-d': { full_name: 'Benjamin Desmarez', title: 'Co-Founder & CEO', company: { name: 'Kohabit' } } } } };
      answers[`${CO}/linkedin`] = { body: { status_code: 200, profile: { email: ['ben@kohabit.ca'], work_email: ['ben@kohabit.ca'] } } };
      const top = await find(await addJob({ clientCompany: 'Kohabit', description: 'y' }), { service: 'contactout', again: true });
      expect(top.info).toMatchObject({ name: 'Benjamin Desmarez', email: 'ben@kohabit.ca', linkedin: 'https://www.linkedin.com/in/ben-d', sure: false });

      // Not known: said, nothing found.
      answers[`${CO}/enrich`] = { status: 404, body: { status_code: 404, message: 'Not Found' } };
      const none = await find(await addJob({ clientCompany: 'Oakline Studio', clientName: 'Marc Roy', description: 'z' }), { service: 'contactout', again: true });
      expect(none).toMatchObject({ status: 'not_found', message: 'ContactOut has no match for Marc Roy at Oakline Studio.' });
    });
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
      // Everyone there first (a small company: one page holds them all), the name among them, whatever their role.
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/enrich-person']);
      expect(calls[1]!.body).toEqual({ page: 1, filters: { company: { names: { include: ['Kohabit'] } } } });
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
      // Not among everyone there (all of them on one page): no search there by the name, the name alone near the client.
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/search-person']);
      expect(calls[1]!.body).toEqual({ page: 1, filters: { company: { names: { include: ['Kohabit'] } } } });
      expect(calls[2]!.body).toEqual({ page: 1, filters: { person_name: { include: ['Benjamin Desmarez', 'Ben Desmarez'] } } });
      expect(none.message).toContain('Prospeo’s people search at Kohabit (Founder) found 1, none named Benjamin. Prospeo has no other record of Benjamin Desmarez.');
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
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/enrich-person', '/search-person', '/enrich-person']);
      expect(calls[3]!.body).toEqual({ data: { person_id: 'p-r' } });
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
      // The search says UNAVAILABLE: no lookup by its id (nothing to get); her other records by the name alone.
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
      // A big company: its people take many pages, so the name first.
      const { id, jobId } = await setUp([mike], { clientCompany: 'Zyntra', clientName: 'Mike', clientCompanySize: 'Large company (1,000+ people)' });
      prospeo(null, { error: false, results: [lead('p-m', 'Michael Lancia', 'Founder', 'Zyntra')] }, { 'p-m': 'michael@zyntra.ca' });
      const found = await findFor(id, jobId, 'mike');
      expect(calls[1]!.body).toEqual({ page: 1, filters: { company: { names: { include: ['Zyntra'] } }, person_name: { include: ['Mike Lancia', 'Michael Lancia'] } } });
      expect(found.info).toMatchObject({ email: 'michael@zyntra.ca', warning: null });

      // A small one: everyone there, "Michael Lancia" among them is "Mike Lancia" (one search).
      const small = await setUp([mike], { clientCompany: 'Zyntra', clientName: 'Mike' });
      prospeo(null, { error: false, results: [lead('p-m', 'Michael Lancia', 'Founder', 'Zyntra')] }, { 'p-m': 'michael@zyntra.ca' });
      const same = await findFor(small.id, small.jobId, 'mike');
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/enrich-person']);
      expect(same.info).toMatchObject({ email: 'michael@zyntra.ca', warning: null });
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
      // The poster by name first (one request: the website), then everyone at the website (nobody), then everyone by the company's name.
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/search-person', '/enrich-person']);
      expect(calls[0]!.body).toEqual({ data: { full_name: 'Nick Bawadi', company_website: 'mvphomeinspections.com' } });
      expect(calls[1]!.body).toEqual({ page: 1, filters: { company: { websites: { include: ['mvphomeinspections.com'] } } } });
      expect(calls[2]!.body).toEqual({ page: 1, filters: { company: { names: { include: ['MVP Home Inspections'] } } } });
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
      // Its founders and chiefs, then everyone there: both found nobody, so both cost nothing.
      expect(calls.map((c) => c.path)).toEqual(['/search-person', '/search-person']);
      expect(none).toMatchObject({ status: 'not_found' });
      expect(none.message).toContain('Prospeo’s people search at Kohabit found nobody.');
    });

    /** One of Prospeo's people (its real answers' shapes, 2026-12-08). */
    interface Row {
      id: string;
      name: string;
      title?: string | null;
      company: string;
      site?: string | null;
      city?: string | null;
      state?: string | null;
      country?: string;
      companyCity?: string | null;
      email?: string;
      linkedin?: string | null;
      /** false: no seniority tag (Prospeo's small companies), not found by its founders-and-chiefs filter. */
      tagged?: boolean;
    }
    const shape = (r: Row) => ({
      person: {
        person_id: r.id, full_name: r.name, current_job_title: r.title ?? null, linkedin_url: r.linkedin ?? null,
        email: { status: r.email ?? 'VERIFIED', revealed: false }, mobile: { status: 'UNAVAILABLE' },
        location: { city: r.city ?? null, state: r.state ?? null, country: r.country ?? 'United States' },
      },
      company: {
        name: r.company, website: r.site ? `https://${r.site}` : null, domain: r.site ?? null,
        location: { city: r.companyCity ?? r.city ?? null, state: r.state ?? null, country: r.country ?? 'United States' },
      },
    });
    /**
     * Prospeo with these people: its search honors the company (website or name), the names (as the real one: a
     * name that starts like it comes too, "Jerome Licata-Caruso"), the founders-and-chiefs filter and the place
     * filter; `total` many of a name anywhere. The email by the id: `emails`.
     */
    /** A company in Prospeo's company search. */
    interface Company {
      name: string;
      site?: string | null;
      city: string;
      state: string;
      country?: string;
    }
    const people = (
      rows: Row[],
      emails: Record<string, string>,
      opts: { total?: number; places?: Array<{ name: string; type: string }>; companies?: Company[] } = {},
    ) =>
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const path = new URL(input).pathname;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const body = JSON.parse(String(init?.body ?? '{}')) as any;
        if (path === '/account-information') return new Response('{}', { status: 200 });
        calls.push({ path, body });
        const no = (code: string) => new Response(JSON.stringify({ error: true, error_code: code }), { status: 400 });
        if (path === '/search-suggestions') return new Response(JSON.stringify({ error: false, location_suggestions: opts.places ?? [] }), { status: 200 });
        if (path === '/search-company') {
          const f = body.filters?.company ?? {};
          const found = (opts.companies ?? []).filter(
            (co) =>
              (!f.websites || f.websites.include.includes(co.site)) && (!f.names || f.names.include.some((n: string) => co.name.toLowerCase().includes(n.toLowerCase()))),
          );
          if (!found.length) return no('NO_RESULTS');
          const results = found.map((co) => ({
            company: { name: co.name, website: co.site ? `https://${co.site}` : null, domain: null, location: { city: co.city, state: co.state, country: co.country ?? 'United States' } },
          }));
          return new Response(JSON.stringify({ error: false, results, pagination: { total_count: found.length } }), { status: 200 });
        }
        if (path === '/search-person') {
          const f = body.filters ?? {};
          const found = rows.filter(
            (r) =>
              (!f.company?.websites || f.company.websites.include.includes(r.site)) &&
              (!f.company?.names || f.company.names.include.some((n: string) => r.company.toLowerCase().includes(n.toLowerCase()))) &&
              (!f.person_name || f.person_name.include.some((n: string) => r.name.startsWith(n))) &&
              (!f.person_seniority || r.tagged !== false) &&
              (!f.person_location_search || f.person_location_search.include.some((p: string) => Boolean(r.city && p.startsWith(r.city)))),
          );
          if (!found.length) return no('NO_RESULTS');
          const total = !f.company && !f.person_location_search && opts.total ? opts.total : found.length;
          return new Response(JSON.stringify({ error: false, results: found.slice(0, 25).map(shape), pagination: { total_count: total } }), { status: 200 });
        }
        const data = body.data ?? {};
        const byId = rows.find((r) => r.id === data.person_id);
        if (byId && emails[byId.id]) {
          const s = shape(byId);
          return new Response(JSON.stringify({ error: false, person: { ...s.person, email: { status: 'VERIFIED', revealed: true, email: emails[byId.id] } }, company: s.company }), { status: 200 });
        }
        const own = data.linkedin_url ? rows.find((r) => r.linkedin === data.linkedin_url) : null;
        if (own) return new Response(JSON.stringify({ error: false, ...shape(own) }), { status: 200 });
        return no('NO_MATCH');
      });
    // No place of their own: the card's location is looked near too (2026-12-16), and Benjamin's Montreal is not theirs.
    const card = (id: string, name: string, company: string | null, linkedin: string | null = null) => ({ ...benjamin, id, name, title: null, company, linkedin, location: null, match: 'strong' });

    it('nobody of the full name at the company: the same name near it with a verified email, taken as a possible match (Nash Ogden, 2026-12-08)', async () => {
      const { id, jobId } = await setUp([card('nash', 'Nash Ogden', 'Factual Minds')], { clientName: 'Nash', clientCompany: 'Factual Minds', clientCity: null, clientCountry: 'United States' });
      people(
        [
          { id: 'fm', name: 'Dana Wells', title: 'Designer', company: 'Factual Minds', city: 'Sandy Springs', state: 'Georgia' },
          { id: 'tb', name: 'Nash Ogden', title: 'Co-founder', company: 'TargetBay', site: 'targetbay.com', city: 'Atlanta', companyCity: 'Sandy Springs', state: 'Georgia', linkedin: 'https://www.linkedin.com/in/nashogden' },
          { id: 'tv', name: 'Nash Ogden', title: 'Photojournalist', company: 'WTKR News 3', city: 'Virginia Beach', state: 'Virginia', email: 'UNAVAILABLE' },
        ],
        { tb: 'nash@targetbay.com' },
      );
      const found = await findFor(id, jobId, 'nash');
      // Everyone there (Factual Minds is small: one page, Nash not among them), then the name alone, anywhere.
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/search-person', '/enrich-person']);
      expect(calls[1]!.body).toEqual({ page: 1, filters: { company: { names: { include: ['Factual Minds'] } } } });
      expect(calls[2]!.body).toEqual({ page: 1, filters: { person_name: { include: ['Nash Ogden'] } } });
      expect(calls[3]!.body).toEqual({ data: { person_id: 'tb' } });
      expect(found).toMatchObject({ status: 'found', info: { email: 'nash@targetbay.com', linkedin: 'https://www.linkedin.com/in/nashogden', sure: false } });
      expect(found.info.warning).toBe(
        'Possible match: Prospeo has nobody named Nash Ogden at Factual Minds. Prospeo has Nash Ogden (Co-founder, TargetBay) with an email: the same name, and TargetBay is in Sandy Springs, like Factual Minds. It may be another person.',
      );
      expect(found.message).toContain('By the name alone, Prospeo found Nash Ogden (Co-founder, TargetBay) in Sandy Springs, Georgia, United States.');
      expect((await view(id)).people[0].weak).toBe(found.info.warning);

      // The real case: Prospeo lists none of Factual Minds' people, and Upwork gives no city. Its company search says
      // where the company is (one of that name abroad is not it).
      const bare = await setUp([card('nash', 'Nash Ogden', 'Factual Minds')], { clientName: 'Nash', clientCompany: 'Factual Minds', clientCity: null, clientCountry: 'United States' });
      people(
        [
          { id: 'tb', name: 'Nash Ogden', title: 'Co-founder', company: 'TargetBay', site: 'targetbay.com', city: 'Atlanta', companyCity: 'Sandy Springs', state: 'Georgia' },
          { id: 'tv', name: 'Nash Ogden', title: 'Photojournalist', company: 'WTKR News 3', city: 'Virginia Beach', state: 'Virginia', email: 'UNAVAILABLE' },
        ],
        { tb: 'nash@targetbay.com' },
        {
          companies: [
            { name: 'Factual Minds', site: 'factualminds.com', city: 'Sandy Springs', state: 'Georgia' },
            { name: 'Factual Minds Ltd', site: 'factualminds.co.uk', city: 'Leeds', state: 'England', country: 'United Kingdom' },
          ],
        },
      );
      const viaCompany = await findFor(bare.id, bare.jobId, 'nash');
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/search-company', '/search-person', '/enrich-person']);
      expect(calls[2]!.body).toEqual({ page: 1, filters: { company: { names: { include: ['Factual Minds'] } } } });
      expect(viaCompany.info).toMatchObject({ email: 'nash@targetbay.com', sure: false });
      expect(viaCompany.info.warning).toContain('the same name, and TargetBay is in Sandy Springs, like Factual Minds.');
    });

    it('their record has no email: their second record near it, never a stranger of the same name elsewhere (Jerome Licata, 2026-12-08)', async () => {
      const li = 'https://www.linkedin.com/in/jerome-licata-9b1a2a101';
      const manzarena: Row = { id: 'mz', name: 'Jerome Licata', title: 'Partner', company: 'Manzarena', site: 'manzarena.com', city: 'Sykesville', state: 'Maryland', email: 'UNAVAILABLE', linkedin: li };
      const gomarsall: Row = { id: 'gm', name: 'Jerome Licata', title: 'Acting Chief Executive Officer', company: 'GOMARSALL, France', site: 'gomarsall.com', city: 'Sykesville', state: 'Maryland', linkedin: 'https://www.linkedin.com/in/jerome-licata-298710284' };
      const caruso: Row = { id: 'fr', name: 'Jerome Licata-Caruso', title: 'Inspecteur', company: 'Airbus Helicopters', city: 'Marignane', country: 'France' };
      const { id, jobId } = await setUp([card('jerome', 'Jerome Licata', null, li)], { clientName: 'Jerome Licata', clientCity: null, clientCountry: 'United States' });
      people([manzarena, gomarsall, caruso], { gm: 'jerome@gomarsall.com' });
      const found = await findFor(id, jobId, 'jerome');
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/enrich-person']);
      expect(calls[0]!.body).toEqual({ data: { linkedin_url: li } });
      expect(calls[1]!.body).toEqual({ page: 1, filters: { person_name: { include: ['Jerome Licata'] } } });
      expect(calls[2]!.body).toEqual({ data: { person_id: 'gm' } });
      // The email of the second record; the card's own LinkedIn stays.
      expect(found).toMatchObject({ status: 'found', info: { email: 'jerome@gomarsall.com', linkedin: li, sure: false } });
      expect(found.info.warning).toBe(
        'Possible match: Prospeo has no email for Jerome Licata at Manzarena. Prospeo has Jerome Licata (Acting Chief Executive Officer, GOMARSALL, France) with an email: the same name, and they are in Sykesville, like Prospeo’s record of them at Manzarena. It may be another person.',
      );

      // Two of that name there, both with an email: it cannot tell, nothing taken.
      const two = await setUp([card('jerome', 'Jerome Licata', null, li)], { clientName: 'Jerome Licata', clientCity: null, clientCountry: 'United States' });
      people([manzarena, gomarsall, { ...gomarsall, id: 'g2', company: 'Licata Homes', site: 'licatahomes.com', linkedin: null }], { gm: 'jerome@gomarsall.com', g2: 'j@licatahomes.com' });
      const unsure = await findFor(two.id, two.jobId, 'jerome');
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person']);
      expect(unsure.info.email).toBeNull();
      expect(unsure.message).toContain('Prospeo has 2 people named Jerome Licata in Sykesville: it cannot tell which one is them.');

      // Only one in another state: the same name is not enough.
      const far = await setUp([card('jerome', 'Jerome Licata', null, li)], { clientName: 'Jerome Licata', clientCity: null, clientCountry: 'United States' });
      people([manzarena, { ...gomarsall, city: 'Austin', state: 'Texas' }], { gm: 'jerome@gomarsall.com' });
      const none = await findFor(far.id, far.jobId, 'jerome');
      expect(none.info.email).toBeNull();
      expect(none.message).toContain('Prospeo has one other Jerome Licata, none in Sykesville with an email.');
    });

    it('many of that name: only those in the client’s city, by Prospeo’s own place names; a company of the name abroad is another one', async () => {
      const { id, jobId } = await setUp([card('ml', 'Michael Lancia', 'Zyntra')], { clientName: 'Michael', clientCompany: 'Zyntra', clientCity: 'Providence', clientCountry: 'United States' });
      people(
        [
          { id: 'zy', name: 'Fernando Cartier', title: 'CEO', company: 'ZYNTRA', site: 'zyntra.tec.br', city: 'São Paulo', country: 'Brazil' },
          { id: 'ny', name: 'Michael Lancia', title: 'Graphic Designer', company: 'FreshDirect', city: 'New York', state: 'New York' },
          { id: 'br', name: 'Michael Lancia', title: 'Consultant', company: 'Independent', city: 'Bradenton', state: 'Florida' },
          { id: 'pv', name: 'Michael Lancia', title: 'President', company: 'Ocean State Hearing', site: 'oceanstatehearing.com', city: 'Providence', state: 'Rhode Island' },
        ],
        { pv: 'michael@oceanstatehearing.com' },
        { total: 60, places: [{ name: 'Providence, Rhode Island', type: 'CITY' }, { name: 'Providence, Kentucky', type: 'CITY' }, { name: 'Rhode Island, United States', type: 'STATE' }] },
      );
      const found = await findFor(id, jobId, 'ml');
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/search-person', '/search-suggestions', '/search-person', '/enrich-person']);
      expect(calls[3]!.body).toEqual({ location_search: 'Providence' });
      expect(calls[4]!.body).toEqual({
        page: 1,
        filters: { person_name: { include: ['Michael Lancia', 'Mike Lancia'] }, person_location_search: { include: ['Providence, Rhode Island', 'Providence, Kentucky'] } },
      });
      expect(found.info).toMatchObject({ email: 'michael@oceanstatehearing.com', sure: false });
      expect(found.info.warning).toContain('Prospeo has Michael Lancia (President, Ocean State Hearing) with an email: the same name, and they are in Providence, like the client on Upwork.');
      // Prospeo's ZYNTRA (Brazil) is said to be maybe another company, and its place is not taken for the client's Zyntra.
      expect(found.message).toContain('Prospeo’s ZYNTRA is in Brazil, the client in United States: it may be another company.');
    });

    it('a company Prospeo does not know: one search at its website and one by its name, then the name alone; GBR is the United Kingdom (real jobs, 2026-12-09)', async () => {
      const { id, jobId } = await setUp([card('nasir', 'Nasir Raza', 'ZENTIQ Group Limited')], {
        clientName: 'Nasir Raza', clientCompany: 'ZENTIQ Group Limited', clientCity: 'London', clientCountry: 'GBR', description: 'About us: https://zentiqenergy.com/',
      });
      people(
        [
          { id: 'in', name: 'Nasir Raza', title: 'Technical Lead', company: 'Wipro', site: 'wipro.com', city: 'Dadri', state: 'Uttar Pradesh', country: 'India' },
          { id: 'ldn', name: 'Nasir Raza', title: 'Analyst', company: 'Barclays', site: 'barclays.com', city: 'London', state: 'England', country: 'United Kingdom' },
        ],
        { ldn: 'nasir@barclays.com', in: 'nasir@wipro.com' },
      );
      const found = await findFor(id, jobId, 'nasir');
      // Asked the old way: the name and everyone, at the website and by the name (4 of the 50 searches a day).
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/search-person', '/search-person', '/enrich-person']);
      expect(calls[1]!.body).toEqual({ page: 1, filters: { company: { websites: { include: ['zentiqenergy.com'] } } } });
      // As written, and without its "Limited" (2026-12-16).
      expect(calls[2]!.body).toEqual({ page: 1, filters: { company: { names: { include: ['ZENTIQ Group Limited', 'ZENTIQ Group'] } } } });
      expect(calls[4]!.body).toEqual({ data: { person_id: 'ldn' } });
      // London, United Kingdom is the client's London, GBR: not another country.
      expect(found.info).toMatchObject({ email: 'nasir@barclays.com', sure: false });
      expect(found.info.warning).toContain('the same name, and they are in London, like the client on Upwork.');
    });

    it('another company of that name (another website): one search by the name, nothing more asked about it (Powerhouse, real job, 2026-12-09)', async () => {
      const { id, jobId } = await setUp([card('sj', 'Shayan Nafisi', 'PowerHouse')], {
        clientName: 'Shayan', clientCompany: 'PowerHouse', clientCity: 'San Jose', clientCountry: 'United States', description: 'About us: https://powerhouse.center/',
      });
      const staff = Array.from({ length: 30 }, (_, i): Row => ({
        id: `pw${i}`, name: `Worker Number${i}`, title: i === 0 ? 'Chief Executive Officer' : 'Project Manager', company: 'Powerhouse', site: 'powerhousenow.com', city: 'Crowley', state: 'Texas',
      }));
      people(staff, { pw0: 'ceo@powerhousenow.com' });
      const found = await findFor(id, jobId, 'sj');
      // Everyone at the website (nobody), everyone by the name (all of another website: stop), the name alone (nobody).
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/search-person', '/search-person']);
      expect(found.info.email).toBeNull();
      expect(found.message).toContain('Prospeo’s people search at PowerHouse found nobody.');
    });

    const jennies: Row[] = [
      { id: 'cc', name: 'Jenny Niemela', title: 'Founder', company: 'Creative CareTech', site: 'yescreativechange.com', city: 'St Paul', state: 'Minnesota' },
      { id: 'dc', name: 'Jenny Niemela', title: 'Safety Leader', company: 'Niemela Design & Construction', site: 'niemeladc.com', city: 'Cokato Township', state: 'Minnesota' },
      { id: 'au', name: 'Jenny Niemela', title: 'Registered Nurse', company: 'Health Australia', site: 'svha.org.au', city: 'Sydney', state: 'New South Wales', country: 'Australia' },
    ];

    it('the same name at the client’s website under another ending: theirs, taken before any place, and said where (Jenny Niemela, real job, 2026-12-09)', async () => {
      const { id, jobId } = await setUp([card('jn', 'Jenny Niemela', 'Yes Creative Change')], {
        clientName: 'Jenny', clientCompany: 'Yes Creative Change', clientCity: 'White Bear Lake', clientCountry: 'United States', description: 'About us: https://yescreativechange.org/',
      });
      people(jennies, { cc: 'jenny@yescreativechange.com', dc: 'jenny@niemeladc.com' });
      const found = await findFor(id, jobId, 'jn');
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/search-person', '/search-person', '/enrich-person']);
      expect(calls[4]!.body).toEqual({ data: { person_id: 'cc' } });
      expect(found.info).toMatchObject({ email: 'jenny@yescreativechange.com', sure: true, warning: null });
      expect(found.message).toContain(
        'By the name alone, Prospeo found Jenny Niemela (Founder, Creative CareTech) at yescreativechange.com, the website of Yes Creative Change, in St Paul, Minnesota, United States.',
      );
    });

    it('no website on Upwork: a site that spells the company’s name is the company itself (Jenny Niemela, real answer, 2026-12-09)', async () => {
      const { id, jobId } = await setUp([card('jn', 'Jenny Niemela', 'Yes Creative Change')], {
        clientName: 'Jenny', clientCompany: 'Yes Creative Change', clientCity: 'White Bear Lake', clientCountry: 'United States',
      });
      people(jennies, { cc: 'jenny@yescreativechange.com', dc: 'jenny@niemeladc.com' });
      const found = await findFor(id, jobId, 'jn');
      expect(found.info).toMatchObject({ email: 'jenny@yescreativechange.com', sure: true, warning: null });
      expect(found.message).toContain('at yescreativechange.com, the website of Yes Creative Change');
    });

    it('a site that only shares words with the company’s name is not the company: nothing taken by it', async () => {
      const { id, jobId } = await setUp([card('jn', 'Jenny Niemela', 'Yes Creative Change')], {
        clientName: 'Jenny', clientCompany: 'Yes Creative Change', clientCity: 'White Bear Lake', clientCountry: 'United States',
      });
      people([{ ...jennies[0]!, company: 'Creative Change Group', site: 'creativechangegroup.com' }, jennies[2]!], { cc: 'jenny@creativechangegroup.com' });
      const found = await findFor(id, jobId, 'jn');
      expect(found.info.email).toBeNull();
      expect(found.message).not.toContain('the website of');
    });

    it('a website with a subdomain is asked as the site itself: Prospeo refuses subdomains (Four Cats Lab, real job, 2026-12-09)', async () => {
      const { id, jobId } = await setUp([card('bk', 'Boris Karulin', 'Four Cats Lab Pty Ltd')], {
        clientCompany: 'Four Cats Lab Pty Ltd', clientCity: 'Melbourne', clientCountry: 'Australia', description: 'About us: https://apps.4catslab.com/',
      });
      people([], {});
      await findFor(id, jobId, 'bk');
      expect(calls[0]!.body).toMatchObject({ data: { full_name: 'Boris Karulin', company_website: '4catslab.com' } });
      expect(calls[1]!.body).toEqual({ page: 1, filters: { company: { websites: { include: ['4catslab.com'] } } } });
    });

    it('a second card of the same company does not ask its company again (three cards at Qualitas Software, real job, 2026-12-09)', async () => {
      const { id, jobId } = await setUp([card('a', 'Enmanuel Cruz', 'Qualitas Software'), card('b', 'Carlos Gutierrez', 'Qualitas Software')], {
        clientCompany: 'Qualitas Software', clientCity: 'Santo Domingo', clientCountry: 'Dominican Republic', description: 'About us: https://qualitas.com.do/',
      });
      people([], {});
      await findFor(id, jobId, 'a');
      const first = calls.filter((c) => c.path === '/search-person').map((c) => JSON.stringify(c.body));
      calls.length = 0;
      await findFor(id, jobId, 'b');
      const second = calls.filter((c) => c.path === '/search-person').map((c) => JSON.stringify(c.body));
      // The website and the name were asked once, for the first card; the second asks only its own name.
      expect(first.filter((b) => b.includes('"company"'))).toHaveLength(2);
      expect(second.filter((b) => b.includes('"company"'))).toHaveLength(0);
      expect(second).toHaveLength(1);
    });

    it('many of that name and none in the city: one in the same state on the first page is not taken (David Goldman, real job, 2026-12-09)', async () => {
      const { id, jobId } = await setUp([card('dg', 'David Goldman', 'Maxxed Agents')], {
        clientName: 'David Goldman', clientCompany: 'Maxxed Agents', clientCity: 'Tampa', clientCountry: 'United States', description: 'About us: https://maxxedagents.com/',
      });
      people(
        [
          { id: 'mx', name: 'David Goldman', title: 'Founder', company: 'Maxxed Agents', site: 'maxxedagents.com', city: 'Tampa', state: 'Florida', email: 'UNAVAILABLE' },
          { id: 'lm', name: 'David Goldman', title: 'Chief Medical Officer', company: 'AdventHealth', site: 'adventhealth.com', city: 'Lake Mary', state: 'Florida' },
          { id: 'ny', name: 'David Goldman', title: 'Executive Editor', company: 'CNN', site: 'cnn.com', city: 'Manhattan', state: 'New York' },
        ],
        { lm: 'david.goldman@adventhealth.com' },
        { total: 127, places: [{ name: 'Tampa, Florida', type: 'CITY' }] },
      );
      const found = await findFor(id, jobId, 'dg');
      // His record at Maxxed Agents has no email; 127 of the name; in Tampa only him.
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person', '/search-person', '/search-suggestions', '/search-person']);
      expect(found.info.email).toBeNull();
      expect(found.message).toContain('Prospeo has 2 other people named David Goldman, none in Tampa with an email.');
    });

    it('a LinkedIn that may be someone else’s (another surname, another country): said, its job title not taken, their own name looked for (real job, 2026-12-09)', async () => {
      const li = 'https://www.linkedin.com/in/isabellefps';
      const { id, jobId } = await setUp([{ ...card('isa', 'Isabelle Da Silva', null, li), location: 'Winter Garden, United States' }], {
        clientName: 'Isabelle', clientCompany: null, clientCity: 'Winter Garden', clientCountry: 'United States', description: 'Booking app.',
      });
      people(
        [{ id: 'fps', name: 'Isabelle Fps', title: 'Gerente de operações de TI', company: 'EZOps Cloud', site: 'ezops.cloud', city: 'Rio de Janeiro', state: 'Rio de Janeiro', country: 'Brazil', email: 'UNAVAILABLE', linkedin: li }],
        {},
      );
      const found = await findFor(id, jobId, 'isa');
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person', '/search-person']);
      expect((calls[1]!.body as { filters: { person_name: { include: string[] } } }).filters.person_name.include).toContain('Isabelle Da Silva');
      expect(found.info).toMatchObject({ name: 'Isabelle Da Silva', title: null, email: null });
      expect(found.info.warning).toBe(
        'Prospeo says this LinkedIn is Isabelle Fps, Gerente de operações de TI at EZOps Cloud, in Rio de Janeiro, Brazil: another name than Isabelle Da Silva, and another country than the client (United States). It may be another person.',
      );
    });

    it('them by their LinkedIn, the email at the company Prospeo says they work at now: said on the card (RadBytes, real job, 2026-12-09)', async () => {
      const li = 'https://www.linkedin.com/in/paymonzo';
      const { id, jobId } = await setUp(
        [{ ...card('pz', 'Dr Paymon Ashley Zomorodian', 'RadBytes Ltd', li), title: 'Consultant Radiologist and Co-founder', location: 'Liverpool, England, United Kingdom' }],
        { clientName: null, clientCompany: 'RADBYTES LTD', clientCity: 'London', clientCountry: 'United Kingdom', description: 'About us: https://radbytes.org/' },
      );
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const path = new URL(input).pathname;
        const body = JSON.parse(String(init?.body ?? '{}')) as { data?: Record<string, string> };
        if (path === '/account-information') return new Response('{}', { status: 200 });
        calls.push({ path, body: body as Record<string, unknown> });
        if (path !== '/enrich-person' || body.data?.['linkedin_url'] !== li) return new Response(JSON.stringify({ error: true, error_code: 'NO_MATCH' }), { status: 400 });
        return new Response(
          JSON.stringify({
            error: false,
            person: {
              person_id: 'pz', full_name: 'Paymon Zomorodian', current_job_title: 'Radiologist', linkedin_url: li,
              email: { status: 'VERIFIED', revealed: true, email: 'paymon.zomorodian@merseywestlancs.nhs.uk' },
              job_history: [{ company_name: 'Mersey and West Lancashire Teaching Hospitals NHS Trust', current: true }, { company_name: 'RadBytes', current: true }],
              location: { city: 'Liverpool', state: 'England', country: 'United Kingdom' },
            },
            company: { name: 'Mersey and West Lancashire Teaching Hospitals NHS Trust', domain: 'merseywestlancs.nhs.uk', website: 'https://merseywestlancs.nhs.uk' },
          }),
          { status: 200 },
        );
      });
      const found = await findFor(id, jobId, 'pz');
      expect(calls.map((c) => c.path)).toEqual(['/enrich-person']);
      expect(found.info).toMatchObject({ email: 'paymon.zomorodian@merseywestlancs.nhs.uk', warning: null });
      expect(found.message).toContain(
        'The email Prospeo has for Paymon Zomorodian is at Mersey and West Lancashire Teaching Hospitals NHS Trust (merseywestlancs.nhs.uk), where Prospeo says they work now, not at RADBYTES LTD.',
      );
    });

    it('a small company whose people have no seniority tag: everyone there, the founder by the title (FacilityOps, 2026-12-08)', async () => {
      const { id, jobId } = await setUp([], { clientName: null, description: 'About us: https://facilityops.ai/' });
      people(
        [
          { id: 'eng', name: 'Raj Patel', title: 'Software Engineer', company: 'FacilityOps AI', site: 'facilityops.ai', city: 'Houston', state: 'Texas', tagged: false },
          { id: 'fd', name: 'Lena Ortiz', title: 'Founder', company: 'FacilityOps AI', site: 'facilityops.ai', city: 'Houston', state: 'Texas', tagged: false },
        ],
        { fd: 'lena@facilityops.ai' },
      );
      const found = await findFor(id, jobId, null);
      expect(calls.map((c) => c.path)).toEqual(['/search-person', '/search-person', '/enrich-person']);
      expect(calls[0]!.body).toEqual({ page: 1, filters: { company: { websites: { include: ['facilityops.ai'] } }, person_seniority: { include: ['Founder/Owner', 'C-Suite'] } } });
      expect(calls[1]!.body).toEqual({ page: 1, filters: { company: { websites: { include: ['facilityops.ai'] } } } });
      expect(found.info).toMatchObject({ name: 'Lena Ortiz', title: 'Founder', email: 'lena@facilityops.ai' });
      expect(found.info.warning).toBeNull();

      // Only a head of growth listed (the real FacilityOps answer): the most senior it has, taken and said so.
      const head = await setUp([], { clientName: null, description: 'About us: https://facilityops.ai/ ' });
      people(
        [{ id: 'dt', name: 'Danny Torres', title: 'Head of Growth and Strategy', company: 'FacilityOps AI', site: 'facilityops.ai', city: 'Houston', state: 'Texas', tagged: false }],
        { dt: 'danny@facilityops.ai' },
      );
      const senior = await findFor(head.id, head.jobId, null);
      expect(senior.info).toMatchObject({ name: 'Danny Torres', email: 'danny@facilityops.ai', sure: false });
      expect(senior.info.warning).toContain('Possible contact: Prospeo lists no founder or chief at');
      expect(senior.info.warning).toContain('Danny Torres (Head of Growth and Strategy) is the most senior it has. They may not be the one who posted the job.');

      // Nobody senior (an engineer only): nobody taken.
      const low = await setUp([], { clientName: null, description: 'About us: https://facilityops.ai/  ' });
      people([{ id: 'eng', name: 'Raj Patel', title: 'Software Engineer', company: 'FacilityOps AI', site: 'facilityops.ai', city: 'Houston', state: 'Texas', tagged: false }], { eng: 'raj@facilityops.ai' });
      const none = await findFor(low.id, low.jobId, null);
      expect(none.info?.email ?? null).toBeNull();
      expect(none.message).toContain('found 1, none at the top.');
    });

    it('a company of the name abroad: its chief taken only as a possible match, said on the card', async () => {
      const { id, jobId } = await setUp([], { clientName: null, clientCompany: 'Zyntra', clientCity: 'Austin', clientCountry: 'United States' });
      people([{ id: 'zy', name: 'Fernando Cartier', title: 'CEO', company: 'ZYNTRA', site: 'zyntra.tec.br', city: 'São Paulo', state: 'São Paulo', country: 'Brazil' }], { zy: 'fernando@zyntra.tec.br' });
      const found = await findFor(id, jobId, null);
      expect(found.info).toMatchObject({ name: 'Fernando Cartier', email: 'fernando@zyntra.tec.br', sure: false });
      expect(found.info.warning).toBe('Possible match: Prospeo found Fernando Cartier (CEO) at ZYNTRA in Brazil, the client is in United States. It may be another company.');
    });

    it('no company, no LinkedIn: the full name alone, near the client’s city', async () => {
      const { id, jobId } = await setUp([card('nadia', 'Nadia Yakoob', null)], { clientName: 'Nadia', clientCity: 'Oakland', clientCountry: 'United States' });
      people([{ id: 'ny', name: 'Nadia Yakoob', title: 'Founder', company: 'Nadia Yakoob & Associates', site: 'nadiayakooblaw.com', city: 'Oakland', state: 'California' }], { ny: 'nadia@nadiayakooblaw.com' });
      const found = await findFor(id, jobId, 'nadia');
      expect(calls.map((c) => c.path)).toEqual(['/search-person', '/enrich-person']);
      expect(found.info).toMatchObject({ email: 'nadia@nadiayakooblaw.com', sure: false });
      expect(found.info.warning).toBe(
        'Possible match: No company is known for them. Prospeo has Nadia Yakoob (Founder, Nadia Yakoob & Associates) with an email: the same name, and they are in Oakland, like the client on Upwork. It may be another person.',
      );

      // No city either: nothing to look with, nothing asked.
      const bare = await setUp([card('nadia', 'Nadia Yakoob', null)], { clientName: 'Nadia', clientCity: null, clientCountry: 'United States' });
      const none = await findFor(bare.id, bare.jobId, 'nadia');
      expect(calls).toEqual([]);
      expect(none).toMatchObject({ status: 'need_info', message: 'Prospeo needs the person’s LinkedIn, or the company or its website (or their full name and the client’s city).' });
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
    expect((await user.agent.get('/api/upwork/contact-services').expect(200)).body).toEqual({ website: true, hunter: false, tavily: false, prospeo: false, icypeas: false, signalhire: false, contactout: false });
  });
});
