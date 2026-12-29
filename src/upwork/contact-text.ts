/**
 * Find contact, the part that only reads text: which website in a job's
 * description is the client's own, and what a company page says (emails, phone,
 * LinkedIn, the founder). Plain rules, no AI and no network.
 */
import * as cheerio from 'cheerio';
import { notAName } from './not-a-name.js';

/** The contact kept with a job (`upwork_jobs.contact`). */
export interface UpworkContact {
  /** The person: the job poster when known, else the CEO, founder or owner. */
  name: string | null;
  title: string | null;
  email: string | null;
  phone: string | null;
  linkedin: string | null;
  /** The company and its general contact details. */
  company: string | null;
  website: string | null;
  companyEmail: string | null;
  companyPhone: string | null;
  companyLinkedin: string | null;
  /**
   * Every email and phone known for this contact, at most 5 each: the main ones
   * above first (the person's, then the company's), then the others found with
   * them (a website's, an AI's "more_emails"). Kept up to date by `withAll`.
   */
  emails: string[];
  phones: string[];
  /** Where it came from: "Website", "Hunter", "Web search", "Prospeo", "By hand". */
  sources: string[];
  /** False: the company was matched by its name only, so check it is the right one. */
  sure: boolean;
  /**
   * A service doubts this is the right person: Prospeo says the LinkedIn works
   * somewhere else than the job's company, or found the name there with another
   * LinkedIn. Shown on the card; a new search by the same service, or typing it
   * in by hand, clears it.
   */
  warning: string | null;
  mode: 'easy' | 'manual';
  /** Who found the email shown: a service ("Prospeo"), an AI ("ChatGPT (not checked)"), "By hand". Missing: not said (saved before 2026-12-16). */
  emailBy?: string | null;
  /**
   * Hosts of the person's emails at ANOTHER company (their old employer, a namesake's): never taken as
   * the client's website (`siteOfEmails`), never the email shown for an AI's (2026-12-16).
   */
  elsewhere?: string[];
}

export const EMPTY_CONTACT: UpworkContact = {
  name: null,
  title: null,
  email: null,
  phone: null,
  linkedin: null,
  company: null,
  website: null,
  companyEmail: null,
  companyPhone: null,
  companyLinkedin: null,
  emails: [],
  phones: [],
  sources: [],
  sure: true,
  warning: null,
  mode: 'easy',
};

/** At most this many emails, and as many phones, per contact. */
export const MAX_EACH = 5;

const strings = (list: unknown): string[] => (Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []);

/**
 * One number however it is written: "+1 470-712-4625", "470-712-4625" and
 * "(470) 712 4625" are the same, and so are "+44 20 7946 0018" and
 * "020 7946 0018". Digits only, leading zeros (a trunk 0) off; then equal, or
 * the longer is the shorter (8+ digits) with 1–3 more in front: a country code.
 */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const national = (phone: string | null | undefined) => (phone ?? '').replace(/\D/g, '').replace(/^0+/, '');
  const [x, y] = [national(a), national(b)].sort((p, q) => p.length - q.length) as [string, string];
  if (!x) return false;
  if (x === y) return true;
  return x.length >= 8 && y.length - x.length <= 3 && y.endsWith(x);
}

/**
 * The contact's `emails` and `phones`: its main email and phone (the person's,
 * then the company's) first, then those it had, then `more`; each once, at most
 * 5. Changes `contact` and returns it.
 */
export function withAll(contact: UpworkContact, more: { emails?: unknown; phones?: unknown } = {}): UpworkContact {
  const emails: string[] = [];
  for (const email of strings([contact.email, contact.companyEmail, ...strings(contact.emails), ...strings(more.emails)])) {
    if (!emails.some((known) => known.toLowerCase() === email.toLowerCase())) emails.push(email);
  }
  const phones: string[] = [];
  for (const phone of strings([contact.phone, contact.companyPhone, ...strings(contact.phones), ...strings(more.phones)])) {
    if (!phones.some((known) => samePhone(known, phone))) phones.push(phone);
  }
  contact.emails = emails.slice(0, MAX_EACH);
  contact.phones = phones.slice(0, MAX_EACH);
  return contact;
}

/** Letters no accent mark makes: "Weiß" is "Weiss", "Łukasz" "Lukasz", "Søren" "Soren". */
const PLAIN_LETTERS: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

/** Letters and digits only, lower case: "Apps Built With AI" → "appsbuiltwithai". */
export const squash = (text: string | null | undefined) =>
  (text ?? '')
    .toLowerCase()
    .replace(/[ßæœøłđðþı]/g, (c) => PLAIN_LETTERS[c] ?? c)
    .normalize('NFKD')
    .replace(/[^a-z0-9]/g, '');

/**
 * The client's people, newest first: betaU (1.4.6+) sends up to 3 from the
 * reviews. Older saves have only the name; "Jorge and Carlos" there is two.
 */
export function clientNames(job: { clientName: string | null; clientNames?: string[] | null }): string[] {
  const list = (job.clientNames ?? []).map((name) => name.trim()).filter(Boolean);
  // Names kept from before 12-23 may hold an ordinary word ("Training").
  if (list.length) return list.filter((name) => !notAName(name));
  return (job.clientName ?? '')
    .split(/\s+(?:and|&)\s+/i)
    .map((part) => part.trim())
    .filter((part) => part && !notAName(part));
}

/** A company's name without "Inc", "LLC"…, squashed. */
export const squashCompany = (text: string | null | undefined) =>
  squash((text ?? '').replace(/[,.]?\s+(inc|llc|ltd|limited|corp|corporation|co|gmbh|pty|plc|bv|sarl|srl|llp|ag)\b\.?/gi, ' '));

/** A company the user removed on the Client card (2026-12-23): no search, save or saved contact brings it back. */
export const isRemoved = (company: string | null | undefined, removed: string[] | null | undefined): boolean =>
  Boolean(company?.trim()) && (removed ?? []).some((one) => squashCompany(one) === squashCompany(company));

/** Upwork's "Individual", what people write for "no company", and a platform a rule read as one ("an app for iPhone and Android", 12-21). */
const NOT_A_COMPANY =
  /^(?:an? )?(?:individual(?: client)?|private(?: client| person| individual)?|personal|myself|me|self|self[- ]employed|freelancer?|independent|confidential|undisclosed|not (?:specified|disclosed|given)|n\/?a|none|unknown|nil|stealth(?: startup| mode)?|iphone|ipad|ios|android|macos|mac|windows|linux|web|mobile|desktop)$/i;
/** Everyday short forms in a job, nobody's company (2026-12-22: "CAD" read as a gate maker's company, "LLM" as rational.is's). */
const SHORT_FORM =
  /^(?:cad|cam|bim|crm|erp|cms|seo|sem|ppc|cro|ui|ux|ui\/ux|api|sdk|mvp|poc|faq|cta|kpi|roi|pdf|csv|html5?|css3?|php|sql|json|saas|b2b|b2c|diy|asap|eta|tbc|tbd|nda|usa|usd|aud|nzd|gbp|eur|est|pst|gmt|utc|ai|ml|ai\/ml|llms?|genai|gen ai|nlp|rag|gpts?|mcp|ocr|tts|stt|ivr|etl|iot|gis|ar|vr|xr|ar\/vr|gpu|cpu|pcb|fpga|cnc|qa|hr|url|dns|ssl|vpn|vps|vba|gdpr|hipaa|kyc|aml|nft|defi|web3|ugc|smm|dtc|d2c|kdp|fba|sop|rfp|uiux|aeo|aov|apd|arpu|bom|cac|capex|opex|cctv|cdn|cissp|cpa|cpc|cpm|crud|dhcp|dmca|ebs|ec2|ehr|emr|eks|esg|f2p|fcm|fmcg|ftp|ga4|gtm|gfx|vfx|ghl|grc|hoa|hsa|hvac|isms|iso|jwt|ltv|mep|mlm|mls|moba|moq|msp|mvc|mvvm|obj|okrs?|ooh|orm|otp|p2p|p&l|pdpl|pkce|pmp|pos|ppe|ppo|pwa|qbo|rbac|rest|rfq|rpa|rpg|rtl|rtk|scada|sdr|bdr|sip|sku|sms|mms|soc ?2|ssr|stl|swot|tms|wms|usb|utm|uae|vat|gst|voip|wcag|wifi|wi-fi|sre|ats|aso|aem|ceo|cto|cfo|coo|cmo|ic|w-?2|1099|c2c|corp-to-corp|va|ea|pm|po|pr|hq|jd|msa|sow|loi|nnn|arv|reia|llc|dba|ein)$/i;
