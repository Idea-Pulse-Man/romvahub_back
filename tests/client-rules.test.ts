import { describe, expect, it } from 'vitest';
import { realCompany } from '../src/upwork/contact-text.js';
import { companyFromDescription, companyFromHistory, namesFromDescription, namesFromHistory, namesFromReviews, readClient } from '../src/upwork/client-rules.js';
import { historyOf, titledHistory } from '../src/upwork/client-read.js';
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
    // 12-23: ordinary words with a capital are nobody; first names that are words too stay.
    for (const word of ['Training', 'Support', 'Dashboard', 'Consultation', 'Scholarship']) expect(namesFromReviews([`It was great working with ${word}.`]), word).toEqual([]);
    for (const name of ['Grant', 'Will', 'Major', 'Clement', 'Weiming', 'Danish', 'Paris', 'Marion']) expect(namesFromReviews([`It was great working with ${name}.`]), name).toEqual([name]);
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

describe('client rules: the study log of 12-21', () => {
  it('reads more names, companies and sites, and leaves out companies read as names', () => {
    const companies: Array<[string, string]> = [
      ['Pacific Health Group (PHG) is a rapidly growing healthcare organization with over 150 employees.', 'Pacific Health Group'],
      ['I want website for my company Hook Tech for digital advertising', 'Hook Tech'],
      ['We’re OOH lala Media, a small out-of-home ad agency running billboards in LA.', 'OOH lala Media'],
      ["ATUM SARL (Abidjan, Côte d'Ivoire) is preparing a bid.", 'ATUM SARL'],
      ['Company: FARES LLC (modest fashion, Shopify)\nRole: planner', 'FARES LLC'],
      ['Engineer — Carrier Audit & Client Billing Pilot\n\nOverview:\n\nBrand Elevate needs a scoped pilot.', 'Brand Elevate'],
      ['We want testers for workflows inside our app Chromoly.io.', 'Chromoly'],
    ];
    for (const [text, company] of companies) expect(companyFromDescription(text), text).toBe(company);
    const history = `Client's recent history\nDesign for OnIndus\nJun 2026\nNo feedback given\nTo freelancer: Hardik G.\nAds help\nJan 2024 - Apr 2024\nGreat experience working with Ariel and SDR Labs!!\nTo freelancer: Osama R.`;
    expect(companyFromHistory(history)).toBe('OnIndus');
    expect(companyFromHistory(history.replace('Design for OnIndus', 'Logo design'))).toBe('SDR Labs');
    // 12-22: a kind of work, and the tool a title works with, are not the client.
    for (const title of ['Senior PHP / Laravel Developer for Backend Development', 'ManyChat Expert', 'Instagram funnel - ManyChat', 'QwertyDesk Integration Engineer', 'Installer for CCTV', 'HIRING a designer', 'Buyer for Paid Media', 'Help for XQZ']) {
      expect(companyFromHistory(`${title}\nNov 2026`), title).toBeNull();
    }
    // 12-29, agavegames.com's tester jobs: a language or an ordinary word in capitals is no brand.
    for (const title of ['Word Game Play Testing in POLISH', 'WORD GAME PLAY TESTING IN POLISH', 'Expert for MARKETING', 'POLISH page']) expect(companyFromHistory(`${title}\nNov 2026`), title).toBeNull();
    expect([realCompany('POLISH'), realCompany('Brazilian Portuguese'), realCompany('Polish Bakery')]).toEqual([null, null, 'Polish Bakery']);
    expect(companyFromHistory('PimplePlan Social Media Growth\nNov 2026')).toBe('PimplePlan');
    expect(companyFromHistory('SMEDTEC Med Dev Blog\nNov 2026')).toBe('SMEDTEC');
    expect(companyFromHistory('SquadAgent MVP: AI workflow platform\nNov 2026')).toBe('SquadAgent');
    expect(namesFromReviews(['RJ is a great client with clear instructions.', 'Thanks for everything Jimmy, great boss.'])).toEqual(['RJ', 'Jimmy']);
    expect(namesFromReviews(['Webi Innovation was a great client to work with.', 'It was a pleasure working with Bare International.'])).toEqual([]);
    expect(namesFromDescription("I'm Fawaz. I make motion-design explainer videos.")).toEqual(['Fawaz']);
    expect(namesFromDescription('Kan jag skicka en kortare text? Mvh Maria Lindgren')).toEqual(['Maria Lindgren']);
    expect(ownWebsite('We run a Shopify store (rogueraw.com.au) that used to be verified.', null)).toBe('rogueraw.com.au');
    const past = "Client's recent history\nWebsite updates - theresortscollection.com\nOct 2026\nNo feedback given";
    expect(ownWebsite('Get us recommended on ChatGPT.', null, null, past)).toBe('theresortscollection.com');
    expect(ownWebsite('X', null, null, past.replace('Website updates - theresortscollection.com', 'Vibecode a Calendly Clone Using Neander.ai'))).toBeNull();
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

describe('client rules: the study log of 12-29', () => {
  it('reads more companies, names and sites, and takes no field, tool or time for one', () => {
    const companies: Array<[string, string | null]> = [
      ['Better Insure It is a Tampa insurance brokerage. We run a mobile web app.', 'Better Insure It'],
      ['AI Developer\nAdvancer | Remote\n\nAt Advancer we manage brands on Amazon.', 'Advancer'],
      ['I’m relaunching Confident Credit Repair and looking for a designer.', 'Confident Credit Repair'],
      ["Services in support of Interlace Health's Azure-based software platform.", 'Interlace Health'],
      ['ACE Cars trades brand-new luxury cars worldwide.', 'ACE Cars'],
      ['MS Engineering LLC is seeking an ERPNext developer.', 'MS Engineering LLC'],
      ['Work on your own and communicate clearly.\n\nEverydayFavourites Group.', 'EverydayFavourites Group'],
      ['App — Gaming & Esports\n\nWe are hiring.', null],
      ['Plan — LIMITED INITIAL PROTOTYPE\n\nText', null],
      ['Automation — Make\n\nText', null],
      ['At Night we sleep.', null],
      ["A post in support of Black History Month's events.", null],
      ['Customer Success uses HubSpot daily.', null],
      ['Build it well.\n\nDigital Marketing Agency', null],
    ];
    for (const [text, company] of companies) expect(companyFromDescription(text), text).toBe(company);
    expect(companyFromHistory("Client's recent history\nHelp\nJul 2026\nWorking on the Studio Belize Shopify store was a joy.")).toBe('Studio Belize');

    expect(namesFromReviews(["It's great working with you Arlene. Love to work again."])).toEqual(['Arlene']);
    expect(namesFromReviews(['Aaron is clear, direct and organized.', 'Hi Edoardo is very amazing person , he knows it well'])).toEqual(['Aaron', 'Edoardo']);
    expect(namesFromReviews(['⭐⭐⭐⭐⭐ Frederikke is Awesome ⭐⭐⭐⭐⭐'])).toEqual(['Frederikke']);
    expect(namesFromReviews(['Design is awesome.', 'Great working with you Guys!', 'Pricing was fantastic.'])).toEqual([]);
    expect(namesFromDescription('Flag any decisions.\nThank you!\nRachel and Bethany\nElevate Fitness and Nutrition')).toEqual(['Rachel', 'Bethany']);
    expect(namesFromDescription('Thank you!\nDesign and Development')).toEqual([]);

    const sites: Array<[string, string | null]> = [
      ['I already have the URL: www.444collectibles.com', '444collectibles.com'],
      ['Redesign my existing carpet cleaning website, .cleanlifecarpet.com, while keeping it.', 'cleanlifecarpet.com'],
      ['Prepare a rollback plan and controlled cutover to swooshtech.com; protect email.', 'swooshtech.com'],
      ['A travel company is adding real-time bus ticket booking to helanixholidays.com.', 'helanixholidays.com'],
      ['My current website: https://photographybydarcyrae.mypixieset.com/', null],
      ['See my portfolio of similar website rival.com', null],
    ];
    for (const [text, site] of sites) expect(ownWebsite(text, null), text).toBe(site);
  });
});

describe('client rules: the study log of 12-23', () => {
  it('reads more companies, names and sites', () => {
    const companies: Array<[string, string | null]> = [
      ['WHO WE ARE\n\nDVISIONMEDIA - a Danish e-commerce growth agency scaling Shopify brands.', 'DVISIONMEDIA'],
      ['Meta Power Solutions is a U.S. manufacturer of custom power transformers.', 'Meta Power Solutions'],
      ['Remote | Rate Negotiable\n\nGrassfed (grsfd.ai) runs email campaigns for agents.', 'Grassfed'],
      ['We from MOED Pizza Ovens are looking for a designer.', 'MOED Pizza Ovens'],
      ['A store for our upcoming automotive brand, Form/One.', 'Form/One'],
      ['Update my existing WordPress site for Natural Journey to Health, a natural health business.', 'Natural Journey to Health'],
      // Parts of a job, someone else's site.
      ['Backend - a Node application.', null],
      ['Job Summary - the company sells shoes.', null],
      ['Example (example-site.com) shows the style we like.', null],
      ['Data Entry Specialist handles invoices.', null],
    ];
    for (const [text, company] of companies) expect(companyFromDescription(text), text).toBe(company);

    const review = (words: string) => `Client's recent history\nHelp\nJul 2026\n${words}`;
    expect(companyFromHistory(review('A pleasure to work with Peter from AdeptPlus on this audit.'))).toBe('AdeptPlus');
    expect(companyFromHistory(review('Gabriela and Kala Agency are wonderful clients!'), ['Gabriela'])).toBe('Kala Agency');
    expect(companyFromHistory(review('Fine.\nTo freelancer: Sunil K.\nHe did an outstanding job on the VECCRAM website.'))).toBe('VECCRAM');
    expect(companyFromHistory('Urgent: Test 24 Browser-Based Games\nNov 2026')).toBeNull();
    expect(readClient({ title: 'Keller Henson additional features', description: 'Add a filter: https://kellerhenson.com/unit' }).clientCompany).toBe('Keller Henson');

    expect(namesFromReviews(['Tracy and her team were great to work with.', 'It was a pleasure to work with Charles and ElderTree again.'])).toEqual(['Tracy', 'Charles']);
    expect(namesFromDescription('Already deployed. Owner/Founder: Divyam Chopra. Location: Calgary.')).toEqual(['Divyam Chopra']);
    expect(namesFromDescription('CEO: Strong leadership wanted')).toEqual([]);

    const sites: Array<[string, string | null]> = [
      ['It needs a fresh look. The platform is available at perdiemconnect.com', 'perdiemconnect.com'],
      ['The website 600monkeys.com is created in the Divi 4 platform.', '600monkeys.com'],
      ['Help grow qubebi.io through merchant acquisition.', 'qubebi.io'],
      ['Allow customers to visit GetATS.io, register and subscribe.', 'getats.io'],
      ['migrate this website " https://foodtrack.me/ " to wordpress', 'foodtrack.me'],
      ['Align our seven distinct websites (saa-recovery.org, saa-iso.org).', 'saa-recovery.org'],
      ['Automate Monday.com and Apollo.io for us. Our CRM: monday.com', null],
      ['Please test rival.com and tell us what they do better.', null],
    ];
    for (const [text, site] of sites) expect(ownWebsite(text, null), text).toBe(site);
    expect(ownWebsite('X', 'Player 3', null, review('Really enjoyed working on the Player3.gg controller skin project.'))).toBe('player3.gg');
  });

  it('keeps the history with the past jobs’ titles for a watch’s job', () => {
    const reviews = "Client's recent history\nWeb content writing for www.izonemart.com\nJul 2018 - Dec 2026\nGood.";
    const untitled = "Client's recent history\nA job\nJan 2000 - Jan 2000\nGood.\nBilled: -";
    expect(titledHistory({ clientHistory: untitled, clientReviewText: reviews })).toBe(reviews);
    expect(titledHistory({ clientHistory: 'As the page shows it', clientReviewText: reviews })).toBe('As the page shows it');
    expect(historyOf({ context: { reviews, historyItems: [{ review: 'Good.' }] } } as never)).toBe(reviews);
  });
});
