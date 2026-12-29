/**
 * Who the client is, read from a job's own text by rules, no AI (PLAN.md §3 B, 2026-12-18): their people
 * (from the freelancers' reviews of them, and the name signed in the description) and their company
 * (where the description says it outright). betaU (2.6.0+) only reads the page and sends the raw texts;
 * these rules stay on romva, so users never get them. Moved from betaU's `lib/upwork-parse.js` (2.5.0),
 * then improved from the study log of 2026-12-18 (70 cases) and of 2026-12-21 (151 cases: version 2 reads
 * the company from the client's own past job titles and from the freelancers' reviews too), and of 2026-12-23
 * (63 cases: version 3), and of 2026-12-29 (51 cases: version 4).
 *
 * `RULES_VERSION` goes up when the rules change: romva then reads old jobs again with them
 * (`client-reread.ts`), and the study log says which version missed a fact.
 */
import { historyTitles, isTechWord, NOT_SITE_NAME, plainWords, realCompany, TOOL_NAMES } from './contact-text.js';
import { notAName } from './not-a-name.js';

export const RULES_VERSION = 4;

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
/** A first name, or the initials people go by ("RJ was great to work with", 12-21). */
const NAME_RAW = '(?:\\p{Lu}\\p{Ll}{1,19}(?:-\\p{Lu}\\p{Ll}{1,19})?|(?:AJ|BJ|CJ|DJ|JB|JC|JD|JJ|JP|JR|KC|KJ|MJ|PJ|RJ|TJ|TC))(?![\\p{L}])';
const NAME = `(${NAME_RAW})`;
/** "Mr Clayton", "Dr. Ali", "Mrs, Stevie" (12-21): left off the name. */
const HONORIFIC = '(?:(?:Mr|Mrs|Ms|Miss|Dr)\\.?,? )?';
const ABOUT_A_PERSON =
  /client|person|people|boss|employer|manager|mentor|leader|partner|owner|founder|guys|genius|gem\b|delight|visionary|gentleman|lady|to work (?:with|for)|working with|professional|responsive|communicat|friendly|kind|patient|understanding|helpful|respectful|polite|supportive|attentive|generous|honest|punctual|pleasant|SOPs?\b|briefs?\b|instructions|requirements|expectations|organi[sz]ed|expertise|\b(?:he|she|his|her)\b/i;
/** Ways a review says it worked with someone: "working with", "work again with", "working on this project with" (12-21). */
const WORKED_WITH = '(?:[Ww]orking|[Ww]orked|[Ww]ork|[Cc]ollaborating|[Cc]ollaborated|[Cc]ollaborate)(?: \\p{Ll}+){0,3} (?:[Ww]ith|for)';
/** "experience with Ron", "conversation with Denys and Valentina" (12-21). */
const MET_WITH = '(?:[Ee]xperience|[Cc]onsult(?:ation)?|[Cc]onversation|[Cc]all|[Mm]eeting|[Cc]ollaboration) (?:working )?[Ww]ith';
/** One account, two people or more: "Jorge and Carlos are amazing mentors", "working with Cherie, Jessica and Cameron". */
const LIST = `((?:${NAME_RAW}, ){0,3}${NAME_RAW},? (?:and|&) ${NAME_RAW})`;
const NAMING_PAIR: Array<[RegExp, number]> = [
  [new RegExp(`${WORKED_WITH} ${LIST}`, 'gu'), 2],
  [new RegExp(`${MET_WITH} ${LIST}`, 'gu'), 2],
  [new RegExp(`(?:[Tt]hanks|[Tt]hank [Yy]ou)(?: so much| very much| a lot)?,? ${LIST}`, 'gu'), 2],
  [new RegExp(`(?:[Tt]hanks|[Tt]hank [Yy]ou) [^.!?,\\n]{1,60}, ${LIST}(?=\\s*(?:[.!,]|$))`, 'gmu'), 2],
  [new RegExp(`(?<![\\p{L}])To ${LIST}:`, 'gu'), 3],
  [new RegExp(`(?:[Rr]ecommend|[Rr]ecommended) (?:working with )?${LIST}`, 'gu'), 2],
  [new RegExp(`(?<![\\p{L}])${LIST} (?:are|were|have|provide|provided|gave|give|communicate|communicated)(?![\\p{L}])(?=([^.!?\\n]*))`, 'gu'), 1],
  [new RegExp(`(?:supported|guided|helped|appreciated|managed|led|mentored) by ${LIST}`, 'gu'), 1],
];
/** "Jorge" in "Jorge and Carlos": a name that belongs to a pair, not alone. */
const IN_PAIR_AFTER = /^\s*(?:and|&)\s+\p{Lu}\p{Ll}+(?!\p{L})/u;
const IN_PAIR_BEFORE = /\p{Lu}\p{Ll}+\s+(?:and|&)\s*$/u;
/** "Bare International", "Dovetail Developments", "Webi Innovation": a word that makes the name before it a company's (12-21). */
const COMPANY_TAIL =
  'Developments?|Innovations?|International|Labs?|Group|Media|Studios?|Solutions|Technolog(?:y|ies)|Tech|Digital|Agency|Health|Press|Academy|Collection|Consulting|Partners|Ventures|Capital|Systems|Software|Marketing|Designs|Photography|Immigration|Homes|Realty|Properties|Holdings|Enterprises|Industries|Foods?|Apparel|Company|Corp|Talent|Data|Services|Networks?|Global|Brands|Interactive|Productions?|Films|Records|Events|Logistics|Motors|Builders|Construction|Clinic|Dental|Legal|Insurance|Financial|Investments?|Energy|Retreats?|Cent(?:er|re)|Institute|Foundation|Association|Club|Boutique|Resorts?|Travel|Fitness|Wellness|Beauty|Kids|Games|Gaming|Analytics|Cloud|Security|Robotics|Pharma|Medical|Education|Learning|Hub|Works|LLC|Ltd|Inc|GmbH|Limited';
