/**
 * What each paragraph of a letter is about, for the website look's cards (the user, 2026-12-22: "very long part of
 * How I'd build it, so make several parts: milestones if there are, or price, or availability… several cards").
 *
 * No AI: the words tell. Every sentence stays as the letter has it; the only words added are the short titles
 * ("Security", "Price"). A paragraph nothing tells about gets a card without a title, never a guessed one.
 */

/** Curly quotes as straight ones (for matching only). */
const straight = (text: string) => text.replace(/[’‘]/g, "'");

/** The sentences of a paragraph (a line break is a space). */
export function sentencesOf(text: string): string[] {
  return text
    .replace(/\s*\n\s*/g, ' ')
    .split(/(?<=[.!?])\s+(?=["'“‘(]?\p{Lu})/u)
    .map((one) => one.trim())
    .filter(Boolean);
}

// ------------------------------------------------------------------ time, price, availability

const COUNT = String.raw`(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|twelve)`;
const TIME = new RegExp(String.raw`\b${COUNT}(?:\s*(?:[-–—]|to)\s*${COUNT})?[\s-]*(?:(?:business|working|calendar)\s+)?(?:hours?|days?|weeks?|months?)\b`, 'i');
const TIME_ABOUT =
  /\b(?:estimate[ds]?|timeline|delivery|duration|turnaround)\b|\b(?:i|we|it|this|that|project|work|build|mvp|everything|version)\b.{0,80}\b(?:takes?|deliver(?:ed)?|finish(?:ed)?|complete[d]?|done|ready|live|launch(?:ed)?)\b/i;
const TIME_NOT = /\b(?:took|expires?|every|each|old|retention|history|previous(?:ly)?)\b/i;

const AMOUNT = String.raw`\d+(?:,\d{3})*(?:\.\d+)?\s?(?:[kK]\b)?`;
const MONEY = new RegExp(
  String.raw`(?:US|CA|AU)?[$£€]\s?${AMOUNT}(?:\s*(?:[-–—]|to)\s*(?:US|CA|AU)?[$£€]?\s?${AMOUNT})?(?:\s?(?:USD|EUR|GBP|AUD|CAD)\b)?(?:\s?(?:\/|per\s|an?\s)\s?(?:hour|hr|month|mo|week|day|year)\b)?`,
  'gi',
);
const HOURLY = /(?:\/|per\s|an?\s)\s?(?:hour|hr)\b/i;
const MONTHLY = /(?:\/|per\s|an?\s)\s?(?:month|mo|year)\b/i;
const MONEY_ABOUT = /\b(?:costs?|pric(?:e|ing)|budget|rate|fees?|quote|total|estimate[ds]?|fixed|charge|hosting|maintenance|retainer|usage)\b/i;
/** Amounts that are not what the work costs. */
const MONEY_NOT = /\b(?:sav(?:e[sd]?|ings?)|revenue|sales|spend(?:ing)?|raised|funding|payouts?|refunds?|your (?:ad|marketing|current|existing))\b/i;

const HOURS_A_WEEK = /\b\d+(?:\s*(?:[-–—]|to)\s*\d+)?\+?\s*(?:hours|hrs)\s*(?:an?|per|\/|each)\s*(?:week|day)\b/i;
const AVAILABLE =
  /\bi(?:'m| am|'d be| would be|'ll be) (?:\w+ )?available\b|\bmy (?:availability|time ?zone|working hours)\b|\bi (?:can|could|would|will) (?:be )?start(?:ing)? (?:right away|immediately|today|tomorrow|next|on|within|in|as soon|this (?:week|month)|mon|tues|wednes|thurs|fri)/i;
const MY_HOURS = /\bi(?:'m| am| can| could|'d| would|'ll| will)?\s+(?:be |fully |usually |currently )?(?:work|give|offer|commit|put in|available|do|overlap)\b/i;
const ASKS = /\b(?:call|chat|meet(?:ing)?|discuss|talk|interview)\b|\?/i;

interface Figures {
  time: string | null;
  money: string[];
  hours: string | null;
  available: boolean;
}

function figuresOf(sentence: string): Figures {
  const text = straight(sentence);
  const hours = MY_HOURS.test(text) ? (HOURS_A_WEEK.exec(text)?.[0] ?? null) : null;
  const time = !hours && TIME_ABOUT.test(text) && !TIME_NOT.test(text) ? (TIME.exec(text)?.[0] ?? null) : null;
  const amounts = MONEY_NOT.test(text) ? [] : [...text.matchAll(MONEY)].map((one) => one[0].trim());
  const money = MONEY_ABOUT.test(text) || (time && /\bfor\b/i.test(text)) ? amounts : amounts.filter((one) => HOURLY.test(one));
  return { time, money, hours, available: Boolean(hours) || (AVAILABLE.test(text) && !ASKS.test(text)) };
}

/** A card of the "Timeline, price and availability" section. */
export interface TermsCard {
  title: string;
  /** What it is about (the section's heading is made of these). */
  about: Array<'timeline' | 'price' | 'rate' | 'availability'>;
  /** The figures and their sentences; one row: a big figure over the text. */
  rows: Array<{ values: string[]; text: string }>;
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** "Timeline, price and availability". */
export const listed = (names: string[]) => upper(names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? ''));

/** A paragraph about when, how much or how many hours as a card; null: it is about something else. */
export function termsCard(paragraph: string): TermsCard | null {
  const label = /^[ \t]*[*_]*(total|budget|timeline|estimate|cost|price|rate|availability)[*_]*\s*:/i.exec(paragraph);
  // Written as lines ("Price: $4,000" / "Timeline: 3 weeks"): each line is a row.
  const lines = paragraph.split('\n').map((one) => one.trim()).filter(Boolean);
  const pieces = lines.length > 1 ? lines : sentencesOf(paragraph);
  const read = pieces.map((text) => ({ text, found: figuresOf(text) }));
  const tells = (one: { found: Figures }) => Boolean(one.found.time || one.found.money.length || one.found.available);
  const count = read.filter(tells).length;
  // One figure late in a long paragraph about something else does not make it the price.
  if (!count && !label) return null;
  if (!label && !tells(read[0]!) && count * 2 < read.length) return null;

  const money = read.flatMap((one) => one.found.money);
  const about: TermsCard['about'] = [];
  const names: string[] = [];
  if (read.some((one) => one.found.time) || /^timeline$/i.test(label?.[1] ?? '')) {
    about.push('timeline');
    names.push('timeline');
  }
  if (money.length) {
    const hourly = money.every((one) => HOURLY.test(one));
    about.push(hourly ? 'rate' : 'price');
    names.push(hourly ? 'rate' : money.every((one) => MONTHLY.test(one)) ? 'running costs' : 'price');
  }
  if (read.some((one) => one.found.available) || /^availability$/i.test(label?.[1] ?? '')) {
    about.push('availability');
    names.push('availability');
  }
  if (!about.length) {
    about.push('price');
    names.push('price');
  }

  const rows: TermsCard['rows'] = [];
  const single = count < 2;
  for (const { text, found } of read) {
    // Two amounts in one sentence: neither is "the" price, so the sentence speaks for itself.
    const values = [found.time, found.money.length === 1 ? found.money[0]! : null, found.hours].filter((one): one is string => Boolean(one));
    const last = rows[rows.length - 1];
    if (last && (single || !values.length)) {
      last.text += `${lines.length > 1 ? '\n' : ' '}${text}`;
      last.values.push(...values);
    } else rows.push({ values, text });
  }
  return { title: listed(names), about, rows };
}

// ------------------------------------------------------------------ one step after another

const FIRST = /^(?:first(?:ly)?,|to start,|i(?:'d| would|'ll| will) (?:start|begin|kick off)\b)/i;
const THEN = /^(?:then|next|after(?:wards| that)?|once|finally|last(?:ly)?,|second(?:ly)?,|third(?:ly)?,|from there|when (?:that|it|everything))\b/i;

/** "I'd start by … Then I'd … Once everything matches, …" as its steps (sentences kept); null: no such order. */
export function orderedSteps(paragraph: string): string[] | null {
  const sentences = sentencesOf(paragraph);
  if (!sentences.length || !FIRST.test(straight(sentences[0]!))) return null;
  const steps: string[] = [];
  for (const sentence of sentences) {
    if (!steps.length || THEN.test(straight(sentence))) steps.push(sentence);
    else steps[steps.length - 1] += ` ${sentence}`;
  }
  return steps.length > 1 ? steps : null;
}

// ------------------------------------------------------------------ how it would be built: a card per topic

export interface TopicCard {
  title: string | null;
  text: string;
}

/** The topics' titles and the words that tell them. */
const TOPICS: Array<[title: string, words: RegExp]> = [
  ['Ownership and access', /\bbelongs? to you(?:r)?\b|\byou(?:'d| would|'ll| will)? (?:fully )?own\b|\bownership\b|\brepositor(?:y|ies)\b|\byour own accounts?\b/gi],
  ['Documentation and handover', /\bdocument(?:s|ed|ation)?\b|\bhand-?over\b|\bwalkthrough\b|\btraining\b/gi],
  ['Sign-in and permissions', /\bauth(?:entication|orization)?\b|\blog-?in\b|\bsign-?in\b|\bSSO\b|\bOIDC\b|\bOAuth\b|\bMFA\b|\brole-based\b|\bpermissions?\b/gi],
  ['Security', /\bsecur(?:e|ity)\b|\bencrypt(?:ed|ion)?\b|\bcredentials?\b|\bsecrets?\b|\baudit\b|\bGDPR\b|\bHIPAA\b/gi],
  ['Hosting and releases', /\bstaging\b|\bdeploy(?:s|ed|ment|ments)?\b|\brollbacks?\b|\bCI\/CD\b|\bDocker\b|\bKubernetes\b|\bAWS\b|\bAzure\b|\bVercel\b|\bRailway\b|\bhosting\b|\breleases?\b/gi],
  ['Testing', /\btest(?:s|ed|ing)?\b|\bQA\b|\bedge cases?\b/gi],
  ['Payments', /\bpayments?\b|\bpayouts?\b|\bStripe\b|\bcheckout\b|\bledger\b|\binvoic(?:e|es|ing)\b|\brefunds?\b/gi],
  ['Reliability', /\bretr(?:y|ies)\b|\bbackups?\b|\bmonitoring\b|\balerts?\b|\bfailures?\b|\blogs?\b|\brecovery\b/gi],
  ['Speed', /\bcach(?:e|ed|ing)\b|\bperformance\b|\bspeed\b|\blatency\b|\bload times?\b/gi],
  ['AI', /\bLLMs?\b|\bGPT\b|\bClaude\b|\bOpenAI\b|\bAI\b|\bprompts?\b|\bRAG\b|\bembeddings?\b/gi],
  ['Tech stack', /\bReact(?: Native)?\b|\bNext\.?js\b|\bVue\b|\bAngular\b|\bNode(?:\.?js)?\b|\bPostgreSQL\b|\bPostgres\b|\bMongoDB\b|\bPython\b|\bDjango\b|\bFastAPI\b|\bLaravel\b|\bFlutter\b|\bSwift\b|\bKotlin\b|\bbackend\b|\bfrontend\b|\bTypeScript\b/gi],
  ['Integrations', /\bintegrat(?:e|es|ion|ions)\b|\bAPIs?\b|\bwebhooks?\b|\bconnectors?\b|\bn8n\b|\bZapier\b|\bsync(?:s|ed|ing)?\b/gi],
  ['Data', /\bdata(?:base|bases)?\b|\bschema\b|\btables?\b|\bqueries\b|\bmigrat(?:e|ion)\b/gi],
  ['Design', /\bUI\b|\bUX\b|\bFigma\b|\blayouts?\b|\bscreens?\b|\bwireframes?\b|\bresponsive\b/gi],
  ['Structure', /\bparts\b|\blayers?\b|\bmodules?\b|\barchitecture\b|\bstructure\b/gi],
];

/** "For authentication, …", "As for the payouts, …": its own words are the title. */
const OPENING = /^(?:for|on|as for|regarding)\s+(?:the\s+|your\s+|our\s+)?([\p{L}\d][\p{L}\d/&+.' -]{1,40}?),\s/iu;
const NO_TITLE =
  /^(?:that|this|these|those|it|both|each|all|any|every|me|us|now|more|most|\d|an?\s|what|which|top)|\b(?:teams?|company|business|project|cases?|needs?|use|example|instance|starters?|scope|days?|weeks?|months?|hours?|one|side|hand|price|note)$/i;
/** "Data reliability: …" or a short line over the text: the letter's own heading. */
const LABEL = /^[ \t]*[*_#]*[ \t]*((?!(?:i|my|we|here|note|so|and|but)\b)\p{L}[\p{L}\d/&+' -]{2,38}?)[*_]*(?::[*_]*\s+|[ \t]*\n)(?=\S)/iu;

/** A title with a capital, unless the word has its own writing ("n8n", "iOS"). */
const titled = (text: string) => (/^\p{Ll}+(?:[\s-]|$)/u.test(text) ? upper(text) : text);

function topicOf(paragraph: string, used: Set<string>): string | null {
  const text = straight(paragraph);
  const first = sentencesOf(text)[0]?.length ?? 0;
  let best: { title: string; score: number; at: number } | null = null;
  for (const [title, words] of TOPICS) {
    if (used.has(title.toLowerCase())) continue;
    let score = 0;
    let at = Infinity;
    for (const hit of text.matchAll(words)) {
      score += hit.index < 70 ? 3 : hit.index < first ? 2 : 1;
      at = Math.min(at, hit.index);
    }
    if (score >= 3 && (!best || score > best.score || (score === best.score && at < best.at))) best = { title, score, at };
  }
  return best?.title ?? null;
}

/** The paragraphs of "How I'd build it" as cards, a topic each. */
export function topicCards(paragraphs: string[]): TopicCard[] {
  const cards: TopicCard[] = [];
  const used = new Set<string>();
  for (const paragraph of paragraphs) {
    const last = cards[cards.length - 1];
    // "This keeps…" goes on with the paragraph before it.
    if (last && /^(?:this|that|these|those|it|they|both)\b/i.test(paragraph)) {
      last.text += `\n\n${paragraph}`;
      continue;
    }
    let title: string | null = null;
    let text = paragraph;
    const label = LABEL.exec(paragraph);
    if (label && label[1]!.trim().split(/\s+/).length <= 5 && !used.has(label[1]!.trim().toLowerCase())) {
      title = titled(label[1]!.trim());
      text = paragraph.slice(label[0].length);
    } else {
      const opening = OPENING.exec(straight(paragraph))?.[1]?.trim();
      const own = opening && opening.split(/\s+/).length <= 4 && !NO_TITLE.test(opening) ? titled(opening) : null;
      title = own && !used.has(own.toLowerCase()) ? own : topicOf(paragraph, used);
    }
    // A short line nothing tells about belongs to the card before it.
    if (!title && last && text.length <= 120) {
      last.text += `\n\n${text}`;
      continue;
    }
    if (title) used.add(title.toLowerCase());
    cards.push({ title, text });
  }
  return cards;
}
