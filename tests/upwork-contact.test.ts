import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/env.js';
import { BadGatewayError } from '../src/http/errors.js';
import { prisma } from '../src/prisma.js';
import { companyByDomain, goodEmail, goodPhone, linkedinUrl, ownWebsite, readPage } from '../src/upwork/contact-text.js';
import { markdownToHtml, web } from '../src/upwork/contact-sources.js';
import { startFind } from '../src/upwork/contact.service.js';
import { createUser, type TestUser } from './helpers.js';

// No network: the client's website is this map, the services are `answers`.
const pages = new Map<string, string>();

const NOTHING = { name: null, company: null, website: null, city: null, country: null };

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

describe('Find contact', () => {
  let user: TestUser;
  let asked: string[];
  let answers: Record<string, { status?: number; body: unknown }>;
  const keys = { HUNTER_API_KEY: env.HUNTER_API_KEY, TAVILY_API_KEY: env.TAVILY_API_KEY, PROSPEO_API_KEY: env.PROSPEO_API_KEY };
  const setKeys = (value: string | undefined) =>
    Object.assign(env, { HUNTER_API_KEY: value, TAVILY_API_KEY: value, PROSPEO_API_KEY: value });

  beforeEach(async () => {
    pages.clear();
    vi.spyOn(web, 'page').mockImplementation(async (url) => {
      const html = pages.get(url);
      if (!html) throw new BadGatewayError('no page');
      return { finalUrl: url, html };
    });
    vi.spyOn(web, 'rendered').mockResolvedValue(null);
    asked = [];
    answers = {};
    setKeys(undefined);
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      const path = url.hostname + url.pathname;
      // Signing in looks up the address's place: not part of this.
      if (url.hostname !== 'ipwho.is') asked.push(path);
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
    Object.assign(env, keys);
  });

  let n = 0;
  /** A job, and this user's copy of it: the copy's id (the API's). */
  const addJob = async (data: Record<string, unknown> = {}) => {
    n += 1;
    const row = await prisma.upworkJob.create({
      data: { upworkId: `~01${n}`, url: 'https://www.upwork.com/jobs/~01', title: 'Job', description: REAL, clientCountry: 'United States', clientCity: 'Atlanta', ...data },
    });
    const link = await prisma.upworkJobUser.create({ data: { userId: user.id, jobId: row.id } });
    return link.id;
  };
  const jobOf = async (id: string) => (await prisma.upworkJobUser.findUniqueOrThrow({ where: { id } })).jobId;
  const find = async (id: string, input = {}) => {
    await (await startFind(await jobOf(id), { ...NOTHING, ...input })).done;
    return (await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.contact;
  };

  it('reads the client’s website with no keys at all', async () => {
    pages.set('https://appsbuiltwithai.com/', '<a href="mailto:hello@appsbuiltwithai.com">Mail</a><a href="tel:+14045550134">Call</a><p>a@stranger.com</p>');
    const id = await addJob();
    const before = await user.agent.get(`/api/upwork/jobs/${id}`).expect(200);
    expect(before.body.contact).toEqual({ status: 'none', message: null, at: null, info: null });
    const contact = await find(id);
    expect(contact.status).toBe('found');
    expect(contact.info).toMatchObject({
      name: null,
      company: 'Apps Built With AI',
      website: 'https://appsbuiltwithai.com',
      companyEmail: 'hello@appsbuiltwithai.com',
      companyPhone: '+14045550134',
      sources: ['Website'],
      sure: true,
      mode: 'easy',
    });
    expect(asked).toEqual([]);
  });

  it('goes on to web search, Hunter and Prospeo, for the same person', async () => {
    setKeys('test-key');
    pages.set('https://appsbuiltwithai.com/', '<p>Hi</p>');
    answers['api.tavily.com/search'] = {
      body: {
        results: [
          { title: 'Sam Poe - Founder - Other Firm | LinkedIn', url: 'https://www.linkedin.com/in/sampoe', content: 'Other Firm' },
          { title: 'Jane Doe - Founder & CEO - Apps Built With AI | LinkedIn', url: 'https://www.linkedin.com/in/janedoe?x=1', content: '' },
        ],
      },
    };
    answers['api.hunter.io/v2/email-finder'] = { body: { data: { first_name: 'Jane', last_name: 'Doe', email: 'jane@appsbuiltwithai.com', position: 'CEO' } } };
    answers['api.prospeo.io/enrich-person'] = {
      body: { error: false, person: { full_name: 'Jane Doe', mobile: { revealed: true, mobile: '+1 404-555-0199' }, email: { revealed: false, email: 'j***@x.com' } } },
    };
    const contact = await find(await addJob());
    expect(contact.info).toMatchObject({
      name: 'Jane Doe',
      title: 'Founder & CEO - Apps Built With AI',
      linkedin: 'https://www.linkedin.com/in/janedoe',
      email: 'jane@appsbuiltwithai.com',
      phone: '+1 404-555-0199',
      sources: ['Web search', 'Hunter', 'Prospeo'],
      sure: true,
    });

    // Another job of the same client: the same contact, with nothing asked.
    asked = [];
    const again = await find(await addJob());
    expect(again).toMatchObject({ status: 'found', info: { email: 'jane@appsbuiltwithai.com' } });
    expect(asked).toEqual([]);
  });

  it('does not take another person’s number, and says when credits are gone', async () => {
    setKeys('test-key');
    answers['api.hunter.io/v2/email-finder'] = { status: 429, body: {} };
    answers['api.prospeo.io/enrich-person'] = {
      body: { error: false, person: { full_name: 'John Smith', mobile: { revealed: true, mobile: '+1 404-555-0199' } } },
    };
    const contact = await find(await addJob(), { name: 'Jane Doe' });
    expect(contact.info).toMatchObject({ name: 'Jane Doe', phone: null });
    expect(contact.status).toBe('failed');
    expect(contact.message).toContain('Hunter: too many requests, or no credits left.');
    expect(JSON.stringify(contact)).not.toContain('test-key');
  });

  it('never searches a first name and a city alone', async () => {
    setKeys('test-key');
    const contact = await find(await addJob({ description: 'Fix my app.', clientName: 'Allan' }));
    expect(contact.status).toBe('need_info');
    expect(asked).toEqual([]);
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
    const contact = await find(id);
    expect(contact.info).toMatchObject({ name: 'Jane Doe', phone: '+1 (404) 555-0111', companyEmail: 'hello@appsbuiltwithai.com', mode: 'manual' });

    const emptied = await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({}).expect(200);
    expect(emptied.body.contact).toMatchObject({ status: 'none', info: null });
  });

  it('is only for the job’s own user, one search at a time', async () => {
    const id = await addJob();
    const other = await createUser();
    await prisma.user.update({ where: { id: other.id }, data: { upworkRole: 'USER' } });
    await other.agent.post('/api/auth/login').send({ email: other.email, password: other.password }).expect(200);
    await other.agent.post(`/api/upwork/jobs/${id}/contact/find`).send({}).expect(404);
    await other.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'X' }).expect(404);

    const jobId = await jobOf(id);
    await prisma.upworkJob.update({ where: { id: jobId }, data: { contactStatus: 'finding', contactAt: new Date() } });
    await user.agent.post(`/api/upwork/jobs/${id}/contact/find`).send({}).expect(409);
    // Cut off by a restart: shown as failed, and it can be started again.
    await prisma.upworkJob.update({ where: { id: jobId }, data: { contactAt: new Date(Date.now() - 10 * 60_000) } });
    const list = await user.agent.get('/api/upwork/jobs').expect(200);
    expect(list.body.items[0].contact.status).toBe('failed');
    const started = await user.agent.post(`/api/upwork/jobs/${id}/contact/find`).send({}).expect(202);
    expect(started.body.id).toBe(id);
    await vi.waitFor(async () =>
      expect((await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } })).contactStatus).not.toBe('finding'),
    );
    expect((await user.agent.get('/api/upwork/contact-services').expect(200)).body).toEqual({ website: true, hunter: false, tavily: false, prospeo: false });
  });
});
