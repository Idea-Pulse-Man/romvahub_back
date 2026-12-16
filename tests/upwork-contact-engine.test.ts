import { describe, expect, it, vi } from 'vitest';
import { EMPTY_CONTACT, companyForms, namedLike, otherCompanyEmail } from '../src/upwork/contact-text.js';
import { firstLast, fitsName, nameForms, nameFromLinkedin, nameParts, nearFirstName, sameName } from '../src/upwork/person-name.js';
import { placeOfText } from '../src/upwork/countries.js';
import { keptAnswers, prospeoPace, prospeoPerson } from '../src/upwork/contact-sources.js';
import { takeDetails } from '../src/upwork/contact.service.js';
import { peopleOf } from '../src/upwork/people.js';

/** The engine's plain rules (CONTACT-ENGINE-PLAN.md, 2026-12-16), with the real cards that showed each miss. */
describe('the contact engine’s rules', () => {
  it('reads a name: titles, nicknames, middle names and initials apart', () => {
    expect(nameParts('Dr. Leemon Baird')).toMatchObject({ first: 'Leemon', last: 'Baird' });
    expect(nameParts('Xinguo "Mike" Wang')).toMatchObject({ first: 'Xinguo', nick: 'Mike', last: 'Wang' });
    expect(nameParts('E M Moinuddin Hyder')).toMatchObject({ first: 'Moinuddin', last: 'Hyder' });
    expect(nameParts('Kerry Michael St. Martin')).toMatchObject({ first: 'Kerry', middle: ['Michael'], last: 'St. Martin' });
    expect(firstLast('Andrew Houston Moncure')).toBe('Andrew Moncure');
    expect(firstLast('Jorge Conde-Berrocal, MBA, CISSP')).toBe('Jorge Conde-Berrocal');
    expect(sameName('Mike Wang', 'Xinguo "Mike" Wang')).toBe(true);
    expect(sameName('Enmanuel Cruz', 'Enmanuel Cruz De Jesús')).toBe(true);
    expect(sameName('Leemon Baird', 'Dr. Leemon Baird')).toBe(true);
    expect(sameName('Nikita Weiss', 'Nikita Weiß')).toBe(true);
    expect(sameName('Robin Sisk', 'Robin Neuss')).toBe(false);
    expect(fitsName('Robin S.', 'Robin Sisk')).toBe(true);
    expect(nameForms('Xinguo "Mike" Wang')).toEqual(['Xinguo Wang', 'Mike Wang', 'Michael Wang']);
    expect(nameForms('Benjamin Desmarez')).toEqual(['Benjamin Desmarez', 'Ben Desmarez']);
    expect(nearFirstName('Aron', 'Aaron Bolshaw')).toBe(true);
    expect(nearFirstName('Ben', 'Bob')).toBe(false);
    expect(nameFromLinkedin('https://www.linkedin.com/in/elizabeth-earley-ab27622a')).toBe('Elizabeth Earley');
    expect(nameFromLinkedin('https://www.linkedin.com/in/rolandosaavedra')).toBeNull();
  });

  it('cleans company names, and reads places as people write them', () => {
    expect(companyForms('Miestro, Inc. / Apps Built With AI')).toEqual(['Miestro', 'Apps Built With AI']);
    expect(companyForms('Cusnir & Weiß UG (haftungsbeschränkt) (Nikita Weiß Gartenpflege & Winterdienst / Gartenweiss)')).toEqual([
      'Cusnir & Weiß',
      'Nikita Weiß Gartenpflege & Winterdienst',
      'Gartenweiss',
    ]);
    expect(companyForms('Heaton M.O.T & Services Ltd')).toEqual(['Heaton MOT & Services']);
    expect(companyForms('Solved - The Cleantech Company Oy')).toEqual(['Solved']);
    expect(companyForms('THE AUREUM COLLECTION LTD')).toEqual(['THE AUREUM COLLECTION', 'AUREUM COLLECTION']);
    expect(namedLike('sterlingcg.com', 'Sterling Consulting Group')).toBe(true);
    expect(namedLike('nwacpr.com', 'NWA Cell Phone Repair')).toBe(true);
    expect(namedLike('keithbaileycommunications.com', 'Sterling Consulting Group')).toBe(false);
    expect(placeOfText('Mississauga, ON, Canada')).toEqual({ city: 'Mississauga', state: 'Ontario', country: 'Canada' });
    expect(placeOfText('San Diego, CA', 'United States')).toEqual({ city: 'San Diego', state: 'California', country: 'United States' });
    expect(placeOfText('Portsmouth, Hampshire, United Kingdom')).toEqual({ city: 'Portsmouth', state: 'Hampshire', country: 'United Kingdom' });
    expect(placeOfText('Alexandria, Virginia / Bluefields, Jamaica')).toEqual({ city: 'Alexandria', state: 'Virginia', country: 'United States' });
  });

  it('keeps an AI’s email at another company in the list, never as theirs', () => {
    const at = { companies: ['THE AUREUM COLLECTION LTD'], domains: [], name: 'Joseph Anthony Tingley' };
    expect(otherCompanyEmail('joe@spencer-ogden.com', at)).toBe(true);
    expect(otherCompanyEmail('joe@gmail.com', at)).toBe(false);
    expect(otherCompanyEmail('steve@stevetout.com', { companies: ['Identient Corp.'], name: 'Steve Tout' })).toBe(false);
    // Found on its own website's page: that site is their company's.
    expect(otherCompanyEmail('ren@fldata.com', { companies: ['Frontline'], name: 'Ren Lu You', source: 'https://fldata.com/team' })).toBe(false);
    const contact = { ...EMPTY_CONTACT, sources: [] };
    const details = { name: null, title: null, email: 'joe@spencer-ogden.com', phone: null, linkedin: null, companyEmail: null, companyPhone: null, companyLinkedin: null, pages: [] };
    takeDetails(contact, details, 'chatgpt', true, at);
    expect(contact).toMatchObject({ email: null, emails: ['joe@spencer-ogden.com'], elsewhere: ['spencer-ogden.com'] });
  });

  it('makes two cards of one person one: a nickname, or initials in their LinkedIn', () => {
    const row = (id: string, name: string, linkedin: string | null, found: string | null = null) => ({
      id, name, title: null, role: null, company: null, location: null, linkedin, match: 'possible', reason: '', weak: null, source: null,
      foundBy: 'ChatGPT', right: false, addedAt: new Date(0).toISOString(),
      contact: { status: 'found', message: null, at: null, by: null, info: found ? { ...EMPTY_CONTACT, linkedin: found, sources: ['Prospeo'] } : null },
    });
    const hyder = 'https://www.linkedin.com/in/emmhyder';
    expect(peopleOf([row('a', 'Mike', null), row('b', 'Xinguo "Mike" Wang', null)])).toHaveLength(1);
    expect(peopleOf([row('a', 'Hyder', null, hyder), row('b', 'E M Moinuddin Hyder', hyder)])).toHaveLength(1);
    // Another first name on Darnell's LinkedIn stays its own card.
    const darnell = 'https://www.linkedin.com/in/darnellcameron';
    expect(peopleOf([row('a', 'Cameron', null, darnell), row('b', 'Jane Cameron', darnell)])).toHaveLength(2);
  });

  it('asks Prospeo once for the same question (kept 30 days)', async () => {
    Object.assign(keptAnswers, { on: true });
    Object.assign(prospeoPace, { gapMs: 0 });
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: false, person: { full_name: 'Jane Doe', email: { revealed: true, email: 'jane@acme.com' } } }), { status: 200 });
    });
    try {
      const who = { name: 'Jane Doe', domain: 'acme.com', company: null, linkedin: null };
      expect((await prospeoPerson('key', who))?.email).toBe('jane@acme.com');
      expect((await prospeoPerson('key', who))?.email).toBe('jane@acme.com');
      expect(calls).toBe(1);
    } finally {
      Object.assign(keptAnswers, { on: false });
      Object.assign(prospeoPace, { gapMs: 1_100 });
      vi.unstubAllGlobals();
    }
  });
});
