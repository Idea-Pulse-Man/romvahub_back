import { companyKey } from '../domain/company.js';

/**
 * The job check: a quick look at a posting when an application is added.
 *
 *  - **Apply platform** — where the application is actually sent: an applicant
 *    tracking system (Greenhouse, Lever, Workday…), a job board (LinkedIn,
 *    Indeed…), a recruiting agency's own system (JobDiva, Bullhorn…), or the
 *    company's own careers site. Read from the job link.
 *  - **Recruiter** — whether the job was posted by a recruiter / staffing
 *    agency for a client rather than by the employer itself, and the agency's
 *    name. Read from the company name, the platform and the description.
 *
 * Rules, not AI: instant, free, and the same answer every time. Every "yes"
 * carries its reasons, so a wrong call is easy to see and to correct by hand
 * (`jobCheckOverride` on the application).
 *
 * Bump `JOB_CHECK_VERSION` when the rules change: the server checks every
 * application again in the background (`job-check-backfill.ts`).
 */
export const JOB_CHECK_VERSION = 1;

export type PlatformKind = 'ats' | 'board' | 'agency' | 'company';

export interface Platform {
  key: string;
  label: string;
  kind: PlatformKind;
}

interface PlatformRule extends Platform {
  /** Host names it lives on; a subdomain matches too. `indeed.*` is any country domain. */
  domains?: string[];
  /** Instead of (or besides) domains: a test on the host name. */
  host?: RegExp;
  /** Used by recruiting agencies more than by employers: one hint, not proof. */
  agencyHint?: boolean;
}

/**
 * Most specific first: the first rule that matches wins (Hacker News before
 * Y Combinator, Taleo before Oracle).
 */