/**
 * A language or a people alone, nobody's company (12-29: "POLISH", from a past post "Word Game Play Testing in Polish",
 * for agavegames.com). With any other word it may be one ("Polish Bakery", "American Heiress").
 */
const LANGUAGE =
  /^(?:(?:latin|latam|brazilian|european|mexican|canadian|american|british|us|uk|australian|simplified|traditional|swiss|austrian|modern|standard) )*(?:english|spanish|french|german|italian|portuguese|polish|dutch|flemish|russian|ukrainian|belarusian|turkish|arabic|hebrew|persian|farsi|urdu|hindi|bengali|bangla|punjabi|gujarati|marathi|tamil|telugu|kannada|malayalam|nepali|sinhala|indian|pakistani|chinese|mandarin|cantonese|taiwanese|japanese|korean|vietnamese|thai|khmer|lao|burmese|indonesian|malay|malaysian|tagalog|filipino|javanese|swedish|norwegian|danish|finnish|icelandic|estonian|latvian|lithuanian|czech|slovak|slovene|slovenian|hungarian|romanian|bulgarian|croatian|serbian|bosnian|macedonian|albanian|greek|georgian|armenian|azerbaijani|kazakh|uzbek|mongolian|swahili|amharic|somali|yoruba|hausa|zulu|afrikaans|catalan|basque|galician|irish|welsh|scottish|latin|brazilian|mexican|european|american|british|canadian|australian|swiss|austrian|african|asian)(?: (?:language|languages|translation|translator|speaker|speakers|native|version|localization))?$/i;
/** Fields and technologies written like a brand, nobody's company (12-22: "DevOps"). */
const TECH_WORD =
  /^(?:(?:dev|devsec|sec|ml|llm|ai|fin|rev|data|git|sys|no)ops|(?:fin|ed|prop|health|med|insur|legal|mar|ad|ag|bio|clean|hr)tech|(?:java|type|coffee|app)script|(?:my|no|postgre|t-|pl\/)sql|postgres|graphql|mongodb|dynamodb|mariadb|sqlite|redis|kubernetes|fastapi|laravel|django|node\.?js|next\.?js|react\.?js|vue\.?js|three\.?js|langchain|langgraph|pytorch|tensorflow|opencv|webgl|webrtc|websockets?|oauth|json-?ld|restful|power ?bi|powerpoint|sharepoint|cloudfront|cloudformation|crewai|digitalocean|filemaker|flashlist|jetbrains|onesignal|posthog|powershell|roblox|servicenow|swiftui|syncfusion|tanstack|testflight|youtubers?|terraform|openapi|tailwind(?: ?css)?|jquery|nestjs|vite|numpy|scikit-?learn|labview|matlab|plc|zbrush|cinema ?4d|indesign|lightroom|autocad|sketchup|solidworks|appsheet|github|gitlab|chatgpt|e-?learning|e-?books?|e-?commerce|phd|mba|paas|iaas)$/i;
/** "Django provides…": a technology, nobody's name either (12-23). */
export const isTechWord = (name: string): boolean => TECH_WORD.test(name);
/** Tools and sites a post works with, never the client (12-22: "ManyChat"): as `squash` writes them. Only names no small company shares. */
export const TOOL_NAMES = new Set(
  `manychat chatfuel botpress voiceflow dialogflow landbot tidio zendesk freshdesk freshworks gorgias helpscout livechat tawkto callrail
  ringcentral aircall dialpad twilio vonage sendgrid mailgun mailchimp mailerlite omnisend getresponse sendinblue brevo constantcontact
  leadpages unbounce instapage systemeio samcart thrivecart surecart memberpress learndash buddyboss learnpress lifterlms tutorlms
  wpbakery beaverbuilder crocoblock jetengine wordpress woocommerce elementor clickfunnels gohighlevel hubspot klaviyo activecampaign
  convertkit rankmath surferseo screamingfrog semrush ahrefs similarweb googleads googleanalytics googletagmanager googlesheets bigquery
  powerapps powerautomate glideapps flutterflow outsystems uipath integromat zapier pabbly phantombuster zoominfo salesloft smartlead
  lemlist heyreach elevenlabs heygen synthesia midjourney stablediffusion comfyui runwayml capcut davinciresolve aftereffects premierepro
  coreldraw archicad unrealengine quickbooks freshbooks netsuite servicetitan housecallpro buildertrend bamboohr docusign pandadoc calendly
  typeform jotform surveymonkey metamask doordash ubereats airbnb tripadvisor trustpilot linktree onlyfans pinterest snapchat soundcloud
  tiktok youtube whatsapp linkedin cloudflare godaddy lookerstudio googlemerchantcenter merchantcenter gorilladesk veracore shipwise
  securitybridge freepbx expofp`.split(/\s+/),
);
/**
 * Famous companies and products (2026-12-22: a Unity job of Salim's, $0 spent, showed the company "Unity" and
 * unity.com). A post works with them, they never post it: no company, no website, no one's employer to search at.
 * As `squash` writes them, whole names only ("Unity Wellness" stays); no everyday word a small company may be named.
 */
const FAMOUS = new Set(
  `unity unity3d unityengine unitytechnologies unreal unrealengine epicgames godot godotengine roblox robloxcorporation steam valve
  nintendo playstation xbox sony ubisoft electronicarts eagames activision blizzard riotgames rockstargames fortnite minecraft mojang
  google alphabet youtube android apple microsoft azure amazon amazonwebservices aws meta metaplatforms facebook instagram whatsapp tiktok bytedance
  snapchat snapinc twitter xcorp linkedin pinterest reddit discord telegram slack zoom skype dropbox spotify netflix disney waltdisney hulu
  hbo twitch openai anthropic deepmind googledeepmind perplexity perplexityai huggingface mistralai nvidia intel amd qualcomm samsung
  huawei xiaomi lenovo dell hewlettpackard ibm oracle sap salesforce adobe autodesk vmware cisco servicenow workday snowflake databricks palantir
  shopify wix squarespace webflow godaddy cloudflare vercel netlify github gitlab atlassian figma canva notion airtable stripe paypal
  klarna mastercard americanexpress squareinc revolut coinbase binance kraken robinhood jpmorgan jpmorganchase goldmansachs morganstanley
  wellsfargo bankofamerica citibank citigroup hsbc barclays blackrock tesla spacex toyota honda bmw mercedes mercedesbenz volkswagen
  audi porsche ferrari hyundai nissan generalmotors uber lyft airbnb bookingcom expedia tripadvisor doordash ubereats instacart walmart costco
  homedepot ikea ebay etsy alibaba aliexpress temu shein nike adidas gucci louisvuitton loreal sephora cocacola pepsi pepsico
  nestle unilever proctergamble mcdonalds starbucks kfc burgerking siemens bosch philips generalelectric boeing airbus lockheedmartin
  deloitte pwc kpmg ernstyoung accenture mckinsey mckinseycompany infosys wipro cognizant capgemini tataconsultancyservices verizon
  tmobile vodafone comcast fedex dhl pfizer novartis astrazeneca johnsonjohnson bloomberg reuters nytimes newyorktimes washingtonpost
  forbes wikipedia harvard harvarduniversity stanford stanforduniversity upwork fiverr freelancercom toptal udemy coursera nasa fifa nfl nba`.split(/\s+/),
);
/** Their sites that are not "<name>.com". */
const FAMOUS_HOSTS = new Set(
  `unity3d.com ea.com hp.com hpe.com aboutamazon.com squareup.com booking.com ge.com gm.com ey.com pwc.com
  tcs.com jnj.com pg.com t-mobile.com coca-cola.com godotengine.org huggingface.co mistral.ai notion.so perplexity.ai
  harvard.edu stanford.edu nasa.gov thewaltdisneycompany.com snap.com n8n.io make.com monday.com apollo.io clay.com instantly.ai
  close.com cal.com lovable.dev bolt.new replit.com supabase.com`.split(/\s+/),
);
/**
 * A company saved before the rules knew better ("Unity", "ManyChat"): never shown, and no reason to keep the
 * right one out. "Individual" is the user's own "no company" (Client card) and stays.
 */
