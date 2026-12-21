/**
 * Who the client is, read from a job's own text by rules, no AI (PLAN.md §3 B, 2026-12-18): their people
 * (from the freelancers' reviews of them, and the name signed in the description) and their company
 * (where the description says it outright). betaU (2.6.0+) only reads the page and sends the raw texts;
 * these rules stay on romva, so users never get them. Moved from betaU's `lib/upwork-parse.js` (2.5.0),
 * then improved from the study log of 2026-12-18 (70 cases).
 *
 * `RULES_VERSION` goes up when the rules change: romva then reads old jobs again with them
 * (`client-reread.ts`), and the study log says which version missed a fact.
 */
import { realCompany } from './contact-text.js';

export const RULES_VERSION = 1;

const clean = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
const words = (name: string) => name.toLowerCase().split(/\s+/);

// ------------------------------------------------------------------ the client's first name (the reviews)

/** Capitalised words that open a sentence of a review, or follow "with", and are nobody's name. */
const NOT_NAMES = new Set(
  `he she they it this that these those there here what who which when while if as so but and or the a an my our his her its their your
  you we i us him them me one all every each some any no not very such great good nice excellent amazing awesome fantastic wonderful perfect
  best super really highly definitely overall always again also thanks thank hope looking working work worked project projects job task tasks
  client clients company team everything everyone everybody nothing anyone someone communication feedback payment payments instructions
  requirements scope deadline response experience collaboration cooperation pleasure clear quick fast easy smooth professional process
  freelancer freelancers upwork mr mrs ms miss dr sir madam dear hi hello hey happy glad had has have was is to for with from in on at by
  english american european german french spanish chinese indian google amazon shopify wordpress react python excel quickbooks facebook
  instagram monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october
  november december rating please much best regards sincerely cheers`.split(/\s+/),
);
/** Peoples and languages: nobody's name, but they may open a company's ("American Heiress", 2026-12-18). */
const NATIONS = new Set('english american european german french spanish chinese indian'.split(' '));
const NAME = "(\\p{Lu}\\p{Ll}{1,19}(?:-\\p{Lu}\\p{Ll}{1,19})?)(?![\\p{L}])";
const ABOUT_A_PERSON =
  /client|person|people|boss|employer|manager|mentor|leader|partner|owner|founder|guys|to work (?:with|for)|working with|professional|responsive|communicat|friendly|kind|patient|understanding|helpful|respectful|polite|supportive|\b(?:he|she|his|her)\b/i;
/** One account, two people: "Jorge and Carlos are amazing mentors". */
const PAIR = `${NAME} (?:and|&) ${NAME}`;
const NAMING_PAIR: Array<[RegExp, number]> = [
  [new RegExp(`(?:[Ww]orking|[Ww]orked|[Ww]ork|[Cc]ollaborating|[Cc]ollaborated|[Cc]ollaborate) (?:with|for) ${PAIR}`, 'gu'), 2],
  [new RegExp(`(?:[Tt]hanks|[Tt]hank you)(?: so much| very much| a lot)?,? ${PAIR}`, 'gu'), 2],
  [new RegExp(`(?:[Tt]hanks|[Tt]hank you) [^.!?,\\n]{1,60}, ${PAIR}(?=\\s*(?:[.!,]|$))`, 'gmu'), 2],
  [new RegExp(`(?<![\\p{L}])To ${PAIR}:`, 'gu'), 3],
  [new RegExp(`(?:[Rr]ecommend|[Rr]ecommended) (?:working with )?${PAIR}`, 'gu'), 2],
  [new RegExp(`(?<![\\p{L}])${PAIR} (?:are|were|have|provide|provided|gave|give|communicate|communicated)(?![\\p{L}])(?=([^.!?\\n]*))`, 'gu'), 1],
  [new RegExp(`(?:supported|guided|helped|appreciated|managed|led|mentored) by ${PAIR}`, 'gu'), 1],
];
/** "Jorge" in "Jorge and Carlos": a name that belongs to a pair, not alone. */
const IN_PAIR_AFTER = /^\s*(?:and|&)\s+\p{Lu}\p{Ll}/u;
const IN_PAIR_BEFORE = /\p{Lu}\p{Ll}+\s+(?:and|&)\s*$/u;
/** Each way a review names the client, and how sure it makes us. */
const NAMING: Array<[RegExp, number]> = [
  [new RegExp(`(?:[Ww]orking|[Ww]orked|[Ww]ork|[Cc]ollaborating|[Cc]ollaborated|[Cc]ollaborate) (?:with|for) ${NAME}`, 'gu'), 2],
  [new RegExp(`(?:[Tt]hanks|[Tt]hank you)(?: so much| very much| a lot)?,? ${NAME}`, 'gu'), 2],
  // "Thank you so much for the opportunity, Felipe."
  [new RegExp(`(?:[Tt]hanks|[Tt]hank you) [^.!?,\\n]{1,60}, ${NAME}(?=\\s*(?:[.!,]|$))`, 'gmu'), 2],
  [new RegExp(`(?<![\\p{L}])To ${NAME}:`, 'gu'), 3],
  [new RegExp(`(?:[Rr]ecommend|[Rr]ecommended) (?:working with )?${NAME}`, 'gu'), 2],
  [new RegExp(`(?<![\\p{L}])${NAME} (?:is|was|has|provides|provided|gave|gives|communicates|communicated)(?![\\p{L}])(?=([^.!?\\n]*))`, 'gu'), 1],
  [new RegExp(`(?<![\\p{L}])${NAME}['’]s (?:communication|instructions|feedback|project|guidance|team)`, 'gu'), 1],
];