const PLATFORM_RULES: PlatformRule[] = [
  // Applicant tracking systems.
  { key: 'greenhouse', label: 'Greenhouse', kind: 'ats', domains: ['greenhouse.io'] },
  { key: 'lever', label: 'Lever', kind: 'ats', domains: ['lever.co'] },
  { key: 'ashby', label: 'Ashby', kind: 'ats', domains: ['ashbyhq.com'] },
  { key: 'workday', label: 'Workday', kind: 'ats', domains: ['myworkdayjobs.com', 'myworkdaysite.com', 'myworkday.com', 'workday.com'] },
  { key: 'smartrecruiters', label: 'SmartRecruiters', kind: 'ats', domains: ['smartrecruiters.com'] },
  { key: 'icims', label: 'iCIMS', kind: 'ats', domains: ['icims.com', 'jibeapply.com'] },
  { key: 'jobvite', label: 'Jobvite', kind: 'ats', domains: ['jobvite.com'] },
  { key: 'workable', label: 'Workable', kind: 'ats', domains: ['workable.com'] },
  { key: 'bamboohr', label: 'BambooHR', kind: 'ats', domains: ['bamboohr.com'] },
  { key: 'rippling', label: 'Rippling', kind: 'ats', domains: ['rippling.com'] },
  { key: 'adp', label: 'ADP', kind: 'ats', domains: ['adp.com'] },
  { key: 'paylocity', label: 'Paylocity', kind: 'ats', domains: ['paylocity.com'] },
  { key: 'paycom', label: 'Paycom', kind: 'ats', domains: ['paycomonline.net', 'paycomonline.com'] },
  { key: 'paycor', label: 'Paycor', kind: 'ats', domains: ['paycor.com', 'recruitingbypaycor.com'] },
  { key: 'dayforce', label: 'Dayforce', kind: 'ats', domains: ['dayforcehcm.com', 'dayforce.com'] },
  { key: 'ukg', label: 'UKG', kind: 'ats', domains: ['ultipro.com', 'ukg.net', 'ukg.com', 'saashr.com'] },
  { key: 'taleo', label: 'Taleo', kind: 'ats', domains: ['taleo.net'] },
  { key: 'oracle', label: 'Oracle Cloud', kind: 'ats', domains: ['oraclecloud.com'] },
  { key: 'successfactors', label: 'SuccessFactors', kind: 'ats', domains: ['successfactors.com', 'successfactors.eu', 'sapsf.com', 'sapsf.eu', 'sapsf.cn'] },
  { key: 'brassring', label: 'BrassRing', kind: 'ats', domains: ['brassring.com'] },
  { key: 'avature', label: 'Avature', kind: 'ats', domains: ['avature.net'] },
  { key: 'phenom', label: 'Phenom', kind: 'ats', domains: ['phenompeople.com'] },
  { key: 'eightfold', label: 'Eightfold', kind: 'ats', domains: ['eightfold.ai'] },
  { key: 'jazzhr', label: 'JazzHR', kind: 'ats', domains: ['applytojob.com', 'jazzhr.com'] },
  { key: 'breezy', label: 'Breezy HR', kind: 'ats', domains: ['breezy.hr'] },
  { key: 'recruitee', label: 'Recruitee', kind: 'ats', domains: ['recruitee.com'] },
  { key: 'teamtailor', label: 'Teamtailor', kind: 'ats', domains: ['teamtailor.com'] },
  { key: 'pinpoint', label: 'Pinpoint', kind: 'ats', domains: ['pinpointhq.com'] },
  { key: 'gem', label: 'Gem', kind: 'ats', domains: ['gem.com'] },
  { key: 'comeet', label: 'Comeet', kind: 'ats', domains: ['comeet.com', 'comeet.co'] },
  { key: 'dover', label: 'Dover', kind: 'ats', domains: ['dover.com', 'dover.io'] },
  { key: 'gusto', label: 'Gusto', kind: 'ats', domains: ['gusto.com'] },
  { key: 'join', label: 'JOIN', kind: 'ats', domains: ['join.com'] },
  { key: 'kula', label: 'Kula', kind: 'ats', domains: ['kula.ai'] },
  { key: 'personio', label: 'Personio', kind: 'ats', domains: ['personio.de', 'personio.com'] },
  { key: 'hibob', label: 'HiBob', kind: 'ats', domains: ['hibob.com'] },
  { key: 'careerplug', label: 'CareerPlug', kind: 'ats', domains: ['careerplug.com'] },
  { key: 'hiringthing', label: 'HiringThing', kind: 'ats', domains: ['hiringthing.com'] },
  { key: 'isolved', label: 'isolved', kind: 'ats', domains: ['isolvedhire.com'] },
  { key: 'applicantpro', label: 'ApplicantPro', kind: 'ats', domains: ['applicantpro.com'] },
  { key: 'clearcompany', label: 'ClearCompany', kind: 'ats', domains: ['clearcompany.com'] },
  { key: 'trinet', label: 'TriNet Hire', kind: 'ats', domains: ['trinethire.com'] },
  { key: 'prismhr', label: 'PrismHR', kind: 'ats', domains: ['prismhr-hire.com'] },
  { key: 'hirebridge', label: 'Hirebridge', kind: 'ats', domains: ['hirebridge.com'] },
  { key: 'ripplehire', label: 'RippleHire', kind: 'ats', domains: ['ripplehire.com'] },
  { key: 'turbohire', label: 'TurboHire', kind: 'ats', domains: ['turbohire.co'] },
  { key: 'factorial', label: 'Factorial', kind: 'ats', domains: ['factorialhr.com', 'factorial.com'] },
  { key: 'fountain', label: 'Fountain', kind: 'ats', domains: ['fountain.com'] },
  { key: 'careerpuck', label: 'CareerPuck', kind: 'ats', domains: ['careerpuck.com'] },
  { key: 'hireclick', label: 'HireClick', kind: 'ats', domains: ['hireclick.com'] },
  { key: 'paradox', label: 'Paradox', kind: 'ats', domains: ['paradox.ai'] },
  { key: 'magnit', label: 'Magnit', kind: 'ats', domains: ['magnitglobal.com'], agencyHint: true },
  { key: 'zohorecruit', label: 'Zoho Recruit', kind: 'ats', host: /(^|\.)zohorecruit\.[a-z.]+$/, agencyHint: true },
  { key: 'salesforce', label: 'Salesforce site', kind: 'ats', domains: ['salesforce-sites.com', 'force.com'], agencyHint: true },
  // Made for agencies, but direct employers use it too.
  { key: 'manatal', label: 'Manatal', kind: 'ats', domains: ['careers-page.com', 'manatal.com'], agencyHint: true },

  // Recruiting agencies' own systems: a job here is an agency's job.
  { key: 'jobdiva', label: 'JobDiva', kind: 'agency', domains: ['jobdiva.com'] },
  { key: 'bullhorn', label: 'Bullhorn', kind: 'agency', domains: ['bullhornstaffing.com', 'bullhorn.com'] },
  { key: 'ceipal', label: 'Ceipal', kind: 'agency', domains: ['ceipal.com'] },
  { key: 'crelate', label: 'Crelate', kind: 'agency', domains: ['crelate.com'] },
  { key: 'recruiterflow', label: 'Recruiterflow', kind: 'agency', domains: ['recruiterflow.com'] },
  { key: 'cats', label: 'CATS', kind: 'agency', domains: ['catsone.com'] },
  { key: 'jobadder', label: 'JobAdder', kind: 'agency', domains: ['jobadder.com'] },
  { key: 'loxo', label: 'Loxo', kind: 'agency', domains: ['loxo.co'] },
  { key: 'avionte', label: 'Avionté', kind: 'agency', domains: ['avionte.com'] },
  { key: 'vincere', label: 'Vincere', kind: 'agency', domains: ['vincere.io'] },
  { key: 'recruitcrm', label: 'Recruit CRM', kind: 'agency', domains: ['recruitcrm.io'] },

  // Job boards.
  { key: 'linkedin', label: 'LinkedIn', kind: 'board', domains: ['linkedin.com', 'lnkd.in'] },
  { key: 'indeed', label: 'Indeed', kind: 'board', domains: ['indeed.*'] },
  { key: 'glassdoor', label: 'Glassdoor', kind: 'board', domains: ['glassdoor.*'] },
  { key: 'ziprecruiter', label: 'ZipRecruiter', kind: 'board', domains: ['ziprecruiter.com'] },
  { key: 'dice', label: 'Dice', kind: 'board', domains: ['dice.com'] },
  { key: 'monster', label: 'Monster', kind: 'board', domains: ['monster.*'] },
  { key: 'careerbuilder', label: 'CareerBuilder', kind: 'board', domains: ['careerbuilder.com'] },
  { key: 'simplyhired', label: 'SimplyHired', kind: 'board', domains: ['simplyhired.com'] },
  { key: 'wellfound', label: 'Wellfound', kind: 'board', domains: ['wellfound.com', 'angel.co'] },
  { key: 'builtin', label: 'Built In', kind: 'board', host: /(^|\.)builtin[a-z]*\.(com|org)$/ },
  { key: 'hiringcafe', label: 'HiringCafe', kind: 'board', domains: ['hiring.cafe'] },
  { key: 'jobright', label: 'Jobright', kind: 'board', domains: ['jobright.ai'] },
  { key: 'welcometothejungle', label: 'Welcome to the Jungle', kind: 'board', domains: ['welcometothejungle.com', 'otta.com'] },
  { key: 'hackernews', label: 'Hacker News', kind: 'board', domains: ['news.ycombinator.com'] },
  { key: 'ycombinator', label: 'Y Combinator', kind: 'board', domains: ['ycombinator.com', 'workatastartup.com'] },
  { key: 'remoteok', label: 'Remote OK', kind: 'board', domains: ['remoteok.com', 'remoteok.io'] },
  { key: 'weworkremotely', label: 'We Work Remotely', kind: 'board', domains: ['weworkremotely.com'] },
  { key: 'remotive', label: 'Remotive', kind: 'board', domains: ['remotive.com', 'remotive.io'] },
  { key: 'flexjobs', label: 'FlexJobs', kind: 'board', domains: ['flexjobs.com'] },
  { key: 'governmentjobs', label: 'GovernmentJobs', kind: 'board', domains: ['governmentjobs.com', 'schooljobs.com'] },
  { key: 'usajobs', label: 'USAJOBS', kind: 'board', domains: ['usajobs.gov'] },
  { key: 'clearancejobs', label: 'ClearanceJobs', kind: 'board', domains: ['clearancejobs.com'] },
  { key: 'talent', label: 'Talent.com', kind: 'board', domains: ['talent.com'] },
  { key: 'jooble', label: 'Jooble', kind: 'board', domains: ['jooble.org'] },
  { key: 'adzuna', label: 'Adzuna', kind: 'board', domains: ['adzuna.*'] },
  { key: 'theladders', label: 'The Ladders', kind: 'board', domains: ['theladders.com'] },
  { key: 'handshake', label: 'Handshake', kind: 'board', domains: ['joinhandshake.com'] },
];