export const wrongCompany = (company: string | null | undefined, title?: string | null): boolean =>
  Boolean(company?.trim()) && company !== 'Individual' && !realCompany(company, title);

/** "Unity", "Unity Technologies Inc.": a famous company's or product's own name. */
export const isFamous = (company: string | null | undefined): boolean => FAMOUS.has(squashCompany(company));

/** A famous company's or a tool's own site: "unity.com", "assetstore.unity.com", "manychat.com". */
export function isFamousHost(domain: string | null | undefined): boolean {
  const host = domainOf(domain);
  if (!host) return false;
  const root = rootDomain(host);
  if (FAMOUS_HOSTS.has(root)) return true;
  return root.endsWith('.com') && (FAMOUS.has(domainName(root)) || TOOL_NAMES.has(domainName(root)));
}

/**
 * A contact found before 2026-12-22 (or by an AI) for a famous company: the company, its site and its details go,
 * and so does an email there: they are never this client's. One typed in by hand stays as it is, and so does a
 * person's own email at a famous employer (Nasir Raza at barclays.com, 12-09), found with no such company here.
 */
export function withoutFamous(contact: UpworkContact): UpworkContact {
  if (contact.mode === 'manual') return contact;
  const at = (email: string) => isFamousHost(email.split('@')[1]);
  if (!isFamous(contact.company) && !isFamousHost(contact.website)) return contact;
  const phone = contact.companyPhone;
  const out: UpworkContact = {
    ...contact,
    email: contact.email && at(contact.email) ? null : contact.email,
    company: null,
    website: null,
    companyEmail: null,
    companyPhone: null,
    companyLinkedin: null,
    phone: phone && samePhone(contact.phone, phone) ? null : contact.phone,
  };
  out.emails = (contact.emails ?? []).filter((email) => !at(email) && email !== contact.companyEmail);
  out.phones = (contact.phones ?? []).filter((one) => !phone || !samePhone(one, phone));
  return out;
}

/** Upwork's company size, not a name: "Small company (2-9 people)", "Mid-sized company", "Large company", "Enterprise". */
const COMPANY_SIZE =
  /^(?:an? )?(?:(?:very )?(?:small|mid-?sized?|medium(?:-sized)?|large|big|tiny)(?: (?:company|business|team|firm|agency|organi[sz]ation))?|enterprise|startup|start-up|smb|sme)(?:\s*\(.*\))?$/i;
/** A head count, not a name: "2 people" (betaU's Upwork API watch writes a size so), "2-9 people", "10-99 employees", "1,000+ people". */
const HEADCOUNT = /^\d[\d,]*(?:\s*[-–]\s*\d[\d,]*)?\+?\s*(?:people|persons?|employees|staff|members)$/i;
/** What a piece of work is, as the last word of "Backend Development", "Trading Software", "Web Design Services". */
const WORK = new Set(
  `development design marketing engineering programming testing software photography videography production editing management
  security analytics learning media advertising localization proofreading transcription accounting bookkeeping recruiting automation integration research writing translation support services agency team devops
  engineer engineers developer developers designer designers`.split(/\s+/),
);
/** What the work is about. A name with any other word in it ("Dovetail", "Webi", "LLC") stays a company's. */
const WORK_FIELD = new Set(
  `backend frontend fullstack back front end full stack web website mobile app apps application software game games desktop platform
  product api cloud data database ai ml machine deep digital online social media content brand branding graphic visual ui ux logo print
  packaging white label paid marketplace prototype creative healthcare it information native cross game story smart contract landing page
  pages interior exterior architectural industrial mechanical electrical video audio music photo motion 3d 2d email seo search
  affiliate influencer performance growth marketing sales business lead customer technical custom ecommerce commerce e shopify
  wordpress laravel php python react node javascript java ios android embedded firmware blockchain crypto trading fashion travel food
  devops aws azure gcp senior junior lead
  real estate wedding event portrait cyber network system project community and`.split(/\s+/),
);
/** "Backend Development" (12-22, out of a past job "… Laravel Developer for Backend Development"): only words of work, nobody's name. */
const kindOfWork = (name: string) => {
  const list = name.toLowerCase().split(/[\s/&-]+/).filter(Boolean);
  return WORK.has(list.at(-1) ?? '') && list.every((word) => WORK.has(word) || WORK_FIELD.has(word));
};
/** Trades and endings that may close a company's name, but not one with nothing else in it ("Healthcare IT Solutions"). */
const TRADE = new Set(
  `solutions systems technology technologies health medical scientific financial finance legal insurance education construction energy
  fitness wellness beauty films events networks office logistics manufacturing recreation art studio studios direction all in one powered
  weekly daily monthly segmented information trades home gaming esports cleaning landscaping plumbing roofing need new`.split(/\s+/),
);
/** Only everyday words of work and trade, no word of its own: too little to be a company when read out of a past job's title. */
export const plainWords = (name: string): boolean =>
  name
    .toLowerCase()
    .split(/[\s/&-]+/)
    .filter(Boolean)
    .every((word) => WORK.has(word) || WORK_FIELD.has(word) || TRADE.has(word) || LEGAL_FORM.test(word));
/** Words of a task, not of a company's name ("Compact Wearable Product Prototype"). */
const TASK_WORDS = /\b(?:needed|wanted|required|prototype|project|mvp|developer|engineer|freelancer|expert|redesign|fix|help|build|setup)\b/i;

/**
 * The client's company, or null when it is none: Upwork's "Individual", a
 * placeholder, a kind of work, the job's title, or a part of the title that reads as a task
 * ("Consumer Electronics Engineer Needed — Compact Wearable Product Prototype").
 * A betaU rule or an AI may take those for a company.
 */
export function realCompany(company: string | null | undefined, title?: string | null): string | null {
  const name = (company ?? '').trim();
  const bare = name.replace(/[.!]+$/, '');
  if (!name || NOT_A_COMPANY.test(bare) || SHORT_FORM.test(bare) || TECH_WORD.test(bare) || LANGUAGE.test(bare) || COMPANY_SIZE.test(bare) || HEADCOUNT.test(bare) || kindOfWork(bare)) return null;
  const key = squashCompany(name);
  // "Pty Ltd", "LLC": a legal form alone.
  if (key.length < 2 || TOOL_NAMES.has(key) || FAMOUS.has(key) || bare.split(/\s+/).every((word) => LEGAL_FORM.test(word))) return null;
  if (title) {
    if (squash(title) === key) return null;
    const parts = title.split(/\s+[—–-]\s+|\s*[:|()]\s*/).map(squash);
    if (TASK_WORDS.test(name) && parts.includes(key)) return null;
  }
  return name;
}

/** A legal form after a company's name, not part of it: "Inc.", "LLC", "Pty Ltd", "UG", "B.V.", "Oy", "OÜ". */
const LEGAL_FORM =
  /^(?:inc|incorporated|llc|ltd|limited|corp|corporation|gmbh|mbh|ug|ag|kg|ohg|gbr|ev|pty|plc|bv|nv|sarl|sas|sa|srl|spa|llp|lp|pllc|pc|oy|oyj|ab|as|a\/s|aps|oü|ou|kft|zrt|ltda|sl|pte|bhd|sdn|kk|co|haftungsbeschränkt|haftungsbeschrankt)\.?$/i;

/**
 * The company's name without its legal form, as Prospeo and Icypeas list it: "World One International, Inc."
 * → "World One International", "Heaton M.O.T & Services Ltd" → "Heaton MOT & Services". Null: nothing but a
 * legal form.
 */
export function cleanCompany(text: string | null | undefined): string | null {
  const name = (text ?? '')
    // Letters with dots between them are one word: "M.O.T" → "MOT", "B.V." → "BV.".
    .replace(/\b(\p{L})\.(?=\p{L}\b)/gu, '$1')
    .replace(/\s+sp\.?\s*z\s*o\.?\s*o\.?$/i, '')
    .trim();
  const words = name.split(/\s+/).filter(Boolean);
  const bare = (word: string) => word.replace(/^[,(]+|[,)]+$/g, '');
  if (!words.length || words.every((word) => LEGAL_FORM.test(bare(word)))) return null;
  while (words.length > 1 && LEGAL_FORM.test(bare(words.at(-1)!))) words.pop();
  return words.join(' ').replace(/^[\s,;:&–—-]+|[\s,;:&–—-]+$/g, '') || null;
}

