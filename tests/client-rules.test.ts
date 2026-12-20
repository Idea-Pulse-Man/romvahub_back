import { describe, expect, it } from 'vitest';
import { companyFromDescription, namesFromDescription, namesFromHistory, namesFromReviews, readClient } from '../src/upwork/client-rules.js';
import { ownWebsite } from '../src/upwork/contact-text.js';

// Moved from betaU 2.5.0 (test/parse.test.mjs, test/study-cases.test.mjs) with the rules (PLAN.md §3 B).
describe('client rules: the people', () => {
  it('reads the client from the freelancers’ reviews, never a freelancer, newest first', () => {
    const history = `Client's recent history (2)
Website design
Rating is 5.0 out of 5.
5.0 Jan 2026 - Feb 2026
Jorge and Carlos are amazing mentors. I felt supported and appreciated by Jorge and Carlos throughout the process.
To freelancer: Maria L. 5.0 Maria was great.
Billed: $500.00
Logo design
5.0 Mar 2025 - Apr 2025
It was a pleasure working with Sofia!
To freelancer: Leo K. 5.0 Thanks Leo.`;
    expect(namesFromHistory(history)).toEqual(['Jorge', 'Carlos', 'Sofia']);
    expect(namesFromHistory('no reviews here')).toEqual([]);
    expect(namesFromReviews(['It was a pleasure working with José-Luis!'])).toEqual(['José-Luis']);
    expect(namesFromReviews(['Docker was installed on day one.', 'Worked with Python and Django.'])).toEqual([]);
    expect(namesFromReviews(['Working with Anna was great.', 'Mark was there.'])).toEqual(['Anna']);
    expect(namesFromReviews(['Thanks for the great job, Neha.'], ['Neha S.'])).toEqual([]);
  });

  it('reads the poster who signs or names themself', () => {
    const cases: Array<[string, string[]]> = [
      ['Hello, my name is Nick Bawadi owner of MVP Home Inspections LLC.', ['Nick Bawadi']],
      ['CMS: WordPress\n\nThanks!\n\nLee Cleveland', ['Lee Cleveland']],
      ["I'd like a woocommerce website.\n\nThanks\nEyal S.", ['Eyal']],
      // 2026-12-18
      ['We plan a 2027 launch.\n\nStephan Nichols\nFounder | Nichols Talent Development', ['Stephan Nichols']],
      ['Long-term work is available.\n\n— Johnathan', ['Johnathan']],
      ["I'm Otto Pohl, the company's communications partner, and I'm running the selection.", ['Otto Pohl']],
      ['Thanks!\n\nThe Acme Team', []],
      ['Best regards,\nShopify Experts', []],
    ];
    for (const [text, names] of cases) expect(namesFromDescription(text), text).toEqual(names);
  });

  it('puts the poster first and leaves out a name that is the company', () => {
    const read = readClient({ title: 'X', description: 'Hello, my name is Nick Bawadi owner of MVP Home Inspections LLC.', names: ['Sara', 'Mvp'] });
    expect(read).toEqual({ clientName: 'Nick Bawadi', clientNames: ['Nick Bawadi', 'Sara'], clientCompany: 'MVP Home Inspections LLC' });
    expect(readClient({ title: 'X', description: 'Y', upworkCompany: 'Individual' }).clientCompany).toBeNull();
    expect(readClient({ title: 'X', description: 'Y', upworkCompany: 'Mid-sized company (10-99 people)' }).clientCompany).toBeNull();
    expect(readClient({ title: 'X', description: 'Y', upworkCompany: 'Small Batch Coffee' }).clientCompany).toBe('Small Batch Coffee');
  });
});