/** Not on any known platform: the company's own careers site. */
const COMPANY_SITE: Platform = { key: 'company', label: 'Company site', kind: 'company' };

/** Every platform the check can name, in the order a picker lists them. */
export const PLATFORMS: Platform[] = [
  ...PLATFORM_RULES.map(({ key, label, kind }) => ({ key, label, kind })),
  COMPANY_SITE,
];

export const PLATFORM_KEYS = PLATFORMS.map((platform) => platform.key) as [string, ...string[]];

const BY_KEY = new Map(PLATFORMS.map((platform) => [platform.key, platform]));

export function platformByKey(key: string | null | undefined): Platform | null {
  return (key && BY_KEY.get(key)) || null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `indeed.*` matches indeed.com, ca.indeed.com, indeed.co.uk… */
function domainTest(domain: string): RegExp {
  if (domain.endsWith('.*')) {
    return new RegExp(`(^|\\.)${escapeRegExp(domain.slice(0, -2))}\\.[a-z]{2,3}(\\.[a-z]{2})?$`);
  }
  return new RegExp(`(^|\\.)${escapeRegExp(domain)}$`);
}

const RULE_TESTS = PLATFORM_RULES.map((rule) => ({
  rule,
  tests: [...(rule.domains ?? []).map(domainTest), ...(rule.host ? [rule.host] : [])],
}));

/**
 * A company careers page that embeds an ATS's job board says so in its link:
 * `acme.com/careers?gh_jid=123` is a Greenhouse job on Acme's site.
 */
const EMBED_PARAMS: [string, string][] = [
  ['gh_jid', 'greenhouse'],
  ['ashby_jid', 'ashby'],
  ['lever-source', 'lever'],
  ['lever-origin', 'lever'],
];

function parseUrl(raw: string | null | undefined): URL | null {
  const text = raw?.trim();
  if (!text) return null;
  try {
    // "jobs.lever.co/acme/1" is a link without its scheme; "ftp://…" is not a web link.
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** The platform of a job link, or `null` when there is no usable link. */
export function platformFromUrl(raw: string | null | undefined): Platform | null {
  const url = parseUrl(raw);
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/^www\d*\./, '');

  for (const { rule, tests } of RULE_TESTS) {
    if (tests.some((test) => test.test(host))) return BY_KEY.get(rule.key)!;
  }
  for (const [param, key] of EMBED_PARAMS) {
    if (url.searchParams.has(param)) return BY_KEY.get(key)!;
  }
  return COMPANY_SITE;
}

/** The scraper puts a link too long for `jobUrl` in the notes as `Job URL: …`. */
function urlFromNotes(notes: string | null | undefined): string | null {
  return /^\s*job (?:url|link)\s*:\s*(\S+)/im.exec(notes ?? '')?.[1] ?? null;
}

// ---------------------------------------------------------------------------
// Recruiter

/**
 * Staffing and recruiting firms seen posting jobs, by `companyKey` — the whole
 * name, so "Kelly" matches "Kelly Services" only when listed as such, and
 * never "Kelly-Moore Paints".
 */
const KNOWN_AGENCIES = new Set(
  [
    'Robert Half', 'Robert Half Technology', 'Robert Half International', 'Protiviti Talent',
    'TEKsystems', 'Insight Global', 'Randstad', 'Randstad Digital', 'Randstad Technologies',
    'Adecco', 'The Adecco Group', 'Kforce', 'Apex Systems', 'Aerotek', 'Actalent', 'Allegis Group',
    'Aston Carter', 'Akkodis', 'Modis', 'Collabera', 'CyberCoders', 'Motion Recruitment', 'Jobot',
    'Hays', 'Michael Page', 'Page Executive', 'PageGroup', 'Manpower', 'ManpowerGroup', 'Experis',
    'Kelly', 'Kelly Services', 'KellyOCG', 'Beacon Hill', 'Beacon Hill Staffing Group', 'Judge Group',
    'The Judge Group', 'Harnham', 'Dexian', 'Signature Consultants', 'Vaco', 'Addison Group', 'Mondo',
    'Eliassen Group', 'Russell Tobin', 'Mitchell Martin', 'INSPYR Solutions', 'Akraya', 'Ampcus',
    'VARITE', 'Compunnel', 'Compunnel Software Group', 'Mindlance', 'Pyramid Consulting',
    'Rose International', 'Yoh', 'Volt', 'Genesis10', 'LanceSoft', 'Matlen Silver',
    'TALENT Software Services', 'Spherion', 'Express Employment Professionals', 'Creative Circle',
    'Solomon Page', 'Harvey Nash', 'Nigel Frank', 'Nigel Frank International', 'Jefferson Frank',
    'Mason Frank', 'Oxford Global Resources', 'Procom', 'Belcan', 'Tundra Technical Solutions',
    'Cynet Systems', 'Diverse Lynx', 'eTeam', 'Team Red Dog', 'Diversity Nexus', 'TEKFORTUNE',
    'RIT Solutions', 'Info Way Solutions', 'InterSources', 'Evolutyz', 'Varmoda', 'Scalence',
    'ConsultNet', 'The Computer Merchant', 'Marathon TS', 'Sunrise Systems', 'Oxenham Group',
    'Lumen Solutions Group', 'ARK Solutions', 'Cardinal Integrated Technologies', 'Hollstadt',
    'Hollstadt Consulting', 'SmartPeople', 'Smart People', 'Xlysi', 'Polar IT', 'Intermedia Group',
    'hireVouch', 'Releady', 'Catapult Federal Services', 'Premier Global Links', 'Blue Stone Management',
    'Volantsoft', 'Zenith Infotek', 'Softthink Solutions', 'Vytwo Technologies', 'INFOTRON',
    'National Computer Systems', 'Atrium', 'Atrium Staffing', 'Optomi', 'Planet Technology',
    'Brooksource', 'Kavaliro', 'Ascendion', 'Dice Staffing', 'TalentBurst', 'Talentify', 'Hirexa',
    'Jconnect', 'BCforward', 'Pinnacle Group', 'Hirekeyz', 'iTech US', 'Kyyba', 'Nesco Resource',
    'Synergis', 'Peoplelink', 'PeopleLink Staffing Solutions', 'Hire Dynamics', 'Tech Providers',
    'Saicon', 'Saicon Consultants', 'Intellectt', 'Avance Consulting', 'Tanisha Systems',
    'Steneral Consulting', 'Sharp Decisions', 'Kanini', 'US Tech Solutions', 'Tech Mahindra Staffing',
  ].map(companyKey),
);

/** A company name that says what it does. */
const AGENCY_NAME =
  /\b(?:staffing|recruit(?:ing|ment|ers?)|headhunt\w*|talent\s+(?:solutions|partners|group|acquisition|network)|executive\s+search|professional\s+search|search\s+(?:group|partners|firm|associates)|placements?|personnel|employment\s+(?:partners|services|agency|solutions|professionals)|workforce\s+solutions)\b/i;

/** Any one of these in the description means an agency is posting for a client. */
const CLIENT_PHRASES: RegExp[] = [
  /\b(?:recruiting|hiring|searching|sourcing|seeking candidates)\s+(?:for|on behalf of)\s+(?:a|an|our|one of our|its)\s+(?:[\w-]+\s+){0,4}?clients?\b/i,
  /\bis\s+recruiting\s+(?:an?|the)\s+[^.]{0,80}?\bfor\s+(?:a|an|our|one of our)\s+(?:[\w-]+\s+){0,4}?clients?\b/i,
  /\bon behalf of\s+(?:a|an|our|my|one of our)\s+(?:[\w-]+\s+){0,4}?clients?\b/i,
  /\bconfidential\s+client\b/i,
  /\bclient of ours\b/i,
  /\b(?:our|my)\s+client(?:,|\s+(?:is|has|seeks|needs|wants|requires|located|based)\b)/i,
  /\b(?:our|my)\s+client['’]s\s+(?:team|office|site|location)\b/i,
  /\bend[- ]client\b/i,
  /\bimplementation\s+partner\b/i,
  /\bprime\s+vendor\b/i,
  /\b(?:c2c|corp[- ]to[- ]corp)\b/i,
  /\bw-?2\s+consultants?\b/i,
];

/**
 * Common in agency contract posts, but direct employers say them too: two are
 * needed, and at least one of them an agency term — "1099" beside "6-month
 * contract" is a contractor gig, which a company posts itself as often as not.
 */
const CONTRACT_HINTS: { pattern: RegExp; name: string; agencyTerm: boolean }[] = [
  { pattern: /\bw-?2\b/i, name: 'W2', agencyTerm: true },
  {
    pattern: /contract[- ]to[- ](?:hire|perm)|\bc2h\b|option to (?:convert|hire)|conversion to (?:full[- ]time|fte|perm)/i,
    name: 'contract-to-hire',
    agencyTerm: true,
  },
  { pattern: /\bpay\s*rate\b/i, name: 'pay rate', agencyTerm: true },
  { pattern: /\b1099\b/, name: '1099', agencyTerm: false },
  {
    pattern:
      /\b\d{1,2}\+?\s*(?:-\s*\d{1,2}\s*)?(?:months?|mos)\s+(?:contract|engagement|assignment)\b|\bcontract\s+(?:duration|length|term)\b|option to extend/i,
    name: 'fixed-length contract',
    agencyTerm: false,
  },
];

/** The end client, when the posting names it. */
const CLIENT_NAME: RegExp[] = [
  /\bclient\s+identified\s+as\s+([A-Z][\w&./' -]{1,40}?)(?=[.,;\n]|\s+(?:the|for|and|is)\b|$)/,
  /^\s*(?:end\s+)?client\s*[:\-–]\s*([A-Z][\w&./' -]{1,40}?)\s*$/im,
];

/** Plain text of a description that may be HTML or Markdown. */
export function plainText(raw: string | null | undefined): string {
  return (raw ?? '')
    .replace(/<(?:br|\/p|\/li|\/h\d|\/div)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[*_`#>]/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ');
}

/**
 * The words a pattern matched and a few after them — "Our client," alone says
 * little; "Our client, a Fortune 500 bank, is hiring" says it — up to the end
 * of the sentence, short enough to quote in a reason.
 */
function quote(text: string, pattern: RegExp): string | null {
  const match = pattern.exec(text);
  if (!match) return null;
  const rest = text.slice(match.index + match[0].length, match.index + match[0].length + 50);
  const tail = /^[^.;!?\n]*/.exec(rest)?.[0] ?? '';
  const more = tail.length < rest.length ? tail : tail.replace(/\s+\S*$/, '');
  const words = `${match[0]}${more}`.replace(/\s+/g, ' ').trim().replace(/[,:;\s-]+$/, '');
  return words.length > 80 ? `${words.slice(0, 77).trimEnd()}…` : words;
}

export interface JobCheckInput {
  jobUrl?: string | null;
  company?: string | null;
  jobDescription?: string | null;
  notes?: string | null;
}

export interface JobCheckResult {
  /** Where the application is sent, or `null` when there is no job link. */
  platform: Platform | null;
  viaRecruiter: boolean;
  /** The agency's name, when `viaRecruiter`: the company the posting is under. */
  recruiterName: string | null;
  /** The employer the agency is hiring for, when the posting names it. */
  clientName: string | null;
  /** Why it is a recruiter's job, in words. Empty for a direct employer. */
  reasons: string[];
}

export function checkJob(input: JobCheckInput): JobCheckResult {
  const platform = platformFromUrl(input.jobUrl) ?? platformFromUrl(urlFromNotes(input.notes));
  const company = input.company?.replace(/\s+/g, ' ').trim() ?? '';
  const text = plainText(input.jobDescription);

  const reasons: string[] = [];
  const rule = platform ? PLATFORM_RULES.find((candidate) => candidate.key === platform.key) : undefined;

  if (platform?.kind === 'agency') {
    reasons.push(`Applied through ${platform.label}, a recruiting agency system`);
  }
  if (company && KNOWN_AGENCIES.has(companyKey(company))) {
    reasons.push(`${company} is a known staffing firm`);
  } else if (company && AGENCY_NAME.test(company)) {
    reasons.push(`The company name says staffing / recruiting`);
  }
  for (const phrase of CLIENT_PHRASES) {
    const words = quote(text, phrase);
    if (words) {
      reasons.push(`The description says "${words}"`);
      break;
    }
  }

  // Weaker hints only count in twos — or one beside an agency-leaning platform.
  if (reasons.length === 0) {
    const found = CONTRACT_HINTS.filter((hint) => hint.pattern.test(text));
    const hints = found.map((hint) => hint.name);
    if (rule?.agencyHint) hints.unshift(`${platform!.label} (often used by agencies)`);
    const agencyTerm = !!rule?.agencyHint || found.some((hint) => hint.agencyTerm);
    if (hints.length >= 2 && agencyTerm) reasons.push(`Agency-style contract terms: ${hints.join(', ')}`);
  }

  const viaRecruiter = reasons.length > 0;
  let clientName: string | null = null;
  if (viaRecruiter) {
    for (const pattern of CLIENT_NAME) {
      const name = pattern.exec(text)?.[1]?.trim();
      if (name && companyKey(name) !== companyKey(company) && !/^(?:confidential|tbd|n\/?a|undisclosed)\b/i.test(name)) {
        clientName = name;
        break;
      }
    }
  }

  return {
    platform,
    viaRecruiter,
    recruiterName: viaRecruiter && company ? company : null,
    clientName,
    reasons,
  };
}

// ---------------------------------------------------------------------------
// By hand

/**
 * What a person set by hand, kept beside the rules' answer so a later check
 * (a changed link, new rules) does not undo it. A field left out follows the
 * rules.
 */
export interface JobCheckOverride {
  platform?: string;
  viaRecruiter?: boolean;
  recruiterName?: string | null;
  clientName?: string | null;
}

export interface JobCheckOutcome extends JobCheckResult {
  /** Which parts were set by hand. */
  edited: ('platform' | 'recruiter')[];
}

export function parseOverride(value: unknown): JobCheckOverride | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const override: JobCheckOverride = {};
  if (typeof raw.platform === 'string' && BY_KEY.has(raw.platform)) override.platform = raw.platform;
  if (typeof raw.viaRecruiter === 'boolean') override.viaRecruiter = raw.viaRecruiter;
  if (typeof raw.recruiterName === 'string' || raw.recruiterName === null) override.recruiterName = raw.recruiterName as string | null;
  if (typeof raw.clientName === 'string' || raw.clientName === null) override.clientName = raw.clientName as string | null;
  return Object.keys(override).length ? override : null;
}

export function applyOverride(
  auto: JobCheckResult,
  override: JobCheckOverride | null,
  company: string,
): JobCheckOutcome {
  const outcome: JobCheckOutcome = { ...auto, reasons: [...auto.reasons], edited: [] };
  if (!override) return outcome;

  if (override.platform) {
    outcome.platform = platformByKey(override.platform) ?? outcome.platform;
    outcome.edited.push('platform');
  }
  if (override.viaRecruiter !== undefined) {
    outcome.edited.push('recruiter');
    outcome.viaRecruiter = override.viaRecruiter;
    if (override.viaRecruiter) {
      outcome.recruiterName = override.recruiterName?.trim() || auto.recruiterName || company.trim() || null;
      outcome.clientName = override.clientName === undefined ? auto.clientName : override.clientName?.trim() || null;
      outcome.reasons = ['Marked as a recruiter by hand'];
    } else {
      outcome.recruiterName = null;
      outcome.clientName = null;
      outcome.reasons = [];
    }
  }
  return outcome;
}

/** The rules and any hand edit together: what an application stores. */
export function jobCheckFor(input: JobCheckInput, override: unknown): JobCheckOutcome {
  return applyOverride(checkJob(input), parseOverride(override), input.company ?? '');
}

/**
 * The `jobCheck` column: the parts of the answer that are not columns of
 * their own (`applyPlatform`, `viaRecruiter`), and the rules version.
 */
export interface StoredJobCheck {
  v: number;
  recruiterName?: string;
  clientName?: string;
  reasons: string[];
  edited?: ('platform' | 'recruiter')[];
}

export function toStored(outcome: JobCheckOutcome): {
  applyPlatform: string | null;
  viaRecruiter: boolean;
  jobCheck: StoredJobCheck;
} {
  return {
    applyPlatform: outcome.platform?.key ?? null,
    viaRecruiter: outcome.viaRecruiter,
    jobCheck: {
      v: JOB_CHECK_VERSION,
      ...(outcome.recruiterName ? { recruiterName: outcome.recruiterName } : {}),
      ...(outcome.clientName ? { clientName: outcome.clientName } : {}),
      reasons: outcome.reasons,
      ...(outcome.edited.length ? { edited: outcome.edited } : {}),
    },
  };
}