/**
 * Each name a company goes by, cleaned (`cleanCompany`), the main one first: "Miestro, Inc. / Apps Built With AI"
 * → ["Miestro", "Apps Built With AI"]; "Cusnir & Weiß UG (haftungsbeschränkt) (… / Gartenweiss)" → ["Cusnir & Weiß",
 * …, "Gartenweiss"]; "Solved - The Cleantech Company Oy" → ["Solved"] (what follows a dash is a tagline);
 * "THE AUREUM COLLECTION LTD" → also "AUREUM COLLECTION". At most 4. Real cards, 2026-12-15.
 */
export function companyForms(company: string | null | undefined): string[] {
  const raw = (company ?? '').trim();
  if (!raw || !realCompany(raw)) return [];
  const main = raw.split(/\s+[-–—|]\s+/)[0]!;
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (name: string | null) => {
    const key = squashCompany(name);
    if (!name || key.length < 2 || seen.has(key) || !realCompany(name)) return;
    seen.add(key);
    out.push(name);
  };
  for (const part of main.split(/\s*\/\s*|\s*[()[\]]\s*|\s*;\s*|\s+(?:also known as|aka|dba|d\/b\/a|t\/a|trading as)\s+/i)) add(cleanCompany(part));
  for (const name of [...out]) if (/^the\s+\S/i.test(name)) add(name.replace(/^the\s+/i, ''));
  return out.length ? out.slice(0, 4) : [raw];
}

/**
 * A website named like the company: the same name ("kelluu.com", Kelluu), one within the other ("landing.partners",
 * Landing Partners), its first word ("sterlingcg.com", Sterling Consulting Group) or its initials ("nwacpr.com",
 * NWA Cell Phone Repair).
 */
export function namedLike(domain: string | null | undefined, company: string | null | undefined): boolean {
  const site = domainOf(domain ?? '');
  if (!site) return false;
  const stem = domainName(site);
  if (stem.length < 3) return false;
  return companyForms(company).some((form) => {
    const name = squashCompany(form);
    if (name.length < 3) return false;
    if (stem === name || (Math.min(stem.length, name.length) >= 5 && (name.includes(stem) || stem.includes(name)))) return true;
    const words = form.split(/[\s&+.,/-]+/).map(squash).filter(Boolean);
    if (words[0] && words[0].length >= 4 && stem.startsWith(words[0])) return true;
    const initials = words.map((w) => w[0]).join('');
    const firstWhole = words[0] && words.length > 1 ? `${words[0]}${words.slice(1).map((w) => w[0]).join('')}` : '';
    return (initials.length >= 3 && stem === initials) || (firstWhole.length >= 4 && stem === firstWhole);
  });
}

/** Mail anyone can open: an email there is the person's own, not a company's. */
export const FREE_MAIL =
  /^(?:gmail|googlemail|yahoo|ymail|rocketmail|outlook|hotmail|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|mail|yandex|zoho|qq|163|126|web|t-online|orange|free|libero|seznam|wp|o2|btinternet|comcast|verizon|att|sbcglobal)\.|^(?:murena\.io|e\.email)$/i;

/** What tells whose company an email is at: the person's company (and the job's), their websites, their name, the page it was found on. */
export interface EmailContext {
  companies?: Array<string | null | undefined>;
  domains?: Array<string | null | undefined>;
  name?: string | null;
  /** The page the email was found on: the email's own website's page ties it to that company. */
  source?: string | null;
}

/**
 * An email at ANOTHER company's domain than the person's (real AI answers, 2026-12-15: Joseph Tingley's at
 * spencer-ogden.com for THE AUREUM COLLECTION, Rahul Varman's at creighton.edu for Syauctus AI): not free mail,
 * not their company's website or named like their company, not a site of their own name, not found on that site
 * itself. Nothing known to tell it by: false.
 */