/** How many of the client's people are kept: the newest ones. */
export const MAX_NAMES = 3;

/**
 * The client's people from what freelancers wrote about them, newest first (reviews come newest
 * first), at most 3. An account can be two people, or change hands over the years. A name counts when
 * the reviews name it clearly (2 points: "working with Anna", "Thanks Anna", or twice "Anna is…").
 */
export function namesFromReviews(reviews: string[], freelancers: Array<string | null | undefined> = []): string[] {
  const others = new Set(
    freelancers.flatMap((name) => String(name ?? '').toLowerCase().split(/[^\p{L}-]+/u)).filter((w) => w.length > 1),
  );
  const ok = (name: string) => !NOT_NAMES.has(name.toLowerCase()) && !others.has(name.toLowerCase());
  // "Allan is one of the best clients" is a person; "Docker was installed" is not.
  const sureOf = (after: string | undefined, weight: number) => (after !== undefined && ABOUT_A_PERSON.test(after) ? 2 : weight);
  const score = new Map<string, number>();
  const newest = new Map<string, [number, number]>();
  reviews.forEach((review, index) => {
    const text = String(review ?? '');
    const found = new Map<string, { weight: number; at: number }>();
    const add = (name: string, weight: number, at: number) => {
      const was = found.get(name);
      found.set(name, { weight: Math.max(was ? was.weight : 0, weight), at: was ? Math.min(was.at, at) : at });
    };
    for (const [re, weight] of NAMING) {
      for (const match of text.matchAll(re)) {
        const name = match[1]!;
        if (!ok(name)) continue;
        const at = match.index + match[0].indexOf(name);
        if (IN_PAIR_AFTER.test(text.slice(at + name.length, at + name.length + 30)) || IN_PAIR_BEFORE.test(text.slice(Math.max(0, at - 30), at))) continue;
        add(name, sureOf(match[2], weight), at);
      }
    }
    for (const [re, weight] of NAMING_PAIR) {
      for (const match of text.matchAll(re)) {
        const [whole, a, b, after] = match as unknown as [string, string, string, string | undefined];
        if (!ok(a) || !ok(b) || a.toLowerCase() === b.toLowerCase()) continue;
        const at = match.index + whole.indexOf(a);
        add(a, sureOf(after, weight), at);
        add(b, sureOf(after, weight), at + 1);
      }
    }
    for (const [name, { weight, at }] of found) {
      score.set(name, (score.get(name) ?? 0) + weight);
      if (!newest.has(name)) newest.set(name, [index, at]);
    }
  });
  return [...score]
    .filter(([, points]) => points >= 2)
    .map(([name]) => name)
    .sort((x, y) => newest.get(x)![0] - newest.get(y)![0] || newest.get(x)![1] - newest.get(y)![1])
    .slice(0, MAX_NAMES);
}

/**
 * From the "Client's recent history" as the page shows it. In each entry the freelancer's review of the
 * client comes first; from "To freelancer:" on, the text is the client's, about the freelancer, and is
 * left out, with the freelancers' names.
 */
export function namesFromHistory(text: string | null | undefined): string[] {
  const all = String(text ?? '');
  const at = all.search(/recent history/i);
  if (at < 0) return [];
  const history = all.slice(at).replace(/Rating is [\d.]+ out of \d\.?/gi, ' 5.0 ');
  const freelancers = [...history.matchAll(/To freelancer:?\s*([^\n]{1,60}?)\s*(?:No feedback|Rating is|\d\.\d|\n|$)/gi)].map((m) => m[1]);
  const reviews = history
    .replace(/To freelancer:?[\s\S]*?(?=\n\s*[A-Z][a-z]{2} \d{4}\s*[-–]|Billed:|\n\s*View more|$)/gi, '\n')
    .split(/\n\s*[A-Z][a-z]{2} \d{4}\s*[-–][^\n]*|Billed:[^\n]*/);
  return namesFromReviews(reviews, freelancers);
}