describe('client rules: the company', () => {
  it('reads it only where the description says it (study logs of 12-07 and 12-18)', () => {
    const cases: Array<[string, string]> = [
      ['Hello.\nCompany: Acme Robotics LLC\nWe build.', 'Acme Robotics LLC'],
      ['At Blue Fern, we sell plants.', 'Blue Fern'],
      ['Summary\n\nMachinery Hunters vende maquinaria pesada usada.', 'Machinery Hunters'],
      ['**AI Software Developper — Pridola**\n\nWe’re looking for a hands-on AI expert.', 'Pridola'],
      // 2026-12-18
      ['I run Fieldbook, a home services membership platform in Dallas.', 'Fieldbook'],
      ['THS Concepts Ltd is scanning decorative plasterwork at a period property.', 'THS Concepts Ltd'],
      ['Factual Minds, an Atlanta-based AWS consulting firm and AWS Partner, is seeking an engineer.', 'Factual Minds'],
      ['Our group is the San Diego Museum of Art Artists Guild. We are visual artists.', 'San Diego Museum of Art Artists Guild'],
      ['American Heiress is a growing DTC womenswear brand.', 'American Heiress'],
      ['We are 2CM Studio, a small mobile games studio based in France.', '2CM Studio'],
      ['iSpeedToLead is a two-sided marketplace for investors.', 'iSpeedToLead'],
      ['We are Trends & Technologies, Inc., an IT solutions provider.', 'Trends & Technologies, Inc.'],
      ['I am starting a small business called **P&S Bassi**, based in Queens.', 'P&S Bassi'],
      ["I'm Doug Dvorak, CEO of The Sales Coaching Institute, and I'm launching an academy.", 'The Sales Coaching Institute'],
      ['Pinwheel makes the first smartphone built for kids.', 'Pinwheel'],
      ['I need a website for **Creativ. House**, an Australian creative business.', 'Creativ. House'],
      ['Change references from Misophonia Treatment Institute to Misophonia Treatment Institute LLC.', 'Misophonia Treatment Institute LLC'],
      ['The Opportunity\nIXS Coatings and GFX Solutions are embedding AI.\n\nIXS Coatings and GFX Solutions are equal opportunity employers.', 'IXS Coatings'],
    ];
    for (const [text, company] of cases) expect(companyFromDescription(text), text).toBe(company);
  });

  it('reads none where the job names only tools, places, people or kinds of things', () => {
    const none = [
      'We need product images for Amazon and Shopify.',
      'Build an app for Small Business Owners, with bookings.',
      'Senior React Developer — Remote',
      'We are looking for a developer. This is a small business. Our company is new.',
      'Shopify is the platform we use for our store.',
      'Build a website for Acme, our client.',
      // 2026-12-18
      'Success is measured by the business running inside Zoho One.',
      'Community Talks is an example of a platform built with it.',
      'Intro.\n\nMore.\n\nPhase 1 — Valentine’s Day Launch',
      "Hi, I'm Sarah Lee, a startup founder.",
      'John is a senior developer on our team.',
      'Make it look like Calendly, a scheduling platform.',
    ];
    for (const text of none) expect(companyFromDescription(text), text).toBeNull();
  });
});

describe('client rules: the website (study log of 12-18)', () => {
  it('reads the client’s own site from what the job says around it', () => {
    const cases: Array<[string, string | null, string | null, string]> = [
      ['**Current Website:**\nhttps://themalikmustaphafoundation.org', null, null, 'themalikmustaphafoundation.org'],
      ['Our current site, for reference: https://www.qd-st.com. Happy to talk.', 'QuantumDiamonds', null, 'qd-st.com'],
      ['NRN (nrn.com.au) is an Australian energy company.', null, null, 'nrn.com.au'],
      ['Our current site is forerunner.tv.', 'Forerunner', null, 'forerunner.tv'],
      ['Upgrade my current Weblium website (adwumamed.com) with new pages.', null, null, 'adwumamed.com'],
      ['Alliedcultures.org needs a significant upgrade to its homepage.', null, null, 'alliedcultures.org'],
      ['We need a QA to test auragold.io, an app for buying gold.', null, null, 'auragold.io'],
      ['Add a funnel at go.ceriummedical.com: https://go.ceriummedical.com', 'Cerium Medical', null, 'ceriummedical.com'],
      ['Built on Drupal: getopensocial.com', 'Open Social', null, 'getopensocial.com'],
      ['Update the donation box when the month is full.', null, 'Nordichilloutradio.com donation box update', 'nordichilloutradio.com'],
    ];
    for (const [text, company, title, site] of cases) expect(ownWebsite(text, company, title), text).toBe(site);
    // Someone else's: a reference, a tool.
    expect(ownWebsite('Make it look like https://www.airbnb-clone.com, a marketplace.', null)).toBeNull();
    expect(ownWebsite('Integrate stripe.com, a payment platform.', null)).toBeNull();
  });
});