export function otherCompanyEmail(email: string | null | undefined, at: EmailContext): boolean {
  const host = domainOf((email ?? '').split('@')[1] ?? '');
  if (!host || FREE_MAIL.test(host) || SHARED_HOSTS.test(host)) return false;
  const companies = (at.companies ?? []).filter((c): c is string => Boolean(c && realCompany(c)));
  const domains = (at.domains ?? []).map((d) => domainOf(d ?? '')).filter((d): d is string => Boolean(d));
  if (!companies.length && !domains.length) return false;
  const root = rootDomain(host);
  const source = domainOf(at.source ?? '');
  if (source && rootDomain(source) === root) return false;
  if (domains.some((d) => rootDomain(d) === root || domainName(d) === domainName(root))) return false;
  if (companies.some((c) => namedLike(root, c))) return false;
  // A site of their own name ("stevetout.com", "markus-nowakowski.de").
  const stem = domainName(root);
  return !(at.name ?? '').split(/[\s.'’"()-]+/).map(squash).some((word) => word.length >= 4 && stem.includes(word));
}

/** "https://www.Acme.com/about" or "acme.com" → "acme.com"; null when it is not a website. */
export function domainOf(value: string | null | undefined): string | null {
  const text = (value ?? '').trim();
  if (!text) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** The name in a domain: "shop.acme.co.uk" → "acme". */
export function domainName(domain: string): string {
  const parts = domain.split('.');
  const second = parts.length > 2 && /^(co|com|org|net|gov|ac)$/.test(parts.at(-2) ?? '') ? 3 : 2;
  return squash(parts.at(-second) ?? parts[0]);
}

/**
 * The site itself, without a subdomain: "apps.4catslab.com" → "4catslab.com", "shop.acme.co.uk" → "acme.co.uk".
 * Prospeo refuses a subdomain (INVALID_FILTERS "Subdomains are not supported", real answer 2026-12-09).
 */
export function rootDomain(domain: string): string {
  const parts = domain.toLowerCase().split('.');
  const keep = parts.length > 2 && /^(co|com|org|net|gov|ac|edu)$/.test(parts.at(-2) ?? '') && (parts.at(-1)?.length ?? 0) === 2 ? 3 : 2;
  return parts.slice(-keep).join('.');
}

/** Places many people share, never one client's own website. */
const SHARED_HOSTS =
  /(^|\.)(upwork|google|goo|youtube|youtu|loom|linkedin|facebook|fb|instagram|twitter|x|tiktok|github|gitlab|bitbucket|figma|notion|dropbox|apple|microsoft|live|office|sharepoint|medium|reddit|wikipedia|amazon|amazonaws|ebay|etsy|airtable|calendly|typeform|trello|slack|discord|telegram|t|whatsapp|wa|bit|tinyurl|drive|gmail|yahoo|outlook|hotmail|icloud|proton|protonmail|aol|fiverr|freelancer|behance|dribbble|pinterest|vimeo|crunchbase|glassdoor|indeed|stackoverflow|npmjs|vercel|netlify|herokuapp|webflow|wixsite|myshopify|mypixieset|pixieset|squarespace|godaddysites|carrd|wordpress|blogspot|canva|miro|muse|openai|anthropic|chatgpt|claude)\.(com|org|net|io|co|be|gl|me|ly|app|ai|so|us|do|gg|site|dev)$/i;

/** Never one client's own website: a place many share, or a famous company's or a tool's site (12-22). */
export const isSharedHost = (domain: string) => SHARED_HOSTS.test(domain) || isFamousHost(domain);

/** Written before a link: it is the client's own website. What follows it, up to the link, has to agree. */
const OWN_BEFORE =
  /\b(about (?:us|the company|our company|the client)|(?:i|we) (?:already |now )?(?:have|own|bought|registered) (?:the |a |an |our |my )?(?:url|domain)(?: name)?|(?:our|my) (?:[\p{L}'’-]+ ){0,2}(?:web ?sites?|site|web ?page|homepage|company|business|store|shop|app|platform|product|startup|agency|brand|domain)|this (?:web ?site|site|store|shop)\s*:|(?:the |company |business )?(?:web ?site|homepage) is|we are|we['’]re|who we are|(?:company|client) ?(?:web ?site|site|url|name)?\s*[:–-]|(?:web ?site|homepage)(?: url| link)?\s*[:–-]|(?:visit|find|check) us(?: out)?|(?:learn|read|see|find out) more(?: about us)?|(?:we|i) (?:need|want|have|run|own|operate)(?: an?| our| my)? (?:[\p{L}'’-]+ ){0,3}(?:web ?site|site|store|shop)|(?:existing|current) (?:[\p{L}'’-]+ ){0,2}(?:web ?site|site|store|shop))(?![\p{L}])([^.!?\n]{0,40}|\s*[:–-]?\s*\n\s*)$/iu;
/** Written near a link: someone else's (a reference project, an example, a competitor, a tool). */
const OTHER =
  /\b(like|similar|same (?:as|like|style|design|look|layout)|examples?|samples?|inspir\w*|competitors?|references?|reference[ds]|clones?|cop(?:y|ies) of|replicat?\w*|based on|model+ed|look and feel|design of|style of|such as|e\.?g|using|use|integrat\w*|api|scrap\w*|crawl\w*|extract\w*|data from|check out|from|via|migrat\w*|docs?|documentation|tools?|templates?|themes?|plugins?|demo|portfolio|love|admire|(?:built|made|designed|developed|powered|hosted) (?:by|on|with|in)|(?:previous|past|recent|earlier|finished|completed) (?:projects?|work|clients?|builds?))\b/i;
const OTHER_BEFORE = new RegExp(`${OTHER.source}[^.!?\\n]{0,40}$`, 'i');
/** "Our client's website", "a partner's site": not the one who posted the job. */
const SOMEONES = /\b(?:(?:our|my|a|the|their) (?:clients?|customers?|partners?)(?:['’]s?)?|(?:clients?|customers?|partners?)['’]s?)\s[^.!?\n]{0,30}$/i;
/** "We are working with https://…": what they do, not who they are. */
const DOING = /^\s*(?:\w+ly |now |also )?\w+ing\b/i;
/** A label naming what the links under it are: "References:", "Example websites", "Sites we like:". */
const OTHER_HEADING = /\b(?:references?|examples?|samples?|inspirations?|competitors?|similar|(?:we|i) like|portfolio|previous|past)\b/i;
const OWN_HEADING = /^\W*(?:about (?:us|the company|our company|the client)|who we are|our company|company (?:info|information|overview|description)|the company)\b/i;
/** "Acme (https://acme.com) builds…": the sentence goes on about the company itself. */
const OWN_AFTER =
  /^[/)\]\s,]*(is|are|builds?|helps?|provides?|offers?|makes?|develops?|creates?|runs?|operates?|specializes?|specialises?|connects?|delivers?|has|sells?)\b/i;
/** "Our website: acme.com": without "https://" only right after such a label, since "Node.js" and "Socket.io" look the same. */
const BARE_AFTER = /\b(?:about us|web ?site|site|homepage|web ?page|url|domain|(?:visit|find) us)(?: (?:is|at|here|url|link))*\s*[:(,–-]?\s*$/i;
/** A line labelled "Website: …": its link is the client's, even after a sentence ("Website: brand new. Predictandwarn.ai"). */
const WEBSITE_LINE = /^\s*(?:our |my |company |business |current |existing |main |official )?(?:web ?site|homepage|url)\s*:/i;
/** "mxtape (mxtape.app), a new consumer brand", "test auragold.io, an app for…": what the link is, said right after it (2026-12-18). */
const OWN_APPOSITIVE =
  /^[/)\]\s]*,\s*(?:an?|our|the) [^.\n]{0,70}?\b(?:app|application|platform|web ?site|site|store|shop|marketplace|service|product|brand|company|startup|business|agency|non-?profit|charity|tool|software|solution|system)\b/i;
/** "Alliedcultures.org needs a significant upgrade": the link is the sentence's subject (2026-12-18). */
const OWN_SUBJECT = /^\s*(?:is|are|was|needs|has|sells|offers|provides|helps|builds|makes)\b/i;
/** The words a domain adds to a company's name: getopensocial.com for "Open Social", tanzaniaeducationcorp.org (2026-12-18). */
const DOMAIN_PREFIX = /^(?:get|try|use|join|go|my|the|hello|meet|with)/;
const DOMAIN_SUFFIX = /(?:hq|app|ai|inc|co|io|labs?|online|group|corp|usa|global|official|team)$/;
/**
 * 12-23: words right before a link that make it the job's own site: "The website 600monkeys.com is…", "The platform is
 * available at perdiemconnect.com", "help grow qubebi.io", "migrate this website "https://foodtrack.me/"", "customers to
 * visit GetATS.io", "Here is site: https://…", "SITE 2: DWDIGNITY.COM".
 */
const OWN_RIGHT_BEFORE = [
  /(?:^|[.!?\n]\s*)(?:the|this) (?:web ?site|site|store|app|platform)(?: url)?:? ["“]?\s*$/i,
  /\b(?:the|this|our|my) (?:[\p{L}-]+ )?(?:web ?site|site|store|app|platform|product|mvp) is (?:currently |already |now )?(?:available|live|hosted|running|online) (?:at|on):? ["“]?\s*$/iu,
  /\b(?:grow|promote|redesign|revamp|rebuild|refresh|relaunch|launch|overhaul|optimi[sz]e|improve|update|maintain|modernize|migrate)(?:ing)? (?:(?:our|my|this) (?:[\p{L}-]+ )?(?:web ?site|site|store|app|platform) )?["“]?\s*$/iu,
  /\b(?:customers?|users?|visitors?) (?:to|can|will|should) (?:visit|go to|open) $/i,
  /\bhere(?:['’]s| is) (?:the |our |my )?(?:web ?site|site|store|link to (?:our|my) (?:web ?site|site|store)):? ?$/i,
  /(?:^|\n)\W*site(?: \d)?\s*: *$/i,
  // 12-29: "a controlled cutover to swooshtech.com", "free SSL on nexusgridshop.com", "adding real-time bus ticket booking to helanixholidays.com".
  /\b(?:cutover to|SSL (?:\([^)\n]{1,20}\) )?on) $/i,
  /\b(?:is|are|we['’]re) adding (?![^\n]*\b(?:like|similar|from)\b)[\p{L} -]{3,50} to $/iu,
];
/** Words of a name before a link in brackets, or before a dash, that say it is a part of the job or someone else's site (12-23). */
export const NOT_SITE_NAME =
  /\b(?:examples?|samples?|competitors?|references?|phase|stage|step|part|partners?|clients?|options?|page|inspiration|job|project|role|position|summary|overview|requirements?|responsibilities|candidate|budget|scope|deliverables?|remote)\b/i;
/** Links in a job's text; bare ones only with these endings (a country's second level, ".com.au", too). */
const LINKS =
  /\bhttps?:\/\/[^\s<>"')\]*]+|\bwww\.[^\s<>"')\]*]+|(?<![\w@/-])(?<!\S\.)(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|ai|app|dev|tech|agency|studio|shop|store|us|uk|ca|au|de|fr|nl|eu|tv|me|xyz|info|biz|online|site|life|live|health|media|marketing|finance|travel|be|design|art|world|global|digital|cloud|solutions|consulting|expert|space|fm|gg|se|dk|fi|ch|es|pl|ie|nz|sg|ae|za|so|legal|pt|mx|br)(?:\.[a-z]{2}(?![a-z]))?\b(?![@\w-])(?:\/[^\s<>"')\]*]*)?/gi;

/** "RoboSkill Inc. (FacilityOps AI)" → ["roboskill", "facilityopsai"]: each name a company goes by. */
const companyNames = (company: string | null | undefined) =>
  (company ?? '').split(/[()/,;|]|\s[-–—]\s|\balso (?:known|listed) as\b/i).map(squashCompany).filter((part) => part.length >= 3);

/** "Tools Direct (" before toolsdirect.com: the name is left out, since its words ("Tools", "Built With") say nothing about whose link it is. */
function withoutName(before: string, core: string): { named: boolean; before: string } {
  if (core.length < 3 || !squash(before).endsWith(core)) return { named: false, before };
  let start = before.length;
  while (start > 0 && squash(before.slice(start)) !== core) start -= 1;
  return { named: true, before: before.slice(0, start) };
}

/** The headings the text at `index` stands under: the paragraph's first line, and the short line alone above it. */
function headingsAt(text: string, index: number): string[] {
  const paragraphs = text.slice(0, index).split(/\n[^\S\n]*\n/);
  const first = (paragraphs.at(-1) ?? '').trimStart().split('\n')[0]!;
  const above = (paragraphs.at(-2) ?? '').trim();
  const isTitle = (line: string) => line.length > 0 && line.length <= 60 && !line.includes('\n') && !/[.!?]$|https?:/.test(line);
  const label = /^[^:]{2,50}:/.exec(first)?.[0] ?? (paragraphs.at(-1)!.trimStart().includes('\n') && isTitle(first) ? first : '');
  return [label, isTitle(above) ? above : ''].filter(Boolean);
}

/** A date line of the client's history: "Jun 2026 - Nov 2026", "Nov 2021". */
const HISTORY_DATES = /^\s*[A-Z][a-z]{2} \d{4}(?:\s*[-–]\s*(?:[A-Z][a-z]{2} \d{4}|Present))?\s*$/;
/** Lines of the history that are no job title. */
const HISTORY_NOT_TITLE = /^\s*(?:client['’]s recent history|freelancers['’] reviews of the client|no feedback given|to freelancer\b|from .+ · rating|rating\b|billed:|fixed[- ]price|hourly|[\d.]+\s*$|view more|a job\s*$)/i;

/**
 * The titles of the client's own past jobs, from their history as the page shows it (the line over a date
 * line, or over "Rating 5.0 of 5") or from the freelancers' reviews betaU writes ("Title · Jan 2026 - Mar
 * 2026"). They often name the client's company or site: "Design for OnIndus", "SEO for Kallai.se" (12-21).
 */
export function historyTitles(text: string | null | undefined): string[] {
  const lines = String(text ?? '').split('\n').map((line) => line.trim());
  const titles: string[] = [];
  lines.forEach((line, i) => {
    if (!line || line.length > 150 || HISTORY_NOT_TITLE.test(line) || HISTORY_DATES.test(line)) return;
    const dotted = /^(.+?) · [A-Z][a-z]{2} \d{4}\b/.exec(line);
    if (dotted) titles.push(dotted[1]!);
    else if (HISTORY_DATES.test(lines[i + 1] ?? '') || /^Rating [\d.]+ of 5/.test(lines[i + 1] ?? '')) titles.push(line);
  });
  return [...new Set(titles)];
}

/** The client's site named in the titles of their own past jobs: "Website updates - theresortscollection.com" (12-21). */
export function websiteInHistory(history: string | null | undefined): string | null {
  const count = new Map<string, number>();
  for (const title of historyTitles(history)) {
    for (const link of title.matchAll(LINKS)) {
      const domain = domainOf(link[0].replace(/[.,;:!?'’]+$|['’]s$/g, ''));
      if (!domain || isSharedHost(domain) || /^(?:asp\.net|socket\.io|node\.js)$/.test(domain)) continue;
      // "Vibecode a Calendly Clone Using Neander.ai": a clone of someone else's, what it is built with.
      if (OTHER_BEFORE.test(title.slice(0, link.index))) continue;
      const root = rootDomain(domain);
      count.set(root, (count.get(root) ?? 0) + 1);
    }
  }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** The domain's name is the company's, give or take what domains add ("getopensocial" for "opensocial"). */
function namesDomain(core: string, names: string[]): boolean {
  return names.some((part) => {
    if (part === core) return true;
    const rest = core.startsWith(part) ? core.slice(part.length) : core.endsWith(part) ? core.slice(0, core.length - part.length) : null;
    return rest !== null && part.length >= 4 && (core.startsWith(part) ? DOMAIN_SUFFIX.test(rest) && rest.length <= 8 : DOMAIN_PREFIX.test(rest) && rest.length <= 5);
  });
}

/**
 * The client's own website in a job's description, or null. A link only counts
 * when the text says it is theirs ("About us: …", "Our website: …"), since many
 * descriptions also link to reference projects, examples, tools and competitors.
 * A domain in the job's title counts too ("Nordichilloutradio.com donation box
 * update"). The site itself is given, without a subdomain ("go.acme.com" → "acme.com").
 */
export function ownWebsite(description: string, company?: string | null, title?: string | null, history?: string | null): string | null {
  // 12-29: "my existing carpet cleaning website, .cleanlifecarpet.com, while": a stray dot before the site.
  const text = description.replace(/\*\*|__/g, '').replace(/(^|\s)\.(?=[a-z0-9-]{4,}\.(?:com|net|org|co|io)\b)/gi, '$1');
  const name = squashCompany(company);
  // 2026-12-18: "Trends & Technologies, Inc." and trends.com.ph: its first word, when a long one.
  const firstWord = squash((company ?? '').trim().split(/[\s,&]+/)[0]);
  const names = [...companyNames(company), ...(firstWord.length >= 5 ? [firstWord] : [])];
  const lines = text.split('\n');
  const lastLines = lines.map((line) => line.trim()).filter(Boolean).slice(-3);
  let best: { domain: string; score: number } | null = null;
  for (const link of text.matchAll(LINKS)) {
    const domain = domainOf(link[0].replace(/[.,;:!?]+$/, ''));
    if (!domain || isSharedHost(domain) || /^(?:asp\.net|socket\.io)$/.test(domain)) continue;
    const core = domainName(domain);
    const { named, before } = withoutName(text.slice(Math.max(0, link.index - 100), link.index), core);
    const line = before.slice(before.lastIndexOf('\n') + 1);
    const after = text.slice(link.index + link[0].length, link.index + link[0].length + 80);
    const headings = headingsAt(text, link.index);
    const underOther = headings.some((heading) => OTHER_HEADING.test(heading));
    const own = OWN_BEFORE.exec(before);
    const label = own?.[1] ?? '';
    // "our website" says whose it is; "website:" alone is theirs only when nothing around it says otherwise.
    const said = /\b(?:our|my|us|we)\b/i.test(label);
    // "We are building a clone like https://…": what stands between "we are" and the link decides.
    // "Our current site, for reference: …" (12-18) is theirs all the same.
    const between = said ? (own?.[2] ?? '').replace(/\bfor (?:your )?reference\b/gi, '') : (own?.[2] ?? '');
    const others = OTHER.test(between) || SOMEONES.test(before) || (/^we\b/i.test(label) && DOING.test(between));
    // "Website: …" at the line's start, and nothing after it on that line says the link is someone else's.
    const labelled = WEBSITE_LINE.test(line) && !OTHER_BEFORE.test(line.replace(WEBSITE_LINE, ''));
    const sentence = after.split(/[.!?\n]/)[0] ?? '';
    const rightBefore = !OTHER.test(sentence.slice(0, 40)) && OWN_RIGHT_BEFORE.some((re) => re.test(before));
    // The link opens a sentence and is what it is about: "Alliedcultures.org needs an upgrade".
    const subject = /(?:^|[.!?\n])\s*$/.test(before) && OWN_SUBJECT.test(after) && !OTHER.test(sentence);
    // 12-21: or alone on the very first line, as a heading ("Missionlabs.so").
    const alone = line.trim() === '' && /^\s*(?:\n|$)/.test(after) && (lastLines.includes(link[0].trim()) || text.trim().startsWith(link[0]));
    let score = 0;
    let bare = false;
    // The company's own name, or one of its names ("RoboSkill Inc. (FacilityOps AI)" and facilityops.ai).
    if ((name.length >= 3 && core === name) || namesDomain(core, names) || names.some((part) => part === squash(domain))) score = 4;
    // 12-23: "Grassfed (grsfd.ai) runs…": a sentence opening with a name, its site in brackets and what it does.
    else if (/(?:^|[.!?\n]\s*)\p{Lu}[\p{L}\d&'’-]*(?: \p{Lu}[\p{L}\d&'’-]*){0,4} \($/u.test(before) && /^\/?\) \p{Ll}+s\b/u.test(after) && !NOT_SITE_NAME.test(line)) {
      score = 2;
      bare = true;
    } else if (rightBefore) {
      score = 2;
      bare = true;
    } else if (others) score = 0;
    else if (own && (said || !(OTHER_BEFORE.test(line) || underOther))) score = 3;
    else if (labelled && !underOther) score = 3;
    else if (OTHER_BEFORE.test(before) || underOther) score = 0;
    else if (named && OWN_AFTER.test(after)) {
      score = 2;
      // "NRN (nrn.com.au) is an Australian energy company": the name, then its site in brackets.
      bare = /\(\s*$/.test(text.slice(Math.max(0, link.index - 3), link.index));
    } else if (OWN_APPOSITIVE.test(after) || subject) {
      score = 2;
      bare = true;
    } else if (headings.some((heading) => OWN_HEADING.test(heading))) score = 1;
    // 12-23: "We are a U.S. company specializing in trade exhibitions.\nwww.tntexpo.com".
    else if (line.trim() === '' && /^\/?\s*(?:\n|$)/.test(after) && /(?:^|\n)\s*(?:we are|we['’]re|our company) [^\n]*\n\s*$/i.test(before)) score = 2;
    // A link alone on one of the last lines, as under a signature ("www.jackpotjock.com").
    else if (alone) score = 1;
    // Without "https://" only where a label stands right before it, since "Node.js" and "Socket.io" look the same.
    // 12-21: "our new app for creators, vote.shopkitty.co", "We run a Shopify store (rogueraw.com.au)": said, then the link set off.
    // "inside our app Chromoly.io": the link right after "our app".
    const setOff = (/[,:(]\s*$/.test(between) && between.length <= 25) || (said && between.trim() === '');
    const bareOk =
      (score === 3 && (BARE_AFTER.test(before) || labelled || (/^we\b/i.test(label) && between.trim() === '') || setOff)) ||
      (score === 2 && bare) ||
      (score === 1 && alone && text.trim().startsWith(link[0]));
    if (score < 4 && !/^(?:https?:|www\.)/i.test(link[0]) && !bareOk) score = 0;
    if (score > 0 && (!best || score > best.score)) best = { domain, score };
  }
  // The job's title names the site it is about: "Minor edits to WordPress website, misophoniatreatment.com." (12-18).
  if ((!best || best.score < 2) && title && !OTHER.test(title)) {
    for (const link of title.matchAll(LINKS)) {
      const domain = domainOf(link[0].replace(/[.,;:!?]+$/, ''));
      if (domain && !isSharedHost(domain) && !/^(?:asp\.net|socket\.io|node\.js)$/.test(domain)) {
        best = { domain, score: 2 };
        break;
      }
    }
  }
  // 12-23: "working on the Player3.gg controller skin project" in a review, and the client is Player 3.
  if ((!best || best.score < 2) && names.length && history) {
    for (const link of history.matchAll(LINKS)) {
      const domain = domainOf(link[0].replace(/[.,;:!?'’]+$|['’]s$/g, ''));
      if (domain && !isSharedHost(domain) && namesDomain(domainName(domain), names)) return rootDomain(domain);
    }
  }
  // 12-21: the titles of the client's own past jobs ("Website updates - theresortscollection.com").
  if (!best || best.score < 2) {
    const past = websiteInHistory(history);
    if (past) return past;
  }
  return best ? rootDomain(best.domain) : null;
}

/** The company's name as the description writes it just before its link: "Apps Built With AI (https://appsbuiltwithai.com/)". */
export function companyByDomain(description: string, domain: string): string | null {
  const core = domainName(domain);
  if (core.length < 3) return null;
  for (const line of description.split('\n')) {
    const words = line.split(/\s+/);
    for (let start = 0; start < words.length; start += 1) {
      for (let count = 1; count <= 6 && start + count <= words.length; count += 1) {
        const text = words.slice(start, start + count).join(' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
        if (!/[/@]|\w\.\w/.test(text) && /^\p{Lu}/u.test(text) && squash(text) === core) return text;
      }
    }
  }
  return null;
}

const EMAIL = /[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;

/** A real address, not an image ("logo@2x.png") or a form's example. */
export function goodEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(email)) return null;
  if (/\.(png|jpe?g|gif|webp|svg|css|js)$/.test(email)) return null;
  if (/@(example|domain|email|yourdomain|yourcompany|company|test|sentry|wixpress)\.|@.*\.sentry\.|^(no-?reply|donotreply|your-?(name|email)|name|user|email|someone)@/.test(email)) return null;
  return email;
}

export function emailsIn(text: string): string[] {
  return [...new Set([...text.matchAll(EMAIL)].map((m) => goodEmail(m[0])).filter((e): e is string => e !== null))];
}

/** "info@", "sales@"…: the company's, not a person's. */
export const isGenericEmail = (email: string) =>
  /^(info|hello|hi|hey|contact|contacts|contactus|support|help|sales|team|admin|office|mail|email|enquir(y|ies)|inquir(y|ies)|careers?|jobs?|hr|hiring|recruiting|press|media|marketing|billing|accounts?|accounting|legal|privacy|security|service|services|customerservice|customercare|partners?|partnerships|webmaster|feedback|orders?|shop|general|connect|business|clients?|customers?|bookings?|reservations?|appointments?)@/.test(
    email,
  );

/** A phone number from a `tel:` link or structured data: kept as written, or null when it is not one. */
export function goodPhone(value: string): string | null {
  let text = value;
  try {
    text = decodeURIComponent(value);
  } catch {
    // Kept as it is.
  }
  text = text.replace(/^tel:/i, '').split(/[;,?]/)[0]!.trim();
  const digits = text.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15 || /^(\d)\1+$/.test(digits) || /[a-z]{3}/i.test(text)) return null;
  return text.replace(/\s+/g, ' ');
}

/** A LinkedIn profile or company link, without tracking; null for anything else. */
export function linkedinUrl(value: string, kind?: 'in' | 'company'): string | null {
  // Anywhere in the text: an AI writes "[Jorge](https://linkedin.com/in/…)", or a Google redirect around it.
  let text = value.trim();
  try {
    if (/%2F/i.test(text)) text = decodeURIComponent(text);
  } catch {
    // Kept as it is.
  }
  const m = /(?:^|[^a-z0-9.-])(?:https?:\/\/)?(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/(in|company)\/([^/?#\s&)\]"'<>,]+)/i.exec(text);
  if (!m || (kind && m[1]!.toLowerCase() !== kind)) return null;
  return `https://www.linkedin.com/${m[1]!.toLowerCase()}/${m[2]}`;
}

/** Who to write to, by job title: 3 CEO / founder / owner, 2 other chiefs and partners, 1 recruiting. 0: nobody asked for. */
export function titleRank(title: string | null | undefined): number {
  const t = title ?? '';
  if (/\b(founder|co-?founder|ceo|chief executive|owner|proprietor|managing director|president)\b/i.test(t) && !/\bvice[- ]president\b/i.test(t)) return 3;
  if (/\b(c[tomf]o|chief \w+ officer|(managing|founding|general) partner)\b/i.test(t)) return 2;
  if (/\b(recruit\w*|talent|hiring|human resources|hr)\b/i.test(t)) return 1;
  return 0;
}

/** A Markdown link with a web address: "[linkedin.com](https://…)". */
const MD_LINK = /\[([^\]]*)\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)/g;

/**
 * An AI's sentence, at most `max` letters as shown (its links' addresses not
 * counted). Its citations are Markdown links ("([linkedin.com](https://…))"): they
 * are kept whole, for the card to show as links, never cut in half. One that an
 * earlier limit cut ("([linkedin.com](https") has no address left: it goes.
 */
export function plainSentence(value: string, max = 300): string {
  const s = value
    .replace(/\s+/g, ' ')
    .trim()
    // A link cut off: "[text](https…" not closed before a space or the end, or "[text" at the end.
    .replace(/\s*\(?\[[^\]]*\]\((?![^)\s]*\))[^)\s]*(?=\s|$)/g, '')
    .replace(/\s*\(?\[[^\]]*$/, '')
    .replace(/\(\s*\)/g, '')
    .trim();
  // Text and links in turn: the text is cut at a word, a link is taken whole or not at all.
  const pieces: Array<{ text: string; link?: string }> = [];
  let last = 0;
  for (const m of s.matchAll(MD_LINK)) {
    pieces.push({ text: s.slice(last, m.index) }, { text: m[1] || m[2]!, link: m[0] });
    last = m.index + m[0].length;
  }
  pieces.push({ text: s.slice(last) });
  let shown = 0;
  let out = '';
  for (const piece of pieces) {
    if (shown + piece.text.length <= max) {
      out += piece.link ?? piece.text;
      shown += piece.text.length;
      continue;
    }
    if (!piece.link) {
      let cut = piece.text.slice(0, max - shown);
      const space = cut.lastIndexOf(' ');
      if (space > 0) cut = cut.slice(0, space);
      out += cut;
    }
    // A bracket opened and cut: it goes with what is in it.
    return `${out.replace(/\s*\((?![^)]*\))[^)]*$/, '').replace(/[\s,;:·(-]+$/, '')}…`;
  }
  return out;
}

/** The words of a sentence with links (`plainSentence`), without their addresses. */
export const linkText = (value: string) => value.replace(MD_LINK, (_, text: string, url: string) => text || url);

/** A part of a job title that names a team, not a company ("President, Board of Directors"). */
const TEAM_PART =
  /^(?:the )?(?:board|directors|(?:[\w&]+ )?(?:department|division|committee|team)|operations|marketing|sales|engineering|product|technology|finance|hr|human resources|business development|strategy|growth|r&d)$/i;
/** A description of a company, not its name ("Founder of a real estate startup"). */
const DESCRIBED = /^(?:a|an|my|our|his|her|their|several|multiple|various|two|three|many)\s/i;

/**
 * A job title split into the role and the company it names: "Founder, Kohabit",
 * "Co-founder & CEO at Kohabit", "CEO @ Kohabit (Montreal)", "Founder - Kohabit Inc."
 * → the role "Founder" (…) and the company "Kohabit". Only a role that is asked for
 * (`titleRank`) comes before the company; "Head of Product" and "VP of Sales" name none.
 * Null when the title names no company (an AI or a page writes the company there,
 * with the company field empty).
 */
export function splitTitle(title: string | null | undefined): { role: string; company: string } | null {
  const parts = (title ?? '')
    .split(/\s*,\s*|\s+(?:at|of)\s+|\s*@\s*|\s+[—–-]\s+|\s*[|()]\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
  const roles: string[] = [];
  for (const part of parts) {
    if (titleRank(part) > 0) {
      roles.push(part);
      continue;
    }
    if (!roles.length || TEAM_PART.test(part) || DESCRIBED.test(part) || part.length > 60 || part.split(/\s+/).length > 6) return null;
    const company = realCompany(part);
    return company ? { role: roles.join(', '), company } : null;
  }
  return null;
}

/** The company a job title names ("Founder, Kohabit" → "Kohabit"), or null. */
export const companyInTitle = (title: string | null | undefined) => splitTitle(title)?.company ?? null;

const looksLikeName = (text: string) =>
  /^\p{Lu}[\p{L}'’.-]*(\s+\p{Lu}[\p{L}'’.-]*){1,3}$/u.test(text) &&
  text.length <= 50 &&
  titleRank(text) === 0 &&
  !/\b(team|about|contact|our|the|read|more|learn|linkedin|profile|view|connect|meet|company|services?|marketing|sales|engineer(ing)?|design(er)?|develop(er|ment)|product|operations|manager|director|head|support|customer|lead|senior|vice|software|finance)\b/i.test(
    text,
  );

export interface PageFacts {
  emails: string[];
  phones: string[];
  companyLinkedin: string | null;
  companyName: string | null;
  people: Array<{ name: string; title: string | null; linkedin: string | null; email: string | null }>;
  /** Same-site pages worth reading next: contact, about, team. */
  next: string[];
}

/** What one page of the company's website says. */
export function readPage(html: string, pageUrl: string): PageFacts {
  const $ = cheerio.load(html);
  const emails = new Set<string>();
  const phones = new Set<string>();
  const people: PageFacts['people'] = [];
  const next = new Set<string>();
  let companyLinkedin: string | null = null;
  let companyName: string | null = null;
  const site = domainOf(pageUrl);

  // Structured data (schema.org): the company, its phone and its founder.
  const visit = (node: unknown, depth = 0): void => {
    if (depth > 6 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((item) => visit(item, depth + 1));
    const item = node as Record<string, unknown>;
    const type = [item['@type']].flat().join(' ');
    if (/Organization|Business|Corporation|Store|Service|ContactPoint/i.test(type)) {
      if (typeof item['telephone'] === 'string') {
        const phone = goodPhone(item['telephone']);
        if (phone) phones.add(phone);
      }
      if (typeof item['email'] === 'string') {
        const email = goodEmail(item['email'].replace(/^mailto:/i, ''));
        if (email) emails.add(email);
      }
      if (/Organization|Corporation|Business/i.test(type)) {
        if (!companyName && typeof item['name'] === 'string') companyName = item['name'].trim().slice(0, 100) || null;
        for (const link of [item['sameAs']].flat()) {
          if (typeof link === 'string') companyLinkedin ??= linkedinUrl(link, 'company');
        }
        for (const founder of [item['founder'], item['founders']].flat()) {
          const person = founder as { name?: unknown; jobTitle?: unknown; sameAs?: unknown } | undefined;
          const name = typeof founder === 'string' ? founder : person?.name;
          if (typeof name !== 'string' || !looksLikeName(name.trim())) continue;
          const profile = [person?.sameAs].flat().find((l): l is string => typeof l === 'string' && linkedinUrl(l, 'in') !== null);
          people.push({
            name: name.trim(),
            title: typeof person?.jobTitle === 'string' ? person.jobTitle : 'Founder',
            linkedin: profile ? linkedinUrl(profile, 'in') : null,
            email: null,
          });
        }
      }
    }
    Object.values(item).forEach((value) => visit(value, depth + 1));
  };
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      visit(JSON.parse($(el).text()));
    } catch {
      // Not valid JSON: the page itself is still read.
    }
  });

  $('script, style, noscript, svg').remove();
  // One line per element, so two blocks' texts do not run together.
  const lines = (el: Parameters<typeof $>[0]) =>
    $(el)
      .find('*')
      .addBack()
      .contents()
      .toArray()
      .filter((node) => node.type === 'text')
      .map((node) => ('data' in node ? String(node.data) : '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);

  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') ?? '').trim();
    if (/^mailto:/i.test(href)) {
      let address = href.slice(7).split('?')[0]!;
      try {
        address = decodeURIComponent(address);
      } catch {
        // Kept as it is.
      }
      const email = goodEmail(address);
      if (email) emails.add(email);
      return;
    }
    if (/^tel:/i.test(href)) {
      const phone = goodPhone(href);
      if (phone) phones.add(phone);
      return;
    }
    companyLinkedin ??= linkedinUrl(href, 'company');
    const profile = linkedinUrl(href, 'in');
    if (profile) {
      // The card around the link: the smallest block that names a person and little else.
      let box = $(el).parent();
      for (let up = 0; up < 4 && box.length > 0; up += 1, box = box.parent()) {
        const texts = lines(box[0]!);
        if (texts.join(' ').length > 600) break;
        const names = texts.filter(looksLikeName);
        if (names.length === 0) continue;
        if (names.length === 1) {
          const title = texts.find((t) => titleRank(t) > 0 && t.length <= 80) ?? null;
          const email = emailsIn(texts.join(' ')).find((e) => !isGenericEmail(e)) ?? null;
          people.push({ name: names[0]!, title, linkedin: profile, email });
        }
        break;
      }
      return;
    }
    const label = `${$(el).text()} ${href}`;
    if (/\b(contact|about|team|impressum|imprint|founder|leadership|people|company)\b/i.test(label.replace(/[-_/]/g, ' '))) {
      try {
        const url = new URL(href, pageUrl);
        url.hash = '';
        if (/^https?:$/.test(url.protocol) && domainOf(url.href) === site && url.href !== pageUrl) next.add(url.href);
      } catch {
        // Not a link.
      }
    }
  });
  for (const email of emailsIn(lines('body').join('\n'))) emails.add(email);
  if (!companyName) companyName = $('meta[property="og:site_name"]').attr('content')?.trim().slice(0, 100) || null;

  const rank = (url: string) => {
    const path = new URL(url).pathname;
    if (/\/(contact|contact-us|get-in-touch|impressum|imprint)(\.\w+)?\/?$/i.test(path)) return 0;
    return /\/(our-|the-)?(about|about-us|company|team|people|leadership|founders?|story)(\.\w+)?\/?$/i.test(path) ? 1 : 2;
  };
  return {
    emails: [...emails],
    phones: [...phones],
    companyLinkedin,
    companyName,
    people,
    next: [...next].sort((a, b) => rank(a) - rank(b)),
  };
}