// ------------------------------------------------------------------ the company

/** One word of a company's name: "Acme", "2CM", "iSpeedToLead", "P&S", "Creativ.". */
const CO_WORD = "(?:\\p{Lu}|\\d[\\d.&-]*\\p{Lu}|\\p{Ll}(?=\\p{Lu}))[\\p{L}\\d&'’.-]*";
/** Its legal form, when written after it: "Trends & Technologies, Inc.", "Acme Pty Ltd". */
const LEGAL = '(?:,? (?:Inc|LLC|L\\.L\\.C|Ltd|Limited|Corp|Corporation|GmbH|Pty\\.? Ltd|PLC|LLP|S\\.A|B\\.V)\\.?(?![\\p{L}]))?';
/** "San Diego Museum of Art Artists Guild", "The Halo Collection by Hurmuses": short words may join it. */
const COMPANY = `(${CO_WORD}(?: (?:(?:of|for|by|de|la|del|du|von|van) )?(?:${CO_WORD}|&)){0,6}${LEGAL})`;
/** What a company is: "Stedastra is a privacy-first platform", "WattStar Electric is a … contractor". */
const KIND =
  '(?:company|start-?up|agency|firm|brand|studio|business|platform|marketplace|app|podcast|website|service|provider|consultancy|contractor|dealer|dealership|manufacturer|distributor|supplier|wholesaler|retailer|store|shop|practice|clinic|school|academy|non-?profit|charity|foundation|organi[sz]ation|network|community|channel|magazine|publication|newsletter|saas|software|product|group|labs?|developer|publisher|leader|operating system)';
const STARTS = '(?:^|[.!?\\n]\\s*)';
/** "app|logo" → "(?:[Aa]pp|[Ll]ogo)": a word in a title is capitalised; the name after it must stay so. */
const anyCase = (list: string) => `(?:${list.split('|').map((w) => `[${w[0]!.toUpperCase()}${w[0]}]${w.slice(1)}`).join('|')})`;
/** Tools, platforms and sites in a job are nobody's company ("images for Amazon and Shopify"). */
const NOT_COMPANY = new Set(
  `shopify amazon google apple microsoft meta facebook instagram tiktok youtube linkedin twitter upwork fiverr wordpress woocommerce
  elementor squarespace wix webflow bubble base44 n8n zapier airtable notion figma canva adobe indesign photoshop illustrator hubspot
  salesforce highlevel gohighlevel stripe paypal quickbooks xero slack discord telegram whatsapp zoom udemy coursera openai chatgpt claude
  gemini cursor copilot ios android iphone ipad ipados macos watchos react next node python javascript typescript flutter firebase supabase vercel aws azure docker siteground
  godaddy etsy ebay walmart patreon kajabi teachable clickfunnels mailchimp klaviyo ahrefs semrush showit framer thinkific kartra gumroad
  bigcommerce magento squarespace weebly duda hostinger bluehost zoho odoo netsuite oracle sap monday clickup asana jira confluence pipedrive
  keap activecampaign convertkit beehiiv substack salla learnworlds skool cometchat retell vapi lovable replit flutterflow retool sanity
  contentful strapi weglot printful printify recurpay shipstation drupal joomla hedera ethereum solana bitcoin binance ecommerce e-commerce`.split(/\s+/),
);
/** Words that open or close a phrase about people or kinds of things, not one company's name ("for Small Business Owners"). */
const GENERIC_FIRST = new Set(
  `small local new large medium big modern custom simple professional multiple various existing international global senior junior lead
  full full-time part part-time remote freelance contract urgent long long-term short ongoing high premium saas b2b b2c mobile web online
  digital ecommerce e-commerce real usa us uk eu europe latam emea apac worldwide canada australia north south east west ai phase step
  valentine's valentine’s christmas`.split(/\s+/),
);
const GENERIC_LAST = new Set(
  `businesses owners startups companies clients customers users people students teams agencies brands stores shops sellers creators
  founders members developers designers professionals families kids parents beginners investors buyers launch`.split(/\s+/),
);
/** "Peak Eterna Shopify" → "Peak Eterna": tool names at the end are what the company uses. */
const withoutTools = (name: string) => {
  const list = name.split(/\s+/);
  while (list.length > 1 && (NOT_COMPANY.has(list.at(-1)!.toLowerCase()) || /^[&-]$/.test(list.at(-1)!))) list.pop();
  return list.join(' ');
};
/** "LaundryOS", "JoNorm", "RGPM": a single word written like a name, not like an ordinary word. */
const branded = (word: string) => /\p{Ll}\p{Lu}/u.test(word) || /^[\p{Lu}\d]{3,}$/u.test(word);

