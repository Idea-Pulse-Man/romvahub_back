import { describe, expect, it } from 'vitest';
import { takeDetails, takePerson } from '../src/upwork/contact.service.js';
import { EMPTY_CONTACT } from '../src/upwork/contact-text.js';
import { contactQuestion, linkedinQuestion, parseContactAnswer, type JobFacts } from '../src/upwork/questions.js';
import type { UpworkPerson } from '../src/upwork/people.js';

/** "Syed in Whitby, Canada": the job shows only a first name and a place (the 2026-12-07 case). */
const job: JobFacts = {
  title: 'AI & Low-Code Developer to Build an All-in-One SME Business Marketplace',
  description: 'A platform connecting SMEs, entrepreneurs, investors… Business Funding: working capital and invoice financing.',
  name: 'Syed',
  city: 'Whitby',
  country: 'Canada',
  company: null,
  website: null,
  industry: null,
  companySize: null,
  memberSince: null,
  reviews: 'Great working with Syed.',
};
const syed = { name: 'Syed', title: null, company: null, linkedin: null };

const card = (over: Partial<UpworkPerson> = {}): UpworkPerson => ({
  id: 'p1',
  weak: null,
  name: 'Syed',
  title: null,
  role: 'poster',
  company: null,
  location: 'Whitby, Canada',
  linkedin: null,
  match: 'strong',
  reason: 'Posted this job (from the job page)',
  source: null,
  foundBy: 'Job page',
  right: false,
  addedAt: new Date(0).toISOString(),
  contact: { status: 'finding', message: null, at: null, by: null, info: null },
  ...over,
});

describe('Find contact info with only a name and a place', () => {
  it('sends the whole job, and asks for the most likely person, marked possible', () => {
    const question = JSON.parse(contactQuestion(job, syed)) as { job: Record<string, string>; rules: string[]; answer_format: Record<string, unknown> };
    expect(question.job.description).toContain('invoice financing');
    expect(question.job.client_reviews).toBe('Great working with Syed.');
    expect(question.rules.join(' ')).toContain('Only a name and a place are known');
    expect(question.answer_format).toMatchObject({ match: 'possible', reason: '' });
  });

  it('asks plainly when a company is known', () => {
    const question = JSON.parse(contactQuestion({ ...job, company: 'Acme Lending' }, syed)) as { rules: string[] };
    expect(question.rules.join(' ')).not.toContain('Only a name and a place are known');
  });

  it('reads how sure the AI is', () => {
    const details = parseContactAnswer(
      JSON.stringify({ name: 'Syed R.', match: 'possible', reason: 'Lending in Whitby, fits the funding part', linkedin: { value: 'https://www.linkedin.com/in/smqr', source: '' } }),
    )!;
    expect(details).toMatchObject({ name: 'Syed R.', match: 'possible', reason: 'Lending in Whitby, fits the funding part', linkedin: 'https://www.linkedin.com/in/smqr' });
    expect(parseContactAnswer(JSON.stringify({ name: 'Syed', email: { value: '', source: '' } }))!.match).toBe('possible');
  });

  it('puts the found profile on the card as possible, with the reason', () => {
    const person = card();
    const details = parseContactAnswer(
      JSON.stringify({ name: 'Syed R.', title: 'Commercial lending', match: 'strong', reason: 'Lending in Whitby', linkedin: { value: 'https://www.linkedin.com/in/smqr', source: '' } }),
    )!;
    takePerson(person, details, true);
    expect(person).toMatchObject({
      name: 'Syed R.',
      title: 'Commercial lending',
      linkedin: 'https://www.linkedin.com/in/smqr',
      match: 'possible',
      role: 'poster',
    });
    expect(person.reason).toContain('the job shows only a name and a place');
  });

  it('keeps a sure card sure when nothing about who it is changed', () => {
    const person = card({ linkedin: 'https://www.linkedin.com/in/smqr' });
    takePerson(person, parseContactAnswer(JSON.stringify({ name: 'Syed', match: 'possible', email: { value: 'syed@example.com', source: 'https://example.com' } }))!, true);
    expect(person.match).toBe('strong');
  });

  it('leaves the card alone for someone else’s name', () => {
    const person = card();
    takePerson(person, parseContactAnswer(JSON.stringify({ name: 'Ahmed Khan', linkedin: { value: 'https://www.linkedin.com/in/ahmed-khan', source: '' } }))!, true);
    expect(person).toMatchObject({ name: 'Syed', linkedin: null, match: 'strong' });
  });
});

describe('a personal account ("Individual client", 2026-12-07)', () => {
  const mike: JobFacts = { ...job, name: 'Mike', city: 'St Petersburg', country: 'United States', companySize: 'Individual client', reviews: 'Thanks Mike L.' };
  it('asks to find the person themself, not stop at "no company"', () => {
    expect(linkedinQuestion(mike)).toContain('a PERSONAL account, not a company account. That is no reason to stop');
    expect(linkedinQuestion(mike)).not.toContain('This is the hard case.');
    const person = { name: 'Mike Lancia', title: 'Founder', company: 'Zyntra', linkedin: null };
    expect(contactQuestion(mike, person)).toContain('PERSONAL account');
    // A company account says nothing of it.
    expect(linkedinQuestion({ ...mike, companySize: 'Small company (2-9 people)' })).not.toContain('PERSONAL account');
  });
});

describe('emails from an AI (real ChatGPT answers on romva jobs, 2026-12-09)', () => {
  it('asks for the person’s own mailbox, written on its page, at their own company', () => {
    for (const question of [contactQuestion({ ...job, company: 'Clicks and Clients' }, syed), linkedinQuestion({ ...job, company: 'Clicks and Clients' })]) {
      expect(question).toContain('is their OWN mailbox');
      expect(question).toContain('A shared inbox');
      expect(question).toContain('An address at another company is left out');
      expect(question).toContain('email-finder sites only predict or hide');
    }
  });

  const answer = (email: string) =>
    parseContactAnswer(JSON.stringify({ name: 'Paul Rakovich', email: { value: email, source: 'https://clicksandclients.com/contact' } }))!;

  it('a shared inbox given as the person’s email is kept, but never as their own email', () => {
    const person = { ...EMPTY_CONTACT, emails: [], phones: [], sources: [] };
    expect(takeDetails(person, answer('clients@clicksandclients.com'), 'chatgpt', true)).toBe(true);
    expect(person.email).toBeNull();
    expect(person.emails).toEqual(['clients@clicksandclients.com']);

    const client = { ...EMPTY_CONTACT, emails: [], phones: [], sources: [] };
    takeDetails(client, answer('clients@clicksandclients.com'), 'chatgpt', false);
    expect(client).toMatchObject({ email: null, companyEmail: 'clients@clicksandclients.com' });
  });

  it('their own address stays their email', () => {
    const person = { ...EMPTY_CONTACT, emails: [], phones: [], sources: [] };
    takeDetails(person, answer('paul@clicksandclients.com'), 'chatgpt', true);
    expect(person.email).toBe('paul@clicksandclients.com');
  });
});