const BEFORE_COMPANY_TAIL = new RegExp(`^ (?:${COMPANY_TAIL})(?![\\p{L}])`, 'u');
/** Each way a review names the client, and how sure it makes us. `subject`: the name opens the phrase. */
const NAMING: Array<[RegExp, number, boolean?]> = [
  [new RegExp(`${WORKED_WITH} ${HONORIFIC}${NAME}`, 'gu'), 2],
  [new RegExp(`${MET_WITH} ${HONORIFIC}${NAME}`, 'gu'), 2],
  [new RegExp(`(?:[Tt]hanks|[Tt]hank [Yy]ou|Thnaks|[Tt]hanx|[Tt]hx)(?: so much| very much| a lot)?,? ${HONORIFIC}${NAME}`, 'gu'), 2],
  // "Thank you so much for the opportunity, Felipe."
  [new RegExp(`(?:[Tt]hanks|[Tt]hank [Yy]ou) [^.!?,\\n]{1,60}, ${HONORIFIC}${NAME}(?=\\s*(?:[.!,]|$))`, 'gmu'), 2],
  // 12-21: "Thanks for everything Jimmy, great boss", "Thank you so much for everything Rafiu I enjoyed…".
  [new RegExp(`(?:[Tt]hanks|[Tt]hank [Yy]ou)(?: so much| very much| a lot)? for (?:everything|all|your \\p{Ll}+|the \\p{Ll}+),? ${HONORIFIC}${NAME}`, 'gu'), 2],
  [new RegExp(`(?<![\\p{L}])To ${NAME}:`, 'gu'), 3],
  // 12-29: "It's great working with you Arlene. Love to…".
  [new RegExp(`${WORKED_WITH} you,? ${NAME}(?=\\s*(?:[.!,]|$))`, 'gmu'), 2],
  [new RegExp(`(?:[Rr]ecommend|[Rr]ecommended) (?:working with )?${HONORIFIC}${NAME}`, 'gu'), 2],
  // 12-23: "Tracy and her team were great", "Anthony and team were a pleasure to work with".
  [new RegExp(`(?<![\\p{L}])${NAME} and (?:her|his) (?:\\p{Ll}+ )?team(?![\\p{L}])`, 'gu'), 2, true],
  [new RegExp(`(?<![\\p{L}])${NAME} and (?:the |their )?[Tt]eam (?:is|are|was|were|have)(?![\\p{L}])(?=([^.!?\\n]*))`, 'gu'), 1, true],
  // 12-29: "Frederikke is Awesome", at the start of a line or after stars.
  [new RegExp(`(?:^|[.!?\\n⭐]\\s*)${NAME} (?:is|was) (?:so |very |really |truly |absolutely |simply |just )?(?:[Aa]wesome|[Aa]mazing|[Ww]onderful|[Ff]antastic)(?=\\s*(?:[.!⭐]|$))`, 'gmu'), 2, true],
  [new RegExp(`(?<![\\p{L}])${NAME} (?:is|was|has|provides?|provided|gave|gives|communicates|communicated)(?![\\p{L}])(?=([^.!?\\n]*))`, 'gu'), 1, true],
  // 12-21: "Mike knows his business inside out", "Frank likes quality": only a person does that.
  [new RegExp(`(?<![\\p{L}])${NAME} (?:knows|likes|wants|understands|cares|treats|paid|pays)(?![\\p{L}])`, 'gu'), 2, true],
  [new RegExp(`(?<![\\p{L}])${NAME}['’]s (?:communication|instructions|feedback|project|guidance|team)`, 'gu'), 1, true],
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
  const ok = (name: string) => !NOT_NAMES.has(name.toLowerCase()) && !NOT_COMPANY.has(name.toLowerCase()) && !notAName(name) && !isTechWord(name) && !others.has(name.toLowerCase());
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
    for (const [re, weight, subject] of NAMING) {
      for (const match of text.matchAll(re)) {
        const name = match[1]!;
        if (!ok(name)) continue;
        const at = match.index + (subject ? match[0].indexOf(name) : match[0].lastIndexOf(name));
        const after30 = text.slice(at + name.length, at + name.length + 30);
        if (IN_PAIR_AFTER.test(after30) || IN_PAIR_BEFORE.test(text.slice(Math.max(0, at - 30), at))) continue;
        // "Bare International", "Webi Innovation was a great client": a company's words, not a person (12-21).
        if (BEFORE_COMPANY_TAIL.test(after30) || (subject && /\p{Lu}[\p{L}'’-]*[^\S\n]$/u.test(text.slice(Math.max(0, at - 30), at).replace(/(?<!\p{L})(?:Hi|Hello|Dear)[^\S\n]$/u, '')))) continue;
        add(name, sureOf(match[2], weight), at);
      }
    }
    for (const [re, weight] of NAMING_PAIR) {
      for (const match of text.matchAll(re)) {
        const [whole, list, after] = match as unknown as [string, string, string | undefined];
        const names = list.split(/,\s*(?:(?:and|&)\s+)?|\s+(?:and|&)\s+/).filter(Boolean);
        if (!names.every(ok) || new Set(names.map((name) => name.toLowerCase())).size < names.length) continue;
        if (BEFORE_COMPANY_TAIL.test(text.slice(match.index + whole.length, match.index + whole.length + 30))) continue;
        const at = match.index + whole.indexOf(list);
        names.forEach((name, i) => add(name, sureOf(after, weight), at + i));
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
    .replace(/To freelancer:?[\s\S]*?(?=\n\s*[A-Z][a-z]{2} \d{4}[^\S\n]*(?:[-–]|\r?\n)|Billed:|\n\s*View more|$)/gi, '\n')
    .split(/\n\s*[A-Z][a-z]{2} \d{4}[^\S\n]*(?:[-–][^\n]*|(?=\n))|Billed:[^\n]*/);
  return namesFromReviews(reviews, freelancers);
}

/**
 * From the freelancers' reviews of the client as betaU writes them (2.3.1+, "Copy reviews"): "Freelancers’
 * reviews of the client (4)", then per job its title and dates, "From Maria N. · Rating 5 of 5" and the review.
 * Read when the history named nobody (12-21: some jobs have only these).
 */
export function namesFromFreelancerReviews(text: string | null | undefined): string[] {
  const lines = String(text ?? '').split('\n');
  const reviews: string[] = [];
  const freelancers: string[] = [];
  const from = /^\s*From (.+?)(?:\s+·\s+Rating\b.*)?\s*$/;
  lines.forEach((line, i) => {
    const said = from.exec(line);
    if (said) {
      freelancers.push(said[1]!);
      reviews.push('');
    } else if (reviews.length && !from.test(lines[i + 1] ?? '')) {
      reviews[reviews.length - 1] += `${line}\n`;
    }
  });
  return namesFromReviews(reviews.filter((review) => review.trim()), freelancers);
}

// ------------------------------------------------------------------ the company

/** One word of a company's name: "Acme", "2CM", "iSpeedToLead", "P&S", "Creativ.". */
const CO_WORD = "(?:\\p{Lu}|\\d[\\d.&-]*\\p{Lu}|\\p{Ll}(?=\\p{Lu}))[\\p{L}\\d&'’.-]*";
/** Its legal form, when written after it: "Trends & Technologies, Inc.", "Acme Pty Ltd". */
const LEGAL = '(?:,? (?:Inc|LLC|L\\.L\\.C|Ltd|Limited|Corp|Corporation|GmbH|Pty\\.? Ltd|\\(Pty\\.?\\) Ltd|\\(PTY\\) LTD|PLC|LLP|S\\.A|B\\.V|SARL|SAS|SRL)\\.?(?![\\p{L}]))?';
/** "San Diego Museum of Art Artists Guild", "The Halo Collection by Hurmuses", "Dance 2.0" (12-21): short words and numbers may join it. */
const COMPANY = `(${CO_WORD}(?: (?:(?:of|for|by|de|la|del|du|von|van) )?(?:${CO_WORD}|&|\\d+(?:\\.\\d+)?(?![\\p{L}\\d]))){0,6}${LEGAL})`;
/** What a company is: "Stedastra is a privacy-first platform", "WattStar Electric is a … contractor". */
const KIND =
  '(?:company|start-?up|agency|firm|brand|label|studio|business|platform|marketplace|app|podcast|website|service|provider|brokerage|facility|law firm|consultancy|contractor|dealer|dealership|manufacturer|distributor|supplier|wholesaler|retailer|store|shop|practice|clinic|school|academy|club|restaurant|hotel|salon|gym|retreat|cent(?:er|re)|non-?profit|charity|foundation|organi[sz]ation|network|community|channel|magazine|publication|newsletter|saas|software|product|tool|group|labs?|developer|publisher|leader|operating system|application|wearable|bracelet|AI (?:coach|assistant|agent|companion))';
/** What stands between "is a" and the kind: "U.S. manufacturer" goes over its dots (12-23). */
const UP_TO_KIND = '((?:\\bU\\.[SK]\\.|[^.\\n]){0,80}?)';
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
  contentful strapi ${[...TOOL_NAMES].join(' ')} weglot printful printify recurpay shipstation drupal joomla autocad ringcentral unifi ibm mckinsey deloitte dhl fedex ups nfl nba fiba pubg fortnite minecraft hedera ethereum solana bitcoin binance ecommerce e-commerce`.split(/\s+/),
);
/** Words that open or close a phrase about people or kinds of things, not one company's name ("for Small Business Owners"). */
const GENERIC_FIRST = new Set(
  `small local new large medium big modern custom simple professional multiple various existing international global senior junior lead
  full full-time part part-time remote freelance contract urgent long long-term short ongoing high premium saas b2b b2c mobile web online
  digital ecommerce e-commerce real usa us uk eu europe latam emea apac worldwide canada australia north south east west ai phase step
  valentine's valentine’s christmas website web app logo landing seo video graphic social engineering fashion make limited jobtread`.split(/\s+/),
);
/** 12-21: a heading's task ("— Carrier Audit & Client Billing Pilot", "GorillaDesk Support & Operations") and kinds of people. */
const GENERIC_LAST = new Set(
  `businesses owners startups companies clients customers users people students teams agencies brands stores shops sellers creators
  founders members developers designers professionals families kids parents beginners investors buyers launch coaches agents therapists
  doctors lawyers restaurants contractors realtors nonprofits schools churches athletes artists musicians authors writers ads campaigns
  listings videos posts content pilot troubleshooting setup operations support scoping posting replacement automation integration
  redesign migration audit`.split(/\s+/),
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

/** 12-23: "Meta Power Solutions": a tool's name may open a company's of three words, said outright. */
const OWN_NAME_END = /^\S+ \S+(?: \S+)* (?:Solutions|Group|Studios?|Labs|Agency|Holdings|Industries|Consulting|Partners)$/;
/** "IC" (12-23, a real estate platform's post): two letters are a short form far more often than a company. */
const TWO_LETTERS = /^[a-z\d][.&]?[a-z\d]\.?$/i;
/** A name a rule found that is no company: a tool, a common word, a kind of people. */
function companyOk(name: string, sure: Sure): boolean {
  // "CAD", "Individual": the next rule is tried.
  if (!realCompany(name) || TWO_LETTERS.test(name)) return false;
  const list = words(name);
  // "The Tech Tribe", "The Sales Coaching Institute": "The" opens a name of three words or more.
  const first = list[0] === 'the' && list.length >= 3 ? list[1]! : list[0]!;
  // 12-29: "MS Engineering LLC": initials, not "Ms", when its legal form is written.
  const initials = /^(?:MS|MR|DR) \S.* (?:Inc|LLC|Ltd|Limited|Corp|GmbH|PLC|LLP)\.?$/.test(name);
  // "American Heiress": a people's name may open a company's of two words or more.
  if ((NOT_NAMES.has(first) && !initials && !(NATIONS.has(first) && list.length >= 2)) || (NOT_COMPANY.has(first) && !(sure === 'strict' && OWN_NAME_END.test(name)))) return false;
  if (list.length === 1 && GENERIC_FIRST.has(first)) return false;
  if (sure === 'strict' || sure === 'start') return true;
  if (GENERIC_FIRST.has(first) || GENERIC_LAST.has(list.at(-1)!)) return false;
  // 12-29: "App — Gaming & Esports", "Trades & Home Services": a field, after a dash or in a phrase.
  if (list.length >= 2 && plainWords(name)) return false;
  return sure === 'heading' || list.length >= 2 || branded(name);
}

/** Written just before a name that is someone else's: a tool, a reference, an example. */
const OTHERS_BEFORE = /\b(?:like|such as|similar to|e\.?g\.?|using|use|with|integrat\w*|from|via|on|into|versus|vs\.?|than|competitors?)\s*$/i;
/** Written just before a person introducing themself: "I'm Sarah Lee, a startup founder" names no company. */
const PERSON_BEFORE = /\b(?:I am|I['’]m|name is|this is|hi|hello|hey|dear|thanks|regards)[\s,]*$/i;
/** Kinds a person can be too ("John is a senior developer"): a company only with a name of two words or more. */
const PERSON_KIND = /(?:developer|publisher|leader|contractor|provider|consultancy)$/i;

type Rule = { re: RegExp; sure: Sure; check?: (match: RegExpMatchArray, text: string) => boolean; tidy?: (name: string) => string };

/** "Hook Tech.io" → "Hook Tech": a name written as its site. */
const withoutTld = (name: string) => name.replace(/\.(?:io|ai|app|com|co|so|net|org)$/i, '');

/** "Company: …", "At Acme, we…": in order; the first that reads a good name wins. */
const COMPANY_SAID: Rule[] = [
  {
    re: /(?:^|\n)\s*(?:Company|Company name|Business name)\s*:\s*([^\n]{2,60})/i,
    sure: 'strict',
    // 12-21: "AMS Builders LLC / AMS Restoration Services", "FARES LLC (modest fashion, Shopify)", "Red Planet … LLC, Abu Dhabi, UAE".
    tidy: (name) =>
      name
        .split(/\s+[/|]\s+/)[0]!
        .replace(/\s*\([^)]*\)\s*$/, '')
        .replace(/^(.*?\b(?:LLC|Ltd\.?|Limited|Inc\.?|GmbH|Corp\.?|PLC|LLP|SARL)),.*$/i, '$1'),
  },
  { re: new RegExp(`${STARTS}At ${COMPANY}, (?:we|our)(?![\\p{L}])`, 'u'), sure: 'strict' },
  // 12-29: "At Advancer we manage brands on Amazon": without the comma, a brand, two words, or a name written again.
  // Not "At Night we…".
  {
    re: new RegExp(`${STARTS}At ${COMPANY} (?:we|our)(?![\\p{L}])`, 'u'),
    sure: 'loose',
    check: (match, text) => /\s/.test(match[1]!) || branded(match[1]!) || writtenAgain(text, match[1]!),
  },
  // 12-29: "I’m relaunching Confident Credit Repair and looking for".
  { re: new RegExp(`(?:I['’]m|I am|[Ww]e['’]re|[Ww]e are) (?:relaunching|rebranding) ${COMPANY}(?=\\s*[.,(]| and\\b| as\\b| with\\b|\\s*$)`, 'u'), sure: 'loose' },
  // 12-29: "infrastructure services in support of Interlace Health's Azure-based software platform".
  { re: new RegExp(`\\b(?:in support of|on behalf of) (${CO_WORD.replace("'’", '')}(?: ${CO_WORD.replace("'’", '')}){1,4})['’]s(?![\\p{L}])`, 'u'), sure: 'loose', check: (match) => !/\b(?:day|week|month|year)$/i.test(match[1]!) },
  // 12-29: "ACE Cars trades brand-new luxury cars": the description's very first words only. (Not "uses": "Customer Success uses HubSpot".)
  {
    re: new RegExp(`^\\s*${COMPANY} (?:trades|imports|exports|rents|installs|repairs|publishes)(?![\\p{L}])`, 'u'),
    sure: 'loose',
    check: (match) => words(match[1]!).length >= 2 && !NOT_SITE_NAME.test(match[1]!) && !/\b(?:app|application|portal|site|website|system|tool|platform|dashboard|users?|customers?|team|store|bot|agent|backend|frontend|software|server|service|workflow|process)s?$/i.test(match[1]!),
  },
  // 12-21: "my company Hook Tech for digital advertising", "a public Shopify App under my company High Horse LLC".
  { re: new RegExp(`\\b[Mm]y (?:own )?(?:company|business|firm|agency|startup)(?: called| named|,)? ${COMPANY}`, 'u'), sure: 'strict' },
  { re: new RegExp(`${STARTS}(?:We are|We're|We’re) ${COMPANY}(?:,| [-–—]) (?:an?|the)(?![\\p{L}])`, 'u'), sure: 'strict' },
  // 12-21: "We’re OOH lala Media, a small out-of-home ad agency": a name with a small word in it, said with its kind.
  {
    re: new RegExp(`${STARTS}(?:We are|We're|We’re) (\\p{Lu}[\\p{L}\\d&'’.-]*(?: [\\p{L}\\d&'’.-]+){1,4}?)(?:,| [-–—]) (?:an?|the) [^.\\n]{0,60}?${KIND}(?![\\p{L}])`, 'u'),
    sure: 'strict',
    check: (match) => /^\p{Lu}/u.test(match[1]!.split(' ').at(-1)!),
  },
  // "We're usup.io, a software development agency" (2026-12-18): a name written as its site.
  { re: /(?:^|[.!?\n]\s*)(?:We are|We're|We’re) ([a-z0-9-]{3,}\.(?:io|ai|com|co|app|net|org)),/u, sure: 'strict' },
  // 12-21: "inside our app Chromoly.io", "Investofarms.com is our website", "Missionlabs.so" alone on the first line.
  { re: /\b[Oo]ur (?:own |new )?(?:app|platform|product|tool|software|web ?site|site|store|brand|company|startup) (\p{Lu}[\p{L}\d-]{2,}\.(?:io|ai|app|com|co|so|net|org))(?![\w-]|\.\w)/u, sure: 'strict', tidy: withoutTld },
  // 12-21: "We're Book the Crew. We fill contractors' calendars…": a name of two words or more, said alone.
  {
    re: new RegExp(`${STARTS}(?:We are|We're|We’re) (${CO_WORD}(?: (?:the|of|for|and|&|${CO_WORD})){1,4})\\.(?=\\s|$)`, 'u'),
    sure: 'loose',
    check: (match) => /^\p{Lu}/u.test(match[1]!.split(' ').at(-1)!) && !/ing\b/i.test(match[1]!),
  },
  // 12-21: "while keeping GlobalXV branding intact".
  { re: new RegExp(`\\b(?:our|keeping|keep|maintain|maintaining) ${COMPANY} brand(?:ing)?\\b`, 'u'), sure: 'loose' },
  { re: /(?:^|[.!?\n]\s*)(\p{Lu}[\p{L}\d-]{2,}\.(?:io|ai|app|com|co|so|net|org)) is our (?:web ?site|site|company|app|platform|store|brand)\b/u, sure: 'strict', tidy: withoutTld },
  { re: /^\s*(\p{Lu}[\p{L}\d-]{2,}\.(?:io|ai|app|com|co|so|net|org))[^\S\n]*\n/u, sure: 'strict', tidy: withoutTld },
  // "Zenyorim is first and foremost a podcast", "Stedastra is a privacy-first platform". Only words like
  // "first and foremost" between "is" and "a": "Success is measured by the business…" is no company (12-18).
  // 12-21: "Pacific Health Group (PHG) is a rapidly growing healthcare organization".
  {
    re: new RegExp(
      `${STARTS}${COMPANY}(?: \\([^)\\n]{1,40}\\))? is (?:(?:\\p{Ll}+ly|first and foremost|now|also|still|truly|simply|primarily|mainly) )?(?:an?|the) ${UP_TO_KIND}${KIND}(?![\\p{L}])`,
      'u',
    ),
    sure: 'strict',
    // "Community Talks is an example of a platform built with it" (12-18).
    check: (match) =>
      !/\b(?:example|like|similar|such|clone|copy|version|demo)\b/i.test(match[2] ?? '') &&
      (!PERSON_KIND.test(match[0]) || words(match[1] ?? '').length >= 2),
  },
  // 12-23: "WHO WE ARE\n\nDVISIONMEDIA - a Danish e-commerce growth agency".
  {
    re: new RegExp(`(?:^|\\n)[^\\S\\n]*${COMPANY} [-–—] (?:an?|the) ${UP_TO_KIND}${KIND}(?![\\p{L}])`, 'u'),
    sure: 'loose',
    // Not "Backend - a Node application", "Job Summary - the company sells…".
    check: (match) =>
      !PERSON_KIND.test(match[0]) && !NOT_SITE_NAME.test(match[1]!) && (/\s/.test(match[1]!) ? !plainWords(match[1]!) : branded(match[1]!)),
  },
  // 12-23: "We from MOED Pizza Ovens are looking for".
  { re: new RegExp(`${STARTS}We (?:from|at) ${COMPANY},? (?:are|have|need|want)(?![\\p{L}])`, 'u'), sure: 'strict' },
  // 12-23: "Grassfed (grsfd.ai) runs…": a name, its site in brackets, and what it does.
  {
    re: new RegExp(`${STARTS}${COMPANY} \\((?:https?:\\/\\/)?(?:www\\.)?[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.[a-z]{2,}\\/?\\) \\p{Ll}+s(?![\\p{L}])`, 'u'),
    sure: 'strict',
    check: (match) => !NOT_SITE_NAME.test(match[1]!),
  },
  // 12-21: "I'm Amer from IMPROVE FOR GLASS AND FACADE WORKS." (one plain word may be a place: "I'm Sarah from London").
  { re: new RegExp(`(?:I am|I['’]m|This is|[Mm]y name is) ${'\\p{Lu}\\p{Ll}+(?: \\p{Lu}\\p{Ll}+)?'} (?:from|at|with) (?:the )?${COMPANY}`, 'u'), sure: 'loose' },
  // 12-21: "releasing music under the name BASSMONGER".
  { re: new RegExp(`\\bunder the (?:name|brand|label|banner) ["“]?${COMPANY}`, 'u'), sure: 'strict' },
  // "We are a Canadian B2B fintech infrastructure company (1554772 B.C. Ltd.)".
  { re: new RegExp(`(?:We are|We're|We’re|I run|I own) (?:an?|the) [^.\\n()]{0,80}?${KIND} \\(([\\p{Lu}\\d][^()\\n]{1,58})\\)`, 'u'), sure: 'strict' },
  // "owner of MVP Home Inspections LLC", "I'm the founder of LaundryOS", "CEO of The Sales Coaching Institute".
  {
    // 12-21: "I’m the host of Malaga Podcast".
    re: new RegExp(`(?:[Ff]ounder|[Cc]o-?[Ff]ounder|[Oo]wner|CEO|[Pp]resident|[Mm]anaging [Dd]irector|[Hh]ost|[Cc]reator)(?: (?:and|&) [\\p{L} -]{2,30}?)? of (?:the )?${COMPANY}`, 'u'),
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
  { re: new RegExp(`\\b[Oo]n behalf of (?:the )?${COMPANY}`, 'u'), sure: 'loose' },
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
  // 12-21: "my police bodycam channel, Coffee Cam Patrol."
  {
    re: new RegExp(
      `\\b[Mm]y (?:[\\p{Ll}-]+ ){0,3}(?:store|shop|brand|label|company|business|agency|startup|platform|channel|podcast|studio|practice|clinic|salon|restaurant), ${COMPANY}(?=,|\\.(?:\\s|$)|\\s+(?:and|which|that|where)\\b|\\s*$)`,
      'u',
    ),
    sure: 'loose',
  },
  { re: new RegExp(`\\b[Mm]y (?:own )?${COMPANY} (?:brand|domain|business|company)(?![\\p{L}])`, 'u'), sure: 'loose' },
  // "About Shoperator" over "Shoperator turns…".
  { re: new RegExp(`(?:^|\\n)\\s*About ${COMPANY}\\s*\\n+\\s*\\1(?![\\p{L}])`, 'u'), sure: 'strict' },
  // "our existing … services marketplace, PickPro UAE, and…".
  // 12-23: "our upcoming automotive brand, Form/One."
  { re: new RegExp(`\\b[Oo]ur (?:[\\p{L}\\d-]+ ){0,6}(?:brand|company|startup|label|store|shop), (\\p{Lu}\\p{Ll}+\\/\\p{Lu}\\p{Ll}+)(?=[,.]|\\s|$)`, 'u'), sure: 'strict' },
  { re: new RegExp(`\\b[Oo]ur (?:[\\p{L}\\d-]+ ){0,6}${KIND}, ${COMPANY}(?=,| \\(| and\\b| [-–—]|\\.)`, 'u'), sure: 'strict' },
  // 12-23: "my existing WordPress site for Natural Journey to Health, a natural health and wellness business".
  { re: new RegExp(`\\b(?:site|website|store|app|brand|logo) for (?:the )?(${CO_WORD}(?: ${CO_WORD}){0,3} to ${CO_WORD}(?: ${CO_WORD}){0,2})(?=, (?:an?|the|our|my) )`, 'u'), sure: 'loose' },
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
    // 12-21: "ATUM SARL (Abidjan…) is preparing a bid", "ABRAHAM MARBLE TRADES (PTY) LTD".
    re: /(?<![\p{L}\d])((?:(?:\p{Lu}|\d[\d.&-]*\p{Lu})[\p{L}\d&.-]* |& ){1,6}(?:LLC|L\.L\.C\.?|Ltd\.?|Limited|Inc\.?|GmbH|Pty\.? Ltd\.?|\(Pty\.?\) Ltd\.?|\(PTY\) LTD|Corp\.?|Corporation|PLC|LLP|SARL|SAS|SRL|Foundation|Institute|Association))(?![\p{L}])/u,
    sure: 'loose',
    check: (match, text) => !OTHERS_BEFORE.test(text.slice(Math.max(0, match.index! - 30), match.index)),
  },
  // "ModFX Media runs paid media…", "Machinery Hunters vende…", "Open Social (Enschede, the Netherlands) makes…".
  {
    re: new RegExp(
      `${STARTS}${COMPANY}(?: \\([^)\\n]{1,60}\\))? (?:sells|builds|develops|helps|provides|offers|turns|connects|runs|operates|makes|manufactures|distributes|designs|creates|delivers|serves|supplies|supports|specializes|specialises|does|sets up|automates|empowers|enables|vende|ofrece|ayuda|fabrica|distribuye|desarrolla|construye)(?![\\p{L}])`,
      'u',
    ),
    sure: 'loose',
  },
  // "RGPM 誠徵…", "Acme Labs is hiring", "Eastridge Analytics is looking to connect…".
  // 12-21: "Dance 2.0 is looking for", "Optivize Technology is expanding", "Brand Elevate needs / is evaluating", "ATUM SARL (Abidjan) is preparing".
  {
    re: new RegExp(
      `${STARTS}${COMPANY}(?: \\([^)\\n]{1,60}\\))? (?:(?:is|are) (?:hiring|looking|seeking|recruiting|expanding|launching|preparing|building|growing|evaluating|developing|searching|planning)|seeks|needs|誠徵|誠聘|招聘|招募)(?![\\p{L}])`,
      'u',
    ),
    sure: 'loose',
  },
  // 12-21: "looking for a … B2B Closer & Operations Specialist for Vantage Billing."
  {
    re: new RegExp(`\\b(?:looking for|seeking|hiring|need|needs) (?:an?|the|one|two|several|multiple) [^.\\n]{3,80}? (?:for|at|to join) (?:the )?${COMPANY}(?=\\s*[.,;!]|\\s*$)`, 'u'),
    sure: 'loose',
  },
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
  // 12-21: signed on the last line with the people: "PY Vision – Peter & Yasmin".
  { re: new RegExp(`(?:^|\\n)[^\\S\\n]*${COMPANY} [—–-] \\p{Lu}\\p{Ll}+ (?:&|and) \\p{Lu}\\p{Ll}+[^\\S\\n]*$`, 'u'), sure: 'loose' },
  // 12-18: "evaluate Salah Times, an Android app", "built by BBO, a creative agency": a name and what it is, anywhere.
  // 12-21: "for Romain Marketing, my SEO and AI Search consulting business".
  {
    re: new RegExp(`(?<![\\p{L}\\d])${COMPANY}, (?:an?|the|my|our) [^.\\n]{0,60}?${KIND}(?![\\p{L}])`, 'u'),
    sure: 'loose',
    check: (match, text) => {
      const before = text.slice(Math.max(0, match.index! - 30), match.index);
      return !OTHERS_BEFORE.test(before) && !PERSON_BEFORE.test(before) && (!PERSON_KIND.test(match[0]) || words(match[1] ?? '').length >= 2);
    },
  },
];

/** "About us", "Company description", "Who we are": the heading's first sentence names the company (12-18). */
const ABOUT_HEADING = /(?:^|\n)[^\S\n]*[#*]*[^\S\n]*(?:about (?:us|the company|our company)|company (?:description|overview|profile)|who we are)[^\S\n]*[:*]*[^\S\n]*\n+[^\S\n]*/gi;
const ABOUT_FIRST = new RegExp(
  `^${COMPANY}(?: \\([^)\\n]{1,60}\\))? (?:is|are|was|has|helps|builds|provides|offers|does|makes|sells|supplies|supports|specializes|specialises|connects|partners|empowers|enables|focuses|works|runs|operates|creates|develops|serves)(?![\\p{L}])`,
  'u',
);

/** Sites many people share: a link to one names no client. */
const SHARED_SITE =
  /(?:^|\.)(?:upwork|google|goo|youtube|youtu|loom|linkedin|facebook|fb|instagram|twitter|x|tiktok|github|gitlab|figma|notion|dropbox|apple|microsoft|medium|reddit|wikipedia|amazon|etsy|ebay|airtable|calendly|typeform|trello|slack|discord|t|wa|bit|tinyurl|patreon|behance|dribbble|pinterest|vimeo|canva|miro|openai|chatgpt|myshopify|wixsite|wordpress|blogspot|webflow|vercel|netlify)\.[a-z.]{2,6}$/i;
const LINK =
  /\bhttps?:\/\/[^\s<>"')\]]+|\bwww\.[^\s<>"')\]]+|(?<![\w@/-])(?<!\S\.)(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|ai|app|dev|tech|agency|studio|shop|store|us|uk|ca|au|de|fr|nl|eu)\b(?![@\w-])/gi;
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
          if (/[/@]|\w\.\w|\s[-–—|]\s/.test(phrase) || !/^\p{Lu}/u.test(phrase)) continue;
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

/** One word, written with its capital at least twice in the text and never in small letters: a name, not an ordinary word ("Need", "Appointment"). */
function writtenAgain(text: string, name: string): boolean {
  if (/\s/.test(name) || name.length < 4 || name === name.toLowerCase()) return false;
  const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![\\p{L}\\d])${escape(name)}(?![\\p{L}\\d])`, 'gu');
  // Its site ("ortholink.com") is no ordinary word.
  const small = new RegExp(`(?<![\\p{L}\\d./@-])${escape(name.toLowerCase())}(?![\\p{L}\\d]|\\.[a-z])`, 'u');
  return (text.match(re) ?? []).length >= 2 && !small.test(text);
}

/**
 * The client's company, only where the job says it outright: "At Acme, we…", "Company: Acme", "Acme is
 * a … startup", "owner of Acme LLC", "Acme (acme.com)", "an app for Acme Studio,", "I run Acme, a…".
 */
export function companyFromDescription(description: string | null | undefined): string | null {
  const text = String(description ?? '').replace(/\*\*|__/g, '');
  if (!text.trim()) return null;
  for (const { re, sure, check, tidy } of COMPANY_SAID) {
    // A rule with a check looks at each place it matches ("from Acme Institute to Acme Institute LLC"); the rest at the first.
    const matches = check ? [...text.matchAll(new RegExp(re.source, `${re.flags}g`))] : [text.match(re)];
    for (const match of matches) {
      if (!match || (check && !check(match, text))) continue;
      const said = withoutTools(tidyCompany(tidy ? tidy(match[1]!) : match[1]!));
      // 12-23: "redesign BlueBerryMarketing.co, our …": the name without its ending.
      const name = /^\p{Lu}[\p{L}\d-]+\.(?:com|co|net|org)$/u.test(said) ? withoutTld(said) : said;
      // A phrase rule on the description's very first words: one plain word is a name there ("Pinwheel makes…").
      // 12-21: so is one the description writes again and again ("Ortholink connects families…").
      const how: Sure = sure === 'loose' && (match.index === 0 || writtenAgain(text, name)) ? 'start' : sure;
      if (name.length >= 2 && companyOk(name, how)) return name.slice(0, 60);
    }
  }
  for (const heading of text.matchAll(ABOUT_HEADING)) {
    const match = text.slice(heading.index + heading[0].length).match(ABOUT_FIRST);
    if (!match) continue;
    const name = withoutTools(tidyCompany(match[1]!));
    if (name.length >= 2 && companyOk(name, 'start')) return name.slice(0, 60);
  }
  return companyByLink(text) || signedCompany(text) || companyAsDomain(text);
}

/** 12-29: signed with the company alone, after a whole sentence: "…communicate clearly.\n\nEverydayFavourites Group." */
function signedCompany(text: string): string | null {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const last = lines.at(-1) ?? '';
  if (lines.length < 2 || !/[.!?]$/.test(lines.at(-2)!)) return null;
  const match = last.match(new RegExp(`^${COMPANY}\\.?$`, 'u'));
  const name = match ? tidyCompany(match[1]!) : '';
  return words(name).length >= 2 && /\s(?:Group|Studios?|Agency|Holdings|Ventures|Labs|LLC|Ltd|Inc|GmbH|Limited|Corp)\.?$/.test(name) && surelyCompany(name, 'strong') ? name : null;
}

// ------------------------------------------------------------------ the company in the client's history (12-21)

/** A name ending in a word that makes it a company's: "Ultimate Body Press", "Towards Eternity International". */
const ENDS_LIKE_COMPANY = new RegExp(`(?:^|\\s)(?:${COMPANY_TAIL})\\.?$`, 'u');
const LEGAL_END = /(?:^|\s)(?:Inc|LLC|Ltd|Limited|Corp|GmbH|PLC|LLP|SARL|SRL|B\.?V)\.?$/i;
/** Words that end a past job's title and name no one: "(Remote)", "- Part Time", "for Website". */
const TITLE_GENERIC = new Set(
  `remote urgent ongoing contract freelance long-term short-term part-time full-time fixed hourly website web app logo design project
  brand store shop startup business company channel platform page site course book podcast campaign ads seo marketing video videos
  content support help expert specialist developer designer writer editor assistant phase update updates email product data cloud
  affiliate influencer lead leads sales ui ux ml crm photo customer virtual executive personal admin administrative bookkeeping
  accounting tax research translation transcription voice voiceover 3d`.split(/\s+/),
);

/** Ordinary words people write in capitals in a title ("MUST SPEAK SPANISH", "HIRING"). */
const SHOUTED = new Set(
  `about access administration agent application applications apply architecture available background benefits budget build building buyer
  chat change check competencies complete concept confidentiality consultant conversion create criteria damage deadline deliverables
  design details developer document documentation doing easy editor editing engagement english exclusive expert facade facts first fixed
  forms french funnel garage german glass hardware hiring hourly house immediate immediately important improve incident include included
  initial interview items italian learn level looking maintenance marble matters message monitoring month monthly native needed notifications
  number online optional other overview owner ownership packaging permanent phase please position private programme project proof proposed
  quick quickly ready repairs reply reporting required requirements respond responsibilities review routing sales second senior simple
  skills spanish speak speaker spoken start structure supplier supply support system systems technology these third through timing tools
  trades training trial updated urgent urgently vision wanted website weekly where which works world write writer writing year`.split(/\s+/),
);
/**
 * A single word of a title or a review written like a name: "LaundryOS", or 5 capitals and more ("SMEDTEC").
 * Shorter capitals are a term nearly every time ("CCTV", "SMS", "VAT": 12-22, 277 phrases of real posts tried).
 */
const nameLike = (word: string) => (/\p{Ll}/u.test(word) ? branded(word) : /^[\p{Lu}\d]{5,}$/u.test(word) && !SHOUTED.has(word.toLowerCase()) && !notAName(word));

/** A name out of a past job's title or a review that surely is a company: a legal form, a company word, or a brand. */
function surelyCompany(name: string, sure: 'strong' | 'team'): boolean {
  const list = words(name);
  if (!companyOk(name, 'loose') && !(sure === 'team' && list.length === 1 && companyOk(name, 'strict'))) return false;
  if (TITLE_GENERIC.has(list.at(-1)!) || TITLE_GENERIC.has(list[0]!) || plainWords(name)) return false;
  // 12-23: "Test 24 Browser-Based Games", "Post-Promotion Recap Development", "Complete Turnkey Software Package": the task.
  if (/^(?:test|testing|complete|turnkey|post-\p{L}+|pre-\p{L}+)$/u.test(list[0]!) || /-based\b/i.test(name) || /^(?:package|development)$/.test(list.at(-1)!)) return false;
  // 12-29: "the Studio Belize Shopify store".
  if (list.length >= 2 && /^(?:studio|atelier|maison)$/.test(list[0]!)) return true;
  if (LEGAL_END.test(name) || (list.length >= 2 && ENDS_LIKE_COMPANY.test(name)) || (list.length === 1 && nameLike(name))) return true;
  return sure === 'team';
}

/** "ManyChat Expert", "RingCentral Integration Engineer" (12-22): the word that opens a title asking for a worker or a set-up is the tool (not "SquadAgent MVP: AI workflow platform"). */
const ASKS_A_WORKER =
  /\b(?:experts?|specialists?|engineers?|developers?|programmers?|consultants?|administrators?|admin|architects?|drafters?|freelancers?|technicians?|builders?|pros?|trainers?|integrations?|automations?|migrations?|set-?up|configuration|customi[sz]ation|chat ?bots?|bots?|flows?|workflows?|plugins?|templates?)\b/i;

/** The client's company as their own past jobs' titles write it: "Design for OnIndus", "Sales Expert For Bifco Inc.", "– Ultimate Body Press". */
function companyInTitles(titles: string[]): string | null {
  const found = new Map<string, number>();
  const add = (name: string, sure: 'strong' | 'team') => {
    const tidy = withoutTools(tidyCompany(withoutTld(name.replace(/["“”]/g, ''))));
    if (tidy.length >= 2 && surelyCompany(tidy, sure)) found.set(tidy, (found.get(tidy) ?? 0) + 1);
  };
  const ending = new RegExp(`(?:\\s(?:[Ff]or|[Aa]t|@)\\s+|\\s[-–—|:]\\s+(?:[Ff]or\\s+)?|\\()["“]?${COMPANY}["”]?\\)?[.!]?\\s*$`, 'u');
  const legal = new RegExp(`(?<![\\p{L}\\d])((?:${CO_WORD} ){1,5}(?:Inc|LLC|Ltd|Limited|Corp|GmbH|PLC|LLP|SARL|SRL)\\.?)(?![\\p{L}])`, 'u');
  // 12-23: "FaceUp Software Website Development": the company word right after the brand is its name too.
  const opening = new RegExp(`^["“]?(${CO_WORD}(?: (?:Software|Studios?|Labs?|Group|Solutions|Technologies|Health|Agency)(?= \\p{Lu}))?)["”]?(?=\\s|$)`, 'u');
  for (const title of titles) {
    const end = title.match(ending);
    if (end) add(end[1]!, 'strong');
    const formal = title.match(legal);
    if (formal) add(formal[1]!, 'strong');
    // "PimplePlan Social Media Growth", "SMEDTEC Med Dev Blog", "LisoVenture.com Website…": a brand opens it.
    // (A plain word that opens several titles is a topic as often: "Cannabis copywriter", "Recruiting Filipino users".)
    const start = title.match(opening);
    if (start && nameLike(start[1]!.split(' ')[0]!) && !ASKS_A_WORKER.test(title.slice(start[0].length).split(/:|\s[-–—|]\s/)[0]!)) add(start[1]!, 'strong');
  }
  return [...found].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** "working with Ariel and SDR Labs", "the ProCalc team", "Webi Innovation was a great client": the client's company in a review. */
const IN_REVIEW: Array<[RegExp, 'strong' | 'team']> = [
  [new RegExp(`(?:[Ww]ith|[Ff]or|[Tt]hank you,?|[Tt]hanks,?) (?:${NAME_RAW} (?:and|&) )?(?:the )?${COMPANY}(?= team\\b| crew\\b)`, 'gu'), 'team'],
  [new RegExp(`(?:[Ww]ith|[Ff]or|[Aa]t|[Tt]hank you,?|[Tt]hanks,?) (?:${NAME_RAW} (?:and|&) )?(?:the )?${COMPANY}(?=[\\s.,!;:)]|$)`, 'gu'), 'strong'],
  // 12-23: "Gabriela and Kala Agency are wonderful clients".
  [new RegExp(`(?:^|[.!?]\\s+)(?:${NAME_RAW} (?:and|&) )?${COMPANY} (?:was|is|has been|were|are) (?:now live|an?|the|very|always|truly|such|great|amazing|excellent|wonderful|fantastic)\\b`, 'gmu'), 'strong'],
  // 12-23: "work with Peter from AdeptPlus".
  [new RegExp(`(?:[Ww]ith|[Ff]or|[Tt]hanks,?) ${NAME_RAW} (?:from|at|of) (?:the )?${COMPANY}(?=[\\s.,!;:)]|$)`, 'gu'), 'strong'],
  // 12-23: "working with Jabali AI, and": not a field ("with Voice AI").
  [new RegExp(`(?:[Ww]orking|[Ww]orked|[Ww]ork) (?:with|for) (?:the )?((?!(?:Generative|Gen|Conversational|Voice|Agentic|Applied|Open|Vertex|Azure|Google|Meta|Claude|Chat|Modern|New|Latest)\\b)${CO_WORD} AI)(?=[\\s.,!;:)]|$)`, 'gu'), 'team'],
  // "working together on the Colourdom brand identity", "across the Jiffi delivery team".
  [new RegExp(`\\bthe ${COMPANY} (?:\\p{Ll}+ )?(?:brand|team)\\b`, 'gu'), 'team'],
];
/** In the client's own words about a freelancer, only "for"/"at" says whose company it is. */
const IN_CLIENT_REVIEW = new RegExp(`(?:[Ff]or|[Aa]t) (?:the )?${COMPANY}(?=[\\s.,!;:)]|$)`, 'gu');
/** 12-23: "developing the VECCRAM website". */
const THE_SITE = new RegExp(`\\bthe ${COMPANY} (?:web ?site|site|app|platform|store|project)\\b`, 'gu');
const DEPARTMENT = /^(?:marketing|sales|design|dev|development|support|engineering|product|tech|creative|content|social|leadership|management|operations|whole|entire|project)$/i;

function companyInReviews(reviews: string, people: string[], clients = false): string | null {
  const found = new Map<string, number>();
  const persons = new Set(people.map((name) => name.toLowerCase().split(' ')[0]!));
  for (const [re, sure] of clients ? ([[IN_CLIENT_REVIEW, 'strong'], [THE_SITE, 'strong']] as const) : [...IN_REVIEW, [THE_SITE, 'strong'] as const]) {
    for (const match of reviews.matchAll(re)) {
      const name = withoutTools(tidyCompany(match[1]!));
      const list = words(name);
      if (DEPARTMENT.test(name) || (persons.has(list[0]!) && list.at(-1) !== 'ai') || !surelyCompany(name, sure)) continue;
      found.set(name, (found.get(name) ?? 0) + 1);
    }
  }
  return [...found].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** The client's company from their history: the titles of their past jobs first, then what freelancers wrote. */
export function companyFromHistory(history: string | null | undefined, people: string[] = []): string | null {
  const text = String(history ?? '');
  if (!text.trim()) return null;
  // The freelancers' words about the client first: from "To freelancer:" on, the client writes about the freelancer,
  // where only the client's own company is said with "for" or "at" ("closing sales for QX Immigration").
  const reviews = text.replace(/To freelancer:?[\s\S]*?(?=\n\s*[A-Z][a-z]{2} \d{4}[^\S\n]*(?:[-–]|\r?\n)|Billed:|\n\s*View more|$)/gi, '\n');
  return companyInTitles(historyTitles(text)) ?? companyInReviews(reviews, people) ?? companyInReviews(text, people, true);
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
  // 12-21: "I'm Greg Riley, a 69-year-old meditation teacher", "I'm Fawaz. I make…", "I'm Lynfurd, and I oversee…", "I'm Amer from…".
  new RegExp(`${STARTS}(?:I am|I['’]m) ${PERSON}(?=\\.\\s|, (?:an?|and I|the) | (?:from|at|with|and I)\\b)`, 'u'),
];
/** 12-23: "Owner/Founder: Divyam Chopra." */
const LEADER_LINE = new RegExp(`(?:^|[.!?\\n]\\s*)(?:(?:Owner|Founder|Co-?[Ff]ounder|CEO)(?:\\s*(?:\\/|&|and)\\s*)?){1,3}\\s*:\\s*${PERSON}(?=[.,;(]|\\s*(?:\\n|$))`, 'u');
/** 12-21: "Reports to: Jasmine Fares and Dawoud Harb": the client's people. */
const REPORTS_TO = new RegExp(`\\b[Rr]eports? to:?\\s+${PERSON}(?:,? (?:and|&) ${PERSON})?`, 'u');
/** 12-21: "…visa mig hur den blir? Mvh Maria Lindgren": signed at the end of the last line. */
const SIGNED_INLINE = new RegExp(
  `(?:^|[.!?]\\s+)(?:Mvh|MVH|Med vänlig hälsning|Hälsningar|Saludos|Atentamente|Grüße|Gruß|Cordialement|Best regards|Kind regards|Regards|Cheers|Many thanks),?\\s+${PERSON}[.!]?\\s*$`,
  'u',
);

/**
 * Who posted the job, from the description: "my name is Nick Bawadi", the name signed under "Thanks!" /
 * "Warm regards," at its end, over a title line ("Stephan Nichols / Founder | …"), or after a dash
 * ("— Johnathan", "PY Vision – Peter & Yasmin"). [] when it names nobody.
 */
export function namesFromDescription(description: string | null | undefined): string[] {
  const text = String(description ?? '').replace(/\*\*|__/g, '');
  const ok = (name: string | undefined): name is string => Boolean(name) && !notAName(name) && words(name!).every((word) => !NOT_NAMES.has(word) && !NOT_COMPANY.has(word));
  for (const re of POSTER_SAID) {
    const match = text.match(re);
    if (match && ok(match[1])) return [match[1]];
  }
  const reports = text.match(REPORTS_TO);
  if (reports) {
    const people = [reports[1], reports[2]].filter(ok);
    if (people.length) return people;
  }
  const leader = text.match(LEADER_LINE);
  if (leader && ok(leader[1])) return [leader[1]];
  const inline = text.trimEnd().match(SIGNED_INLINE);
  if (inline && ok(inline[1])) return [inline[1]];
  const lines = text.split('\n').map(clean).filter(Boolean).slice(-4);
  const team = (lines.at(-1) ?? '').match(new RegExp(`^${COMPANY} [—–-] ${PERSON} (?:&|and) ${PERSON}$`, 'u'));
  if (team && ok(team[2]) && ok(team[3])) return [team[2], team[3]];
  const nameLine = new RegExp(`^${PERSON}(?: \\p{Lu}\\.?)?[,.]?$`, 'u');
  const at = lines.findIndex((line) => SIGN_OFF.test(line));
  // "Eyal S.": a last name's initial, as Upwork writes names, is left off.
  const signed = at >= 0 ? (lines[at + 1] ?? '').match(nameLine) : null;
  if (signed && ok(signed[1])) return [signed[1]];
  // 12-29: "Thank you!\nRachel and Bethany\nElevate Fitness and Nutrition".
  const both = at >= 0 ? (lines[at + 1] ?? '').match(new RegExp(`^(\\p{Lu}\\p{Ll}{1,19}) (?:&|and) (\\p{Lu}\\p{Ll}{1,19})[,.]?$`, 'u')) : null;
  if (both && ok(both[1]) && ok(both[2]) && !plainWords(`${both[1]} ${both[2]}`)) return [both[1], both[2]];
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
  /** The freelancers' reviews of the client as betaU writes them (2.3.1+, "From Maria N. · Rating 5 of 5"). */
  freelancerReviews?: string | null;
  /** What an older betaU read itself: kept when romva reads nobody. */
  names?: string[] | null;
}

export interface ClientRead {
  clientName: string | null;
  clientNames: string[];
  clientCompany: string | null;
}

/** 12-21: "Business Development Representative / Sales Associate @ Subsig": the job's title names its company after "@". */
function companyInJobTitle(title: string): string | null {
  const match = String(title ?? '').match(new RegExp(`\\s@\\s*${COMPANY}\\s*$`, 'u'));
  const name = match ? withoutTools(tidyCompany(match[1]!)) : null;
  return name && companyOk(name, 'strict') ? name : null;
}

/** The client's people (newest first, at most 3) and company, by the rules above. */
export function readClient(input: ClientTexts): ClientRead {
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
  // 12-21: the freelancers' reviews betaU copied name more of the client's people ("working with Cherie, Jessica and Cameron").
  if (names.length < MAX_NAMES && input.freelancerReviews) {
    const more = namesFromFreelancerReviews(input.freelancerReviews).filter((name) => !names.some((had) => had.toLowerCase() === name.toLowerCase()));
    names = [...names, ...more].slice(0, MAX_NAMES);
  }
  const history = [input.history || input.reviewsText, input.freelancerReviews].filter(Boolean).join('\n\n');
  const company =
    (TWO_LETTERS.test(input.upworkCompany?.trim() ?? '') ? null : realCompany(input.upworkCompany, input.title)) ??
    companyFromDescription(input.description) ??
    companyByLink(`${input.title}\n${input.description}`) ??
    companyInJobTitle(input.title) ??
    companyFromHistory(history, names) ??
    // 12-23: "Tribooth Instagram Specialist" and "SEO for tribooth.co.uk" among the client's own past jobs.
    companyByLink(historyTitles(history).join('\n'));
  const firstOf = (name: string) => name.toLowerCase().split(' ')[0]!;
  // "Working with Acme was great", "Thank you Dovetail Developments": the company, not a person.
  const companyWords = new Set(words(company ?? '').filter((word) => word.length >= 3));
  if (company) names = names.filter((name) => firstOf(name) !== firstOf(company) && !companyWords.has(firstOf(name)));
  // Who signed this job ("my name is Nick Bawadi", "Thanks! Lee Cleveland") is the newest of the client's people.
  const posters = namesFromDescription(input.description).filter((name) => !company || firstOf(name) !== firstOf(company));
  if (posters.length) names = [...posters, ...names.filter((name) => !posters.some((poster) => firstOf(poster) === firstOf(name)))];
  names = [...new Set(names)].slice(0, MAX_NAMES);
  return { clientName: names[0] ?? null, clientNames: names, clientCompany: company ? company.slice(0, 100) : null };
}