/**
 * How sure a rule is: `strict` reads a name the text gives outright; `loose` a phrase out of a sentence
 * (one word only when written like a brand); `heading` a heading's last words; `start` the very first
 * words of the description ("Pinwheel makes the first…": one plain word is fine there).
 */
type Sure = 'strict' | 'loose' | 'heading' | 'start';

/** A name a rule found that is no company: a tool, a common word, a kind of people. */
function companyOk(name: string, sure: Sure): boolean {
  const list = words(name);
  // "The Tech Tribe", "The Sales Coaching Institute": "The" opens a name of three words or more.
  const first = list[0] === 'the' && list.length >= 3 ? list[1]! : list[0]!;
  // "American Heiress": a people's name may open a company's of two words or more.
  if ((NOT_NAMES.has(first) && !(NATIONS.has(first) && list.length >= 2)) || NOT_COMPANY.has(first)) return false;
  if (list.length === 1 && GENERIC_FIRST.has(first)) return false;
  if (sure === 'strict' || sure === 'start') return true;
  if (GENERIC_FIRST.has(first) || GENERIC_LAST.has(list.at(-1)!)) return false;
  return sure === 'heading' || list.length >= 2 || branded(name);
}

/** Written just before a name that is someone else's: a tool, a reference, an example. */
const OTHERS_BEFORE = /\b(?:like|such as|similar to|e\.?g\.?|using|use|with|integrat\w*|from|via|on|into|versus|vs\.?|than|competitors?)\s*$/i;
/** Written just before a person introducing themself: "I'm Sarah Lee, a startup founder" names no company. */
const PERSON_BEFORE = /\b(?:I am|I['’]m|name is|this is|hi|hello|hey|dear|thanks|regards)[\s,]*$/i;
/** Kinds a person can be too ("John is a senior developer"): a company only with a name of two words or more. */
const PERSON_KIND = /(?:developer|publisher|leader|contractor|provider|consultancy)$/i;

type Rule = { re: RegExp; sure: Sure; check?: (match: RegExpMatchArray, text: string) => boolean };

/** "Company: …", "At Acme, we…": in order; the first that reads a good name wins. */
const COMPANY_SAID: Rule[] = [
  { re: /(?:^|\n)\s*(?:Company|Company name|Business name)\s*:\s*([^\n]{2,60})/i, sure: 'strict' },
  { re: new RegExp(`${STARTS}At ${COMPANY}, (?:we|our)(?![\\p{L}])`, 'u'), sure: 'strict' },
  { re: new RegExp(`${STARTS}(?:We are|We're|We’re) ${COMPANY}(?:,| [-–—]) (?:an?|the)(?![\\p{L}])`, 'u'), sure: 'strict' },
  // "We're usup.io, a software development agency" (2026-12-18): a name written as its site.
  { re: /(?:^|[.!?\n]\s*)(?:We are|We're|We’re) ([a-z0-9-]{3,}\.(?:io|ai|com|co|app|net|org)),/u, sure: 'strict' },
  // "Zenyorim is first and foremost a podcast", "Stedastra is a privacy-first platform". Only words like
  // "first and foremost" between "is" and "a": "Success is measured by the business…" is no company (12-18).
  {
    re: new RegExp(
      `${STARTS}${COMPANY} is (?:(?:\\p{Ll}+ly|first and foremost|now|also|still|truly|simply|primarily|mainly) )?(?:an?|the) ([^.\\n]{0,80}?)${KIND}(?![\\p{L}])`,
      'u',
    ),
    sure: 'strict',
    // "Community Talks is an example of a platform built with it" (12-18).
    check: (match) =>
      !/\b(?:example|like|similar|such|clone|copy|version|demo)\b/i.test(match[2] ?? '') &&
      (!PERSON_KIND.test(match[0]) || words(match[1] ?? '').length >= 2),
  },
  // "We are a Canadian B2B fintech infrastructure company (1554772 B.C. Ltd.)".
  { re: new RegExp(`(?:We are|We're|We’re|I run|I own) (?:an?|the) [^.\\n()]{0,80}?${KIND} \\(([\\p{Lu}\\d][^()\\n]{1,58})\\)`, 'u'), sure: 'strict' },
  // "owner of MVP Home Inspections LLC", "I'm the founder of LaundryOS", "CEO of The Sales Coaching Institute".
  {
    re: new RegExp(`(?:[Ff]ounder|[Cc]o-?[Ff]ounder|[Oo]wner|CEO|[Pp]resident|[Mm]anaging [Dd]irector)(?: (?:and|&) [\\p{L} -]{2,30}?)? of (?:the )?${COMPANY}`, 'u'),
    sure: 'strict',
  },
  // 12-18: "I run Fieldbook, a home services…", "I own Prime Clinical Staffing (PCS)", "I've run Heaton MOT & Services in Bolton".
  {
    re: new RegExp(`(?:^|[^\\p{L}])(?:I|We)(?:['’]ve| have)? (?:run|own|owned|founded|co-?founded|started|operate|manage)(?: and \\p{Ll}+)? ${COMPANY}(?=\\s*(?:[,.(:;!\\n]|$)| (?:in|at|from|based|for|since|with|and|—|–|-)\\b)`, 'u'),
    sure: 'start',
  },
  // 12-18: "I'm launching Limitless Being, a premium…", "We are building Acme (acme.com)".
  {
    re: new RegExp(`(?:I am|I['’]m|We are|We['’]re) (?:launching|building|starting|creating|growing|scaling|developing|running) ${COMPANY}(?=,| [-–—(])`, 'u'),
    sure: 'loose',
  },
  // 12-18: "on behalf of Tanzania Education Corporation", "accounts owned by Molecular Labs".
  { re: new RegExp(`\\bon behalf of (?:the )?${COMPANY}`, 'u'), sure: 'loose' },
  { re: new RegExp(`\\bowned (?:and (?:controlled|run|operated) )?by (?:the )?${COMPANY}`, 'u'), sure: 'loose' },
  // 12-18: "Our group is the San Diego Museum of Art Artists Guild.", "Our company is called Acme".
  {
    re: new RegExp(
      `\\b[Oo]ur (?:group|company|business|organi[sz]ation|firm|agency|studio|brand|nonprofit|charity|club|school|practice|store|shop|startup|company name|business name) is (?:called |named )?(?:the )?${COMPANY}`,
      'u',
    ),
    sure: 'strict',
  },
  // 12-18: "a small business called **P&S Bassi**".
  { re: new RegExp(`\\b(?:business|company|brand|store|shop|startup|agency|app|platform|studio|firm|organi[sz]ation|nonprofit) (?:called|named) ${COMPANY}`, 'u'), sure: 'strict' },
  // 12-18: "my existing streetwear store, Ghost Fashion, and…", "under my Sonrisa Studio domain".
  { re: new RegExp(`\\b[Mm]y (?:[\\p{Ll}-]+ ){0,3}(?:store|shop|brand|company|business|agency|startup|platform), ${COMPANY},`, 'u'), sure: 'loose' },
  { re: new RegExp(`\\b[Mm]y (?:own )?${COMPANY} (?:brand|domain|business|company)(?![\\p{L}])`, 'u'), sure: 'loose' },
  // "About Shoperator" over "Shoperator turns…".
  { re: new RegExp(`(?:^|\\n)\\s*About ${COMPANY}\\s*\\n+\\s*\\1(?![\\p{L}])`, 'u'), sure: 'strict' },
  // "our existing … services marketplace, PickPro UAE, and…".
  { re: new RegExp(`\\b[Oo]ur (?:[\\p{L}\\d-]+ ){0,6}${KIND}, ${COMPANY}(?=,| \\(| and\\b| [-–—]|\\.)`, 'u'), sure: 'strict' },
  // "app for Colombianos Londres,", "images for SOUR ENERGY products", "identity for Heavy Music Index (HMI)".
  {
    re: new RegExp(
      `\\b${anyCase('app|application|website|web app|site|platform|store|shop|brand|logo|identity|calendar|planner|images?|visuals?|graphics|content|videos?|newsletter|podcast|course|campaign|redesign')} for (?:the )?${COMPANY}(?=\\s*[,.;:(\\n]|(?<=\\.)|\\s+(?:products?|brand|team|website|app|and|is|in|on|to|which|that)\\b|\\s*$)`,
      'u',
    ),
    sure: 'loose',
  },
  // 12-18: an organization's name before its legal form: "THS Concepts Ltd is scanning…", "Meon Ltd supplies…",
  // "Lamison Morningside Group LLC (LMG)", "the Malik Mustapha Foundation's official website".
  {
    re: /(?<![\p{L}\d])((?:(?:\p{Lu}|\d[\d.&-]*\p{Lu})[\p{L}\d&.-]* |& ){1,6}(?:LLC|L\.L\.C\.?|Ltd\.?|Limited|Inc\.?|GmbH|Pty\.? Ltd\.?|Corp\.?|Corporation|PLC|LLP|Foundation|Institute|Association))(?![\p{L}])/u,
    sure: 'loose',
    check: (match, text) => !OTHERS_BEFORE.test(text.slice(Math.max(0, match.index! - 30), match.index)),
  },
  // "ModFX Media runs paid media…", "Machinery Hunters vende…", "Open Social (Enschede, the Netherlands) makes…".
  {
    re: new RegExp(
      `${STARTS}${COMPANY}(?: \\([^)\\n]{1,60}\\))? (?:sells|builds|develops|helps|provides|offers|turns|connects|runs|operates|makes|manufactures|distributes|designs|creates|delivers|serves|supplies|does|vende|ofrece|ayuda|fabrica|distribuye|desarrolla|construye)(?![\\p{L}])`,
      'u',
    ),
    sure: 'loose',
  },
  // "RGPM 誠徵…", "Acme Labs is hiring", "Eastridge Analytics is looking to connect…".
  { re: new RegExp(`${STARTS}${COMPANY} (?:is hiring|is looking|is seeking|is recruiting|seeks|誠徵|誠聘|招聘|招募)`, 'u'), sure: 'loose' },
  // 12-18: "IXS Coatings and GFX Solutions are equal opportunity employers".
  { re: new RegExp(`${COMPANY}(?: and ${COMPANY})? (?:is an?|are) equal opportunity employers?`, 'u'), sure: 'loose' },
  // A heading on the first lines only: "AI Software Developer — Pridola" (12-18: "Phase 1 — Valentine's Day Launch" further down is none).
  { re: new RegExp(`^(?:[^\\n]*\\n){0,2}[^\\S\\n]*[^\\n—–]{3,80}? [—–] ${COMPANY}[^\\S\\n]*(?=\\n|$)`, 'u'), sure: 'heading' },
  // 12-18: a signature's title line: "CEO | ZENTIQ Group Limited", "Founder | Nichols Talent Development".
  {
    re: new RegExp(
      `(?:^|\\n)\\s*(?:Founder|Co-?[Ff]ounder|CEO|CTO|COO|President|Owner|Director|Managing Director|Manager|Partner)(?: (?:&|and) \\p{Lu}\\p{L}+)?\\s*(?:\\||,|@|[-–—]| at) ${COMPANY}\\s*(?=\\n|$)`,
      'u',
    ),
    sure: 'loose',
  },
  // 12-18: "evaluate Salah Times, an Android app", "built by BBO, a creative agency": a name and what it is, anywhere.
  {
    re: new RegExp(`(?<![\\p{L}\\d])${COMPANY}, (?:an?|the) [^.\\n]{0,60}?${KIND}(?![\\p{L}])`, 'u'),
    sure: 'loose',
    check: (match, text) => {
      const before = text.slice(Math.max(0, match.index! - 30), match.index);
      return !OTHERS_BEFORE.test(before) && !PERSON_BEFORE.test(before) && (!PERSON_KIND.test(match[0]) || words(match[1] ?? '').length >= 2);
    },
  },
];

/** "About us", "Company description", "Who we are": the heading's first sentence names the company (12-18). */
const ABOUT_HEADING = /(?:^|\n)[^\S\n]*[#*]*[^\S\n]*(?:about (?:us|the company|our company)|company (?:description|overview|profile)|who we are)[^\S\n]*[:*]*[^\S\n]*\n+[^\S\n]*/gi;
const ABOUT_FIRST = new RegExp(`^${COMPANY}(?: \\([^)\\n]{1,60}\\))? (?:is|are|was|has|helps|builds|provides|offers|does|makes|sells|supplies|runs|operates|creates|develops|serves)(?![\\p{L}])`, 'u');

/** Sites many people share: a link to one names no client. */
const SHARED_SITE =
  /(?:^|\.)(?:upwork|google|goo|youtube|youtu|loom|linkedin|facebook|fb|instagram|twitter|x|tiktok|github|gitlab|figma|notion|dropbox|apple|microsoft|medium|reddit|wikipedia|amazon|etsy|ebay|airtable|calendly|typeform|trello|slack|discord|t|wa|bit|tinyurl|patreon|behance|dribbble|pinterest|vimeo|canva|miro|openai|chatgpt|myshopify|wixsite|wordpress|blogspot|webflow|vercel|netlify)\.[a-z.]{2,6}$/i;
const LINK =
  /\bhttps?:\/\/[^\s<>"')\]]+|\bwww\.[^\s<>"')\]]+|(?<![\w@./-])(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|ai|app|dev|tech|agency|studio|shop|store|us|uk|ca|au|de|fr|nl|eu)\b(?![@\w-])/gi;
const squash = (text: string) => String(text ?? '').normalize('NFKD').replace(/[^a-z0-9]/gi, '').toLowerCase();

/** "https://www.Acme.co.uk/x" → ["acme.co.uk", "acme"]; null when it is no client's own site. */
function linkDomain(link: string): [string, string] | null {
  const host = link.replace(/^https?:\/\//i, '').replace(/[/?#].*$/, '').replace(/[.,;:!?]+$/, '').toLowerCase().replace(/^www\./, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(host) || SHARED_SITE.test(host) || /^(?:asp\.net|socket\.io|node\.js)$/.test(host)) return null;
  const parts = host.split('.');
  const second = parts.length > 2 && /^(?:co|com|org|net|gov|ac)$/.test(parts.at(-2)!) ? 3 : 2;
  return [host, squash(parts.at(-second) ?? parts[0]!)];
}

/** The company written next to its own link: "Apps Built With AI (https://appsbuiltwithai.com/)", "Hey Eeze (heyeeze.com)". */
function companyByLink(text: string): string | null {
  for (const link of text.matchAll(LINK)) {
    const found = linkDomain(link[0]);
    if (!found || found[1].length < 4) continue;
    for (const line of text.split('\n')) {
      const list = line.split(/\s+/);
      for (let start = 0; start < list.length; start += 1) {
        for (let count = 1; count <= 6 && start + count <= list.length; count += 1) {
          const phrase = list.slice(start, start + count).join(' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
          if (/[/@]|\w\.\w/.test(phrase) || !/^\p{Lu}/u.test(phrase)) continue;
          if (squash(phrase) === found[1] && !NOT_COMPANY.has(words(phrase)[0]!)) return phrase;
        }
      }
    }
  }
  return null;
}

/** "Website: … Predictandwarn.ai": the client's own site written as a name, with capitals. */
function companyAsDomain(text: string): string | null {
  const match = text.match(/(?:^|\n)\s*(?:Our |My |Company )?(?:Web ?site|Company|URL)\s*:[^\n]*?(?<![\w@./-])(\p{Lu}[\p{L}\d-]*\.(?:ai|com|io|co|app|net|org))(?![\w.-])/iu);
  return match && /^\p{Lu}/u.test(match[1]!) && linkDomain(match[1]!) ? match[1]! : null;
}

/** "1554772 B.C. Ltd." keeps its dot; "Acme." at a sentence's end does not; "Creativ. House" stays whole (12-18). */
function tidyCompany(name: string): string {
  const text = clean(name)
    .replace(/(\p{L}{2,})\.\s(\p{L}+).*$/u, (whole, before: string, next: string) => (NOT_NAMES.has(next.toLowerCase()) ? `${before}.` : whole))
    .replace(/[,;:-]+$/, '');
  return /\b(?:Inc|Ltd|Co|Corp|Pty|L\.L\.C)\.$/i.test(text) ? text : text.replace(/\.+$/, '');
}

/**
 * The client's company, only where the job says it outright: "At Acme, we…", "Company: Acme", "Acme is
 * a … startup", "owner of Acme LLC", "Acme (acme.com)", "an app for Acme Studio,", "I run Acme, a…".
 */
export function companyFromDescription(description: string | null | undefined): string | null {
  const text = String(description ?? '').replace(/\*\*|__/g, '');
  if (!text.trim()) return null;
  for (const { re, sure, check } of COMPANY_SAID) {
    // A rule with a check looks at each place it matches ("from Acme Institute to Acme Institute LLC"); the rest at the first.
    const matches = check ? [...text.matchAll(new RegExp(re.source, `${re.flags}g`))] : [text.match(re)];
    for (const match of matches) {
      if (!match || (check && !check(match, text))) continue;
      const name = withoutTools(tidyCompany(match[1]!));
      // A phrase rule on the description's very first words: one plain word is a name there ("Pinwheel makes…").
      const how: Sure = sure === 'loose' && match.index === 0 ? 'start' : sure;
      if (name.length >= 2 && companyOk(name, how)) return name.slice(0, 60);
    }
  }
  for (const heading of text.matchAll(ABOUT_HEADING)) {
    const match = text.slice(heading.index + heading[0].length).match(ABOUT_FIRST);
    if (!match) continue;
    const name = withoutTools(tidyCompany(match[1]!));
    if (name.length >= 2 && companyOk(name, 'start')) return name.slice(0, 60);
  }
  return companyByLink(text) || companyAsDomain(text);
}

// ------------------------------------------------------------------ the poster's own name (the description)

const PERSON = "(\\p{Lu}\\p{Ll}{1,19}(?:[-'’]\\p{Lu}\\p{Ll}{1,19})?(?: \\p{Lu}\\p{Ll}{1,19}(?:-\\p{Lu}\\p{Ll}{1,19})?){0,2})";
const SIGN_OFF =
  /^(?:thanks|thank you|many thanks|thanks again|best|best regards|kind regards|warm regards|warmest regards|regards|cheers|sincerely|all the best|looking forward to [^\n]{0,40})[\s!,.]*$/i;
/** A signature's title line under the name: "Founder | Nichols Talent Development", "CEO, Acme" (12-18). */
const TITLE_LINE = /^(?:founder|co-?founder|ceo|cto|coo|cfo|president|owner|director|managing director|manager|head of [\p{L} ]+|partner|principal)\b/iu;
const POSTER_SAID = [
  new RegExp(`(?:[Mm]y name is|[Mm]y name['’]s) ${PERSON}`, 'u'),
  // 12-18: "I'm Otto Pohl, the company's communications partner".
  new RegExp(
    `${STARTS}(?:I am|I['’]m) ${PERSON}, (?:the |an? |our |your )?(?:[\\p{Ll}'’ -]{0,40} )?(?:owner|founder|co-founder|ceo|cto|coo|president|director|manager|partner|lead|head|officer|recruiter|coordinator)(?![\\p{L}])`,
    'u',
  ),
];

/**
 * Who posted the job, from the description: "my name is Nick Bawadi", the name signed under "Thanks!" /
 * "Warm regards," at its end, over a title line ("Stephan Nichols / Founder | …"), or after a dash
 * ("— Johnathan"). [] when it names nobody.
 */
export function namesFromDescription(description: string | null | undefined): string[] {
  const text = String(description ?? '').replace(/\*\*|__/g, '');
  const ok = (name: string | undefined): name is string => Boolean(name) && words(name!).every((word) => !NOT_NAMES.has(word) && !NOT_COMPANY.has(word));
  for (const re of POSTER_SAID) {
    const match = text.match(re);
    if (match && ok(match[1])) return [match[1]];
  }
  const lines = text.split('\n').map(clean).filter(Boolean).slice(-4);
  const nameLine = new RegExp(`^${PERSON}(?: \\p{Lu}\\.?)?[,.]?$`, 'u');
  const at = lines.findIndex((line) => SIGN_OFF.test(line));
  // "Eyal S.": a last name's initial, as Upwork writes names, is left off.
  const signed = at >= 0 ? (lines[at + 1] ?? '').match(nameLine) : null;
  if (signed && ok(signed[1])) return [signed[1]];
  for (let i = Math.max(0, lines.length - 3); i < lines.length - 1; i += 1) {
    const over = lines[i]!.match(nameLine);
    if (over && ok(over[1]) && TITLE_LINE.test(lines[i + 1]!)) return [over[1]];
  }
  const dashed = (lines.at(-1) ?? '').match(new RegExp(`^[—–-]\\s*${PERSON}[.!]?$`, 'u'));
  return dashed && ok(dashed[1]) ? [dashed[1]] : [];
}

// ------------------------------------------------------------------ the client of a job

/** What betaU sends romva about the client's texts (2.6.0+), and what an older betaU had worked out itself. */
export interface ClientTexts {
  title: string;
  description: string;
  /** Upwork's own company field (the page's data); "Individual" and sizes are no company. */
  upworkCompany?: string | null;
  /** The client's recent history as the page shows it, with the "To freelancer:" parts. */
  history?: string | null;
  /** The same from Upwork's own data (the Upwork API refresh): each job's review of the client, and its freelancer. */
  historyItems?: Array<{ review?: string | null; freelancer?: string | null }> | null;
  /** The history without the freelancers' parts (betaU 1.5.0+, for the AI): read when there is nothing better. */
  reviewsText?: string | null;
  /** What an older betaU read itself: kept when romva reads nobody. */
  names?: string[] | null;
}

export interface ClientRead {
  clientName: string | null;
  clientNames: string[];
  clientCompany: string | null;
}

/** The client's people (newest first, at most 3) and company, by the rules above. */
export function readClient(input: ClientTexts): ClientRead {
  const company = realCompany(input.upworkCompany, input.title) ?? companyFromDescription(input.description);
  let names: string[] = [];
  if (input.historyItems?.length) {
    const items = input.historyItems;
    names = namesFromReviews(items.map((item) => item.review ?? '').filter(Boolean), items.map((item) => item.freelancer));
  } else if (input.history) {
    names = namesFromHistory(input.history);
  } else if (input.names?.length) {
    // An older betaU read them with the freelancers' parts it saw; the AI's copy below has none.
    names = input.names.map((name) => name.trim()).filter(Boolean).slice(0, MAX_NAMES);
  } else if (input.reviewsText) {
    names = namesFromHistory(input.reviewsText);
  }
  const firstOf = (name: string) => name.toLowerCase().split(' ')[0]!;
  // "Working with Acme was great": the company, not a person.
  if (company) names = names.filter((name) => firstOf(name) !== firstOf(company));
  // Who signed this job ("my name is Nick Bawadi", "Thanks! Lee Cleveland") is the newest of the client's people.
  const posters = namesFromDescription(input.description).filter((name) => !company || firstOf(name) !== firstOf(company));
  if (posters.length) names = [...posters, ...names.filter((name) => !posters.some((poster) => firstOf(poster) === firstOf(name)))];
  names = [...new Set(names)].slice(0, MAX_NAMES);
  return { clientName: names[0] ?? null, clientNames: names, clientCompany: company ? company.slice(0, 100) : null };
}
