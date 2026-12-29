/**
 * The words of the Proposal tab (UPWORK-PROPOSAL-PLAN.md part A):
 * - the four steps' default prompts;
 * - the question romva sends: the user's instruction, then the data romva adds
 *   every time, so a prompt can never forget the job;
 * - how the result is read from an answer;
 * - the free check (no AI) of a proposal's text.
 *
 * Step 1 searches the web for public solutions that match the job (since
 * 2026-12-07, the user's wish: no portfolio); the user ticks one or two, and
 * step 2 gets them as "Past project". Step 2 also gets the client's name and
 * location (2026-12-17), never an email, phone or LinkedIn, and the bidder
 * (2026-12-18), whose name romva puts under the sign-off. Steps 2–4 answer
 * with a title (the email subject) on their first line.
 */
import type { ProposalStep } from './methods.js';
import { PROPOSAL_RULE } from './proposal-rule.js';

export const STEP_TITLES: Record<ProposalStep, string> = {
  1: 'Reference work',
  2: 'Write proposal',
  3: 'Hand-written',
  4: 'Anti-spam',
};

/**
 * Step 4's default prompt (2026-12-21, the user's wish): the "Gmail & Google deliverability playbook" (a Gemini
 * search result the user pasted) made for the last card. Only its rules for the text: the answer is still the
 * proposal alone (romva's format lines), not the playbook's report, score and two versions; DNS, warm-up and the
 * sending pace are the mail side's (PLAN.md §6, §7). Step 2's own parts stay (the client's first-line phrase, the
 * 🟢 hook, the site and store lines, the sign-off), and romva adds the footer and the unsubscribe line itself.
 * Kept as text with no backticks and no "${", so it stays a plain template.
 */
const ANTI_SPAM_PROMPT = `
You are the last check before this proposal reaches the client, on Upwork or by email (Gmail, Outlook). Make it pass their spam filters and read as one person's note to one client. Gmail's filter reads the meaning, not only the words: disguised words, fancy letters and hype get caught.

Fix only what is listed below and change as little as you can: keep every other word, fact, number, name and link as it is. Same length or shorter. If nothing needs a fix, give it back unchanged. Check silently: no report, score, notes or second version.

Keep as they are:
- a short phrase alone on the first line (the client asked the proposal to start with it), even in capitals;
- the 🟢 marks around the hook;
- the site and store link lines (their links cleaned only as in 7);
- the greeting, the sign-off line and the name with it.

Take out or fix:
1. Disguised text: letters styled with Unicode (mathematical bold or italic, circled or full-width letters), look-alike letters from other alphabets, hidden zero-width characters, spaced or masked words (F-R-E-E, c@sh). Use plain keyboard characters.
2. Shouting: words in ALL CAPS for emphasis (acronyms such as API, iOS, SQL, AWS, MVP stay, and so does the first-line phrase), "!!!" or "???", more than one "!" in the whole letter, and emojis or decorative symbols other than the 🟢 marks (✅ 🚀 🔥 ★ ➤ ✔).
3. Sales-pitch spam words: free, 100%, guaranteed, risk-free, no risk, best price, cheap, discount, double your revenue, act now, limited time, last chance, urgent, expires, click here, buy now, winner, $$$. A plain technical fact stays (for example "Firebase's free tier").
4. Hype and AI filler: "I hope this email finds you well", "delve", "game-changer", "synergy", "cutting-edge", "seamless", empty praise, "I'm the perfect fit", and sentences that could go into anyone's proposal.
5. Repeats and leftovers: the same sentence or point twice, one keyword again and again, lists of keywords or skills, template placeholders ([Client name], {first_name}, X%, TBD): reword the sentence without them.
6. Contact or payment outside Upwork: email addresses, phone numbers, Skype, WhatsApp, Telegram, "contact me at", paying outside Upwork.
7. Links: add none. Take out link shorteners (bit.ly, tinyurl, t.co), tracking parts (?utm_...), links to a bare IP address and a link given twice. A link hidden under other words, such as [my site](https://...), becomes the address itself.
8. Attachments: nothing is attached, so no "see attached" or "I attached my CV".
9. Pressure: fake urgency or scarcity ("only 2 spots left", "reply today"). If the closing pushes (book a call now, hire me today), make it one easy question the client can answer in a line.
10. Layout: plain text, no markdown marks (** __ # >), no HTML, no tables; a list uses a plain "-". The "### Screening questions" frame stays as it is.
11. Nothing added at the end: no unsubscribe line, footer, postal address or signature block. romva adds what an email needs.

The title is the email subject: honest and specific to this job, at most 55 characters, in sentence case, no "Re:" or "Fwd:", no ALL CAPS words (acronyms are fine), no "!", no emoji, no price or "$", no urgency or hype words, and it matches what the letter says.
`.trim();

export const DEFAULT_PROMPTS: Record<ProposalStep, string> = {
  1:
    'Search the web for the 5 live products that best match what this job asks to build, the best match first: real, launched apps ' +
    'or websites people use today (not open-source code, demos or tutorials). If the job is a mobile app (iOS and/or Android), pick ' +
    'apps that are live in the stores and give their Google Play and Apple App Store links as well as their website. For each: its ' +
    'name, what it is and its country, and its links. Only real pages you found: never make up a link.',
  // The user's proposal_rule.md, made for romva (2026-12-11): see proposal-rule.ts.
  2: PROPOSAL_RULE,
  3:
    'Rewrite this proposal so it reads like I typed it myself: plain words, short and long sentences mixed, no em dashes, no ' +
    '"delve / leverage / I hope this finds you well", no bold, no bullet symbols unless the job asked for a list. Also take out ' +
    'every spam content: email, phone, Skype / WhatsApp / Telegram, "contact me at", repeated sentences, keyword lists, ALL CAPS, ' +
    'flattery, fake urgency, template lines. Keep every fact, number and link to my work. Same length or shorter. ' +
    'Write it as plain text in your chat answer, not in a writing box, canvas or document.',
  // The Gmail & Google deliverability playbook, made for the last card (2026-12-21): see ANTI_SPAM_PROMPT.
  4: ANTI_SPAM_PROMPT,
};

/** The longest prompt a user may save: step 2's default (the proposal rule) is about 17,000 characters, with room for one's own. */
export const PROMPT_MAX = 30_000;

/**
 * The HTML email's built-in system prompt (the HTML Style tab's AI option, 2026-12-17): the AI makes the email in
 * the style given from the final letter, keeping its words; romva adds the footer itself.
 */
export const DEFAULT_HTML_PROMPT =
  'Turn this proposal into an HTML email in the style given below. Keep every word of the letter exactly as it is and in the same ' +
  'order: change only how it looks. Follow the style\'s layout, colors and fonts, and fill its places ({{title}}, {{body}}, ' +
  '{{bidder}}…) with the parts given. Make a paragraph of each paragraph of the letter and keep its line breaks; links stay ' +
  'clickable. Use simple email-safe HTML: inline styles, tables for layout when needed, no scripts, no forms, no external CSS or ' +
  'fonts, and no images but the style\'s own. Do not add a footer, an address or an unsubscribe line: romva adds them. Answer with ' +
  'the whole HTML document.';

/** The AI's website design and free design (PLAN.md §4, 2026-12-19): an email that looks like a small website. */
export const DEFAULT_WEBSITE_PROMPT =
  'Design this proposal as a modern HTML email that looks like a small website, not a letter: a hero at the top (a ' +
  'table cell with the hero background picture given, as background="…" and background-image, the brand\'s dark color ' +
  'behind it; the logo or the sender\'s name, the title, the greeting and the first paragraph in white over it), then ' +
  'the rest of the letter split into sections with short headings (work done before, how it would be built, the plan ' +
  'or milestones, the timeline, price and availability, the next step as a colored band; only those the letter has). ' +
  'The work done before, with the cards of the works given, is always the first section, right under the hero. ' +
  'Never leave a long block of text: "how it would be built" is small cards, two a row, one per topic with a short ' +
  'title; each milestone or step is its own numbered card with its price and time as chips; the timeline, the price, ' +
  'the running costs and the availability are cards with the figure big over its sentence. Use white and soft backgrounds by turns, cards for the works given ' +
  '(picture, name, caption, one line, a "View" button), and one clear call-to-action button (the booking link when ' +
  'there is one, else a reply). Keep every sentence of the letter with the same words, in the same order inside a section; you may ' +
  'add only headings (at most 6 words each), button labels and the cards\' short lines. Never invent experience, ' +
  'numbers, clients, skills or links: use only the letter, the works and the links given, with their captions as ' +
  'given. Use only the pictures given (their https links). Use the brand\'s colors, font and button shape. Make it ' +
  'email-safe: tables for layout, 600px wide, inline styles, no scripts, no forms, no outside CSS or web fonts, alt ' +
  'text on every picture, readable on a phone. Do not add a footer, an address or an unsubscribe line: romva adds ' +
  'them. Answer with the whole HTML document.';

/**
 * The follow-up email (user, 2026-12-20: "Send again" writes a follow-up message, with a default prompt): a short
 * reminder to a client who has not answered the proposal email.
 */
export const DEFAULT_FOLLOWUP_PROMPT =
  'Write a short follow-up email to a client who has not answered the proposal email below. 50–110 words, plain text, ' +
  '2–3 short paragraphs. Greet them the same way the first email did ("Hi <name>,"). Remind them of the proposal in one ' +
  'sentence, then add one new, useful point about their job (a question, a first step or a small idea): never repeat ' +
  'the first email. End with one easy ask (a short call or a reply), a sign-off and the bidder\'s name. Polite and ' +
  'low-pressure: no "just checking in" or "bumping this", no urgency, no discounts. Never invent experience, numbers, ' +
  'clients or links: use only the first email and the job. No subject line, no title, no markdown.';

/** The Reply tab (user, 2026-12-28): a normal reply to a client who wrote back. */
export const DEFAULT_REPLY_PROMPT =
  'You help me answer a client who replied to my proposal. A reply is a normal, short email: 30–120 words, plain text, ' +
  'friendly and to the point, like a person typed it. Greet the client by name when it is known. Answer every question ' +
  'they asked, then end with one clear next step (a call, a detail you need, or the start) and a sign-off with my name. ' +
  'Write in the language of the client\'s email. No subject line, no markdown, no filler such as "I hope this email finds you well".';

/** What the AI is given for a follow-up: the prompt, the first email, the job and how long ago it went. */
export function followUpQuestion(input: {
  prompt: string;
  first: { subject: string; letter: string | null; sentAt: Date; to: string };
  followUps: number;
  bidder: string | null;
  bidderCountry: string | null;
  job: { title: string; description: string | null };
  client: string | null;
}): string {
  const days = Math.max(0, Math.round((Date.now() - input.first.sentAt.getTime()) / 86_400_000));
  return [
    input.prompt.trim(),
    ANSWER_FORMAT,
    `### The first email (sent ${days ? `${days} day${days > 1 ? 's' : ''} ago` : 'today'} to ${input.first.to})\nSubject: ${input.first.subject}\n\n${(input.first.letter ?? '').slice(0, 4000) || 'not kept'}`,
    input.followUps ? `### Follow-ups sent already\n${input.followUps}: write something new, shorter than before.` : null,
    `### The bidder\n${input.bidder?.trim() || 'not given'}${input.bidderCountry?.trim() ? ` (${input.bidderCountry.trim()})` : ''}`,
    `### The client\n${input.client?.trim() || 'not known'}`,
    `### The job\n${input.job.title}\n${(input.job.description ?? '').slice(0, 2500)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** What the HTML email is made of (the AI option). */
export interface HtmlData {
  styleHtml: string;
  subject: string;
  letter: string;
  bidder: string | null;
  bidderCountry: string | null;
  client: string | null;
  clientLocation: string | null;
}

/** The AI option's question: the system prompt, how to answer, then the style and the parts. */
export function htmlQuestion(prompt: string, data: HtmlData): string {
  const or = (value: string | null | undefined) => value?.trim() || 'not known';
  return [
    prompt.trim(),
    ANSWER_FORMAT,
    `### The style (HTML)\n${cut(data.styleHtml, 60_000)}`,
    `### The title\n${data.subject}`,
    `### The letter\n${cut(data.letter, 12_000)}`,
    `### The sender\n${or(data.bidder)} (sign with the name only: romva's footer adds the name and country)`,
    `### The client\n${or(data.client)}, ${or(data.clientLocation)}`,
  ].join('\n\n');
}

/**
 * The HTML in an answer: what is between the markers, without a code block or the AI page's labels ("html",
 * "Copy code"), from its first tag to its last. None: "".
 */
export function htmlResult(answer: string): string {
  let text = String(answer ?? '').replace(/\r\n?/g, '\n');
  const begin = /={2,}\s*BEGIN\s*={2,}/i.exec(text);
  if (begin) text = text.slice(begin.index + begin[0].length);
  const end = /={2,}\s*END\s*={2,}/i.exec(text);
  if (end) text = text.slice(0, end.index);
  const first = text.search(/<(?:!doctype|html|head|body|div|table|p|center|section|main)\b/i);
  const last = text.lastIndexOf('>');
  if (first < 0 || last <= first) return '';
  return text.slice(first, last + 1).trim();
}

/** An HTML piece with a real tag in it (not a lone "<!doctype html>"). */
export const hasEmail = (html: string): boolean => /<[a-z]/i.test(html);

/** Between the designs in step 5's text (PLAN.md §4: free design makes several). */
export const DESIGN_SPLIT = '\n<!--romva:design-->\n';

/**
 * The HTML documents in an answer (free design, 2026-12-19): parts after "===DESIGN n===" lines, else each
 * <!doctype>/<html> document. At most 3; one document: a list of one.
 */
export function htmlDesigns(answer: string): string[] {
  let text = String(answer ?? '').replace(/\r\n?/g, '\n');
  const begin = /={2,}\s*BEGIN\s*={2,}/i.exec(text);
  if (begin) text = text.slice(begin.index + begin[0].length);
  const end = /={2,}\s*END\s*={2,}(?![\s\S]*={2,}\s*END\s*={2,})/i.exec(text);
  if (end) text = text.slice(0, end.index);
  const marked = text.split(/={2,}\s*DESIGN\s*\d*\s*={2,}/i).slice(1);
  // One document is "<!doctype html>" + "<html>" (2026-12-20: splitting at both made design 1 an empty doctype):
  // split before each doctype when there is one, else before each <html>.
  const parts = marked.length ? marked : text.split(/<!doctype html/i.test(text) ? /(?=<!doctype html)/i : /(?=<html\b)/i);
  return parts
    .map((part) => htmlResult(part))
    .filter(hasEmail)
    .slice(0, 3);
}

/** Step 5's text: one HTML document, or several (free design) joined with DESIGN_SPLIT. */
export function htmlStepResult(answer: string): string {
  const designs = htmlDesigns(answer);
  return designs.length > 1 ? designs.join(DESIGN_SPLIT) : htmlResult(answer);
}

/** Upwork's cover-letter limit (characters), as the plan has it: to confirm on a live page. */
export const COVER_LETTER_LIMIT = 5000;

// ------------------------------------------------------------------ the data romva adds

export interface PortfolioItem {
  title: string;
  link: string | null;
  description: string | null;
  skills: string[];
  /** A picture of it for the email's work cards (PLAN.md §4: an https link, often a romva mail picture). */
  image?: string | null;
}

export interface ProposalJob {
  title: string;
  description: string;
  skills: string[];
  pay: string | null;
  category: string | null;
  experience: string | null;
  duration: string | null;
  workload: string | null;
  location: string | null;
}

export interface StepData {
  job: ProposalJob;
  /**
   * Step 2's "Past project:" (only when "Use value" is on): the links of the step-1 products the user ticked,
   * or all of card 1 when the user typed or edited it (2026-12-17).
   */
  reference?: string | null;
  /** Step 2's "Client info:" (2026-12-17): the client's name and location (null: not known). */
  client?: { name: string | null; location: string | null } | null;
  /** Step 2's "Bidder:" (2026-12-18): who sends the proposal (no name: none chosen). */
  bidder?: { name: string | null; country: string | null; rate?: string | null } | null;
  /** Steps 3 and 4: the text to work on (step 2's result, step 3's result), and its title. */
  before?: string | null;
  beforeSubject?: string | null;
}

/** The job's screening questions as saved (null: betaU has not read them yet; []: none). */
export function questionsOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((q): q is string => typeof q === 'string' && q.trim() !== '').map((q) => q.trim());
}

// ------------------------------------------------------------------ the screening answers, after the proposal

/** The line between the cover letter and the answers to the screening questions. */
export const SCREENING_HEADING = '### Screening questions';
const HEADING_LINE = /^[ \t]*#{2,4}[ \t]*Screening questions[ \t]*:?[ \t]*$/im;
const QUESTION_LINE = /^[ \t]*\**Q(\d{1,2})[:.)]\**[ \t]*(.*)$/;

/** Steps 3 and 4 keep the answers' frame as it is. */
export const KEEP_SCREENING =
  `The text ends with the answers to the job's screening questions. Keep the line "${SCREENING_HEADING}" and each "Q1: …" line exactly as they are; ` +
  'work only on the text under them, the same way as on the proposal.';

export interface ScreeningAnswer {
  n: number;
  question: string;
  answer: string;
}

/** A proposal's text: the cover letter, and the screening answers after it (none: the whole text is the letter). */
export function splitProposal(text: string | null | undefined): { letter: string; answers: ScreeningAnswer[] } {
  const value = String(text ?? '').replace(/\r\n?/g, '\n');
  const heading = HEADING_LINE.exec(value);
  if (!heading) return { letter: value.trim(), answers: [] };
  const letter = value.slice(0, heading.index).trim();
  const answers: ScreeningAnswer[] = [];
  for (const line of value.slice(heading.index + heading[0].length).split('\n')) {
    const q = QUESTION_LINE.exec(line);
    if (q) answers.push({ n: Number(q[1]), question: q[2]!.trim(), answer: '' });
    else if (answers.length) answers[answers.length - 1]!.answer += `${line}\n`;
  }
  return { letter, answers: answers.map((a) => ({ ...a, answer: a.answer.trim() })) };
}

/** The frame of the answers (the heading, the "Q1:" lines): [start, end) of each, left alone by the check and the clean. */
function frameRanges(text: string): Array<[number, number]> {
  const heading = HEADING_LINE.exec(text);
  if (!heading) return [];
  const out: Array<[number, number]> = [[heading.index, heading.index + heading[0].length]];
  let at = heading.index + heading[0].length;
  for (const line of text.slice(at).split('\n')) {
    if (QUESTION_LINE.test(line)) out.push([at, at + line.length]);
    at += line.length + 1;
  }
  return out;
}

const cut = (text: string | null | undefined, max: number) => {
  const value = String(text ?? '').trim();
  return value.length > max ? `${value.slice(0, max).trimEnd()} …(cut)` : value;
};

const lines = (rows: Array<[string, string | number | boolean | null | undefined]>) =>
  rows
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([label, value]) => `${label}: ${typeof value === 'boolean' ? (value ? 'yes' : 'no') : value}`)
    .join('\n');

function jobBlock(job: ProposalJob): string {
  const facts = lines([
    ['Title', job.title],
    ['Pay', job.pay],
    ['Skills', job.skills.join(', ')],
    ['Category', job.category],
    ['Experience', job.experience],
    ['Duration', job.duration],
    ['Hours', job.workload],
    ['Location', job.location],
  ]);
  return `### The job\n${facts}\nDescription:\n${cut(job.description, 12_000) || '(none)'}`;
}

/** Step 1's list, so each solution can be ticked for step 2 (the user's own prompt cannot break it). */
export const REFERENCE_FORMAT =
  'Search the web for them. Write each product as a numbered item: a line "1. Name — what it is (country)", then one line per link: ' +
  '"Website: <link>", and for a mobile app also "Google Play: <link>" and "Apple App Store: <link>" (leave out a store it is not in), ' +
  'and nothing else: no "Why" line, no reason, no source, no "?utm_…" part in a link. One item per product, nothing between the items.';

/**
 * Step 2's data, the user's template (2026-12-17): the job description after
 * "JD:", the client's name and location after "Client info:", the bidder after
 * "Bidder:" (2026-12-18, when one is chosen), and card 1's value after "Past
 * project:" (only with Use value). Nothing else. Until 2026-12-17: the links
 * after a "--" line, and "jd is `…`".
 */
export function stepTwoData(data: Pick<StepData, 'job' | 'client' | 'reference' | 'bidder'>): string {
  const name = data.client?.name?.trim() || 'name not known';
  const location = data.client?.location?.trim() || 'location not known';
  const lines = [`JD: ${cut(data.job.description, 12_000)}`, '', `Client info: ${name}, ${location}`];
  const bidder = data.bidder?.name?.trim();
  if (bidder) lines.push('', `Bidder: ${[bidder, data.bidder?.country?.trim()].filter(Boolean).join(', ')}`);
  // The bidder's hourly rate (2026-12-21, Run all's pop-up): the proposal states it.
  const rate = bidder ? data.bidder?.rate?.trim() : '';
  if (rate) lines.push('', `Hourly rate: ${rate}`);
  const value = String(data.reference ?? '').trim();
  if (value) lines.push('', `Past project:${value.includes('\n') ? '\n' : ' '}${cut(value, 6000)}`);
  return lines.join('\n');
}

/** Step 2 (the user, 2026-12-17): the proposal must name the client and their location. */
export const CLIENT_FORMAT =
  'Address the client once by the name in "Client info" (when it says "name not known", use no name), and mention their location ' +
  'once in a natural way (when it is known). It is the client\'s location, never yours.';

/**
 * Step 2 (2026-12-18): who writes. The AI signed as a freelancer the job named (one the client invited) instead of
 * the bidder; romva puts the bidder's name under the sign-off itself (withSignOff).
 */
export const BIDDER_FORMAT =
  'You are the freelancer after "Bidder:" and write as them. Another freelancer named in the JD (for example one the client ' +
  'invited) is someone else: never write or sign as them.';
/** Step 2 (2026-12-21): the bidder's hourly rate, when one is given. */
export const RATE_FORMAT = 'State the rate after "Hourly rate:" once in the proposal, as it is written there. Never another rate.';
export const NO_BIDDER_FORMAT =
  'A freelancer named in the JD (for example one the client invited) is someone else, not you: never write or sign as them, and ' +
  'put no name under the sign-off.';

/** Steps 2–4 (2026-12-17): the proposal's title, the subject of the email to the client, as the result's first line. */
export const TITLE_FORMAT =
  'Before the proposal, the result starts with one line "Title: <a short, specific title for this proposal, as an email subject to the client>", ' +
  'then a blank line. No "Re:" and nothing misleading.';

/** Steps 3 and 4: the title of the step before comes with the text, and is kept or made better the same way. */
export const KEEP_TITLE =
  'Before the proposal, the result starts with one line "Title: <the title>": the title given below, made better the same way as the ' +
  'proposal (or kept), then a blank line.';

/** "Title: …", "**Subject:** …": the title line at the top of a result. */
const TITLE_LINE = /^[ \t]*[*_#>]*[ \t]*(?:title|subject)[ \t]*[*_]*[ \t]*[:：][ \t]*[*_]*[ \t]*(.*?)[ \t]*[*_]*[ \t]*$/i;

/** A label of the AI page's box read with the answer ("Writing", "Email draft"): one or two words alone on a line. */
const BOX_LABEL_LINE = /^[ \t]*[*_#]*[ \t]*[A-Za-z]{2,12}(?:[ \t]+[A-Za-z]{2,12})?[ \t]*[*_]*[ \t]*$/;

/**
 * Steps 2–4 (2026-12-17): the title at the top of a result, and the text
 * without it. None there: the text as it is, and no title. A box label above
 * the title (2026-12-18: ChatGPT's "Writing" box) goes with it.
 */
export function splitTitle(text: string | null | undefined): { subject: string | null; text: string } {
  const value = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  const lines = value.split('\n');
  const filled = lines.flatMap((line, i) => (line.trim() ? [i] : [])).slice(0, 3);
  const at = filled.findIndex((i) => TITLE_LINE.test(lines[i]!));
  if (at < 0 || !filled.slice(0, at).every((i) => BOX_LABEL_LINE.test(lines[i]!))) return { subject: null, text: value };
  const first = filled[at]!;
  const subject = TITLE_LINE.exec(lines[first]!)![1]!.replace(/^["“'*_\s]+|["”'*_\s]+$/g, '').trim().slice(0, 200);
  return { subject: subject || null, text: lines.slice(first + 1).join('\n').trim() };
}

/** How many solutions step 2 may get: the user ticks one or two (the best match is ticked at first). */
export const PICKS_MAX = 2;

/** How every answer must be given: the result alone, between two lines romva finds. */
export const ANSWER_FORMAT = 'Answer with the result only, between a line ===BEGIN=== and a line ===END===. Nothing before or after them.';

/**
 * Steps 2–4 (the user, 2026-12-12: "I only want the proposal"): the result is the
 * letter the client reads, even when a prompt asks for parts or sections.
 */
export const PROPOSAL_ONLY =
  'The result is only the proposal, exactly as the client will read it: no section letters or headings (like "A) Hook Sentence" or ' +
  '"B) Past Projects"), no notes, comments or explanations to me. The proposal ends with a sign-off line such as "Best Regards".';

/** What romva adds when a proposal has no sign-off (the user, 2026-12-12); with a bidder, their name goes under it. */
export const SIGN_OFF = 'Best Regards';

/** The start of a sign-off line: "Best Regards", "Kind regards,", "Warm regards from", "Sincerely", "Thanks again,"… */
const SIGN_OFF_START =
  /^[ \t]*[*_]*(?:(?:best|warm|warmest|kind|kindest)(?:[ \t]+(?:regards|wishes))?|regards|sincerely|yours[ \t]+(?:truly|sincerely)|warmly|cheers|(?:many[ \t]+)?thanks(?:[ \t]+again)?|thank[ \t]+you(?:[ \t]+again)?|with[ \t]+thanks|all[ \t]+the[ \t]+best|respectfully)\b/i;

/** A sign-off line: it starts so, with 40 characters at most after that ("Thanks for your time, Sarah!"). */
export function isSignOff(line: string): boolean {
  const start = SIGN_OFF_START.exec(line);
  return Boolean(start) && line.slice(start![0].length).trimEnd().length <= 40;
}

/** A person's name: one to four words, each starting with a capital ("Loieto", "Ana-María López", "J. Smith"). */
const NAME = String.raw`[\p{Lu}\p{Lt}\p{Lo}][\p{L}\p{M}.'’-]*(?:[ \t]+[\p{Lu}\p{Lt}\p{Lo}][\p{L}\p{M}.'’-]*){0,3}`;
/** A line that is only a name. */
const NAME_LINE = new RegExp(String.raw`^[ \t]*[*_]*${NAME}[ \t]*[.,!]?[*_]*[ \t]*$`, 'u');
/** The name after a sign-off, on its line: "Best Regards, Loieto", "Thanks – Ana", "Warm regards from Loieto". */
const NAME_AFTER = new RegExp(String.raw`^([*_]*(?:[ \t]*[,–—-][ \t]*|[ \t]+[Ff]rom[ \t]+))(${NAME})[ \t]*[.!]?[*_]*[ \t]*$`, 'u');
/** "P.S. …": a postscript, kept after the sign-off. */
const POSTSCRIPT = /^[ \t]*[*_]*P\.?[ \t]?S\b/i;

/** A short line under a sign-off: a name, a title, a link (not a sentence). */
function isUnder(line: string): boolean {
  const text = line.trim();
  return text.length <= 60 && text.split(/\s+/).length <= 6 && (!/[.?!:]$/.test(text) || NAME_LINE.test(text));
}

/**
 * The sign-off that ends `lines` before `end`: its line, then at most 3 short lines under it (blank lines between
 * are fine). A short line ending with a comma counts too when a name is under it ("Looking forward to it,\nLoieto").
 */
function signOffBefore(lines: string[], end: number): { at: number; under: number[] } | null {
  const under: number[] = [];
  for (let i = end - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    if (isSignOff(line)) return { at: i, under: under.reverse() };
    const top = under[under.length - 1];
    if (top !== undefined && /,[*_ \t]*$/.test(line) && line.trim().length <= 60 && NAME_LINE.test(lines[top]!)) return { at: i, under: under.reverse() };
    if (under.length >= 3 || !isUnder(line)) return null;
    under.push(i);
  }
  return null;
}

/** The name on a sign-off's own line, and where it is. */
function nameAfter(line: string): { name: string; start: number; end: number } | null {
  const start = SIGN_OFF_START.exec(line);
  const match = start ? NAME_AFTER.exec(line.slice(start[0].length)) : null;
  if (!start || !match) return null;
  const at = start[0].length + match[1]!.length;
  return { name: match[2]!, start: at, end: at + match[2]!.length };
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];

/**
 * Steps 2–4: the cover letter ends with a sign-off and, with a bidder, their name under it (2026-12-18: the AI
 * signed as a freelancer the job named, and romva's check, reading only the last line, added a second "Best
 * Regards"). No sign-off: romva adds "Best Regards" (and the name). Another name under the sign-off, or on its
 * line, becomes the bidder's, except the client's ("Thanks, Sarah!"). Two sign-offs at the end ("Best
 * Regards,\nLoieto\n\nBest Regards"): the bare last one goes. A "P.S." and the screening answers stay after it.
 */
export function withSignOff(text: string, signer: { bidder?: string | null; client?: string | null } = {}): string {
  const value = text.replace(/\r\n?/g, '\n').trim();
  if (!value) return value;
  const heading = HEADING_LINE.exec(value);
  const letter = (heading ? value.slice(0, heading.index) : value).trimEnd();
  const answers = heading ? value.slice(heading.index) : '';
  const name = signer.bidder?.replace(/\s+/g, ' ').trim() || null;
  return [signLetter(letter, name, signer.client?.trim() || null), answers].filter(Boolean).join('\n\n');
}

function signLetter(letter: string, name: string | null, client: string | null): string {
  const lines = letter.split('\n');
  const ps = lines.findIndex((line, i) => i > 0 && POSTSCRIPT.test(line) && !lines[i - 1]!.trim());
  const postscript = ps > 0 ? lines.slice(ps).join('\n').trim() : '';
  let body = ps > 0 ? lines.slice(0, ps) : lines;
  const out = (rows: string[]) => [rows.join('\n').trimEnd(), postscript].filter(Boolean).join('\n\n');

  let block = signOffBefore(body, body.length);
  if (block && !block.under.length) {
    const above = signOffBefore(body, block.at);
    if (above?.under.length) {
      body = body.slice(0, block.at);
      block = above;
    }
  }
  if (!block) return out([...body, '', ...(name ? [`${SIGN_OFF},`, name] : [SIGN_OFF])]);
  if (!name) return out(body);

  const rows = [...body];
  const line = rows[block.at]!;
  const key = name.toLowerCase();
  const has = (row: string) => row.toLowerCase().includes(key);
  if (has(line) || block.under.some((i) => has(rows[i]!))) return out(rows);
  const inline = nameAfter(line);
  const first = block.under[0];
  const clientWords: string[] = client ? wordsOf(client) : [];
  if (inline && !wordsOf(inline.name).some((word) => clientWords.includes(word))) {
    rows[block.at] = `${line.slice(0, inline.start)}${name}${line.slice(inline.end)}`;
  } else if (first !== undefined && NAME_LINE.test(rows[first]!)) {
    rows[first] = name;
  } else if (first === undefined && /\bfrom[*_ \t]*$/i.test(line)) {
    rows[block.at] = `${line.trimEnd()} ${name}`;
  } else {
    // "Best Regards" → "Best Regards,\nAcian".
    if (/[\p{L}\p{M}][*_]*[ \t]*$/u.test(line)) rows[block.at] = line.replace(/([*_]*)[ \t]*$/, ',$1');
    rows.splice(block.at + 1, 0, name);
  }
  return out(rows);
}

/**
 * An email style that shows the bidder's name under the letter itself (2026-12-18): the letter without the name
 * romva signed it with ("Best Regards,\nAcian" → "Best Regards,"), so it is not there twice. null: the letter does
 * not end with that name.
 */
export function withoutSignerName(letter: string, bidder: string | null | undefined): string | null {
  const name = bidder?.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!name) return null;
  const rows = letter.replace(/\r\n?/g, '\n').trimEnd().split('\n');
  const last = rows[rows.length - 1]!;
  const bare = last.replace(/[.!*_ \t]+$/, '');
  if (!bare.toLowerCase().endsWith(name)) return null;
  const before = bare.slice(0, bare.length - name.length);
  if (!before.replace(/^[*_ \t]+/, '')) return rows.slice(0, -1).join('\n').trimEnd() || null;
  // On the sign-off's line ("Best Regards, Acian"): only a whole name after the sign-off.
  if (!isSignOff(last) || /[\p{L}\p{M}]$/u.test(before)) return null;
  return [...rows.slice(0, -1), before.trimEnd()].join('\n');
}

/**
 * The question for one step. Step 2 (the user's template, 2026-12-17): the
 * prompt, its data (JD, Client info, Bidder, Past project), then how to answer.
 * Steps 1, 3 and 4: the prompt, how to answer, then the data.
 */
export function proposalQuestion(step: ProposalStep, prompt: string, data: StepData): string {
  const format: string[] = [];
  if (step === 1) format.push(REFERENCE_FORMAT);
  if (step === 2) format.push(CLIENT_FORMAT, data.bidder?.name?.trim() ? BIDDER_FORMAT : NO_BIDDER_FORMAT);
  if (step === 2 && data.bidder?.name?.trim() && data.bidder.rate?.trim()) format.push(RATE_FORMAT);
  if (step >= 2) format.push(PROPOSAL_ONLY, step >= 3 && data.beforeSubject ? KEEP_TITLE : TITLE_FORMAT);
  if (step >= 3 && HEADING_LINE.test(String(data.before ?? ''))) format.push(KEEP_SCREENING);
  format.push(ANSWER_FORMAT);
  if (step === 2) return [prompt.trim(), stepTwoData(data), ...format].join('\n\n');
  // Steps 3 and 4 (the user's roles, 2026-12-10): the prompt and the step before's result (and its title), nothing else.
  const blocks =
    step === 1
      ? [jobBlock(data.job)]
      : [data.beforeSubject ? `### The title\n${data.beforeSubject}` : null, `### The proposal\n${cut(data.before, 12_000)}`];
  return [prompt.trim(), ...format, ...blocks.filter((block): block is string => Boolean(block))].join('\n\n');
}

// ------------------------------------------------------------------ step 1's works

export interface ReferenceItem {
  /** Its place in the list, from 1. */
  n: number;
  title: string;
  /** Its first link (the website). */
  link: string | null;
  /** Every link with its label: "Website", "Google Play", "Apple App Store"… ("Link" when it has none). */
  links: Array<{ label: string; url: string }>;
  /** The whole item, as step 2 gets it. */
  text: string;
}

const ITEM_START = /^[ \t]*(?:[*_#>]+[ \t]*)*\d{1,2}[.)][ \t]+/;
const URL = /https?:\/\/[^\s)>\]]+/gi;
/** "Website: https://…", "- **Google Play:** [x](https://…)": the label before the colon. */
const LABELED = /^[ \t]*(?:[-*•][ \t]*)?[*_]*([A-Za-z][A-Za-z .&'/-]{0,30}?)[*_]*[ \t]*:/;

const cleanUrl = (url: string) => url.replace(/[.,;:]+$/, '');

/** The links in `lines`, each with the label before it; the lines before `labelFrom` have none (an item's title line). */
function linksOf(lines: string[], labelFrom = 1): ReferenceItem['links'] {
  const out: ReferenceItem['links'] = [];
  lines.forEach((line, i) => {
    const urls = [...line.matchAll(URL)].map((m) => cleanUrl(m[0]));
    if (!urls.length) return;
    const found = i >= labelFrom ? LABELED.exec(line)?.[1]?.trim() : undefined;
    // No colon before the link: "https" (or "see https") is no label.
    const label = found && !/(?:^|\s)https?$/i.test(found) ? found : undefined;
    for (const url of urls) if (!out.some((link) => link.url === url)) out.push({ label: label || 'Link', url });
  });
  return out;
}

/** "Why: …", "- **Why it matches:** …", "Reason: …": not wanted in step 1's list (2026-12-28). */
const WHY_LINE = /^[ \t]*(?:[-*•][ \t]*)?[*_]*(?:why|reason)\b[^:\n]{0,40}:/i;

/** A link without the "utm_…" parts an AI adds to it ("?utm_source=openai"). */
const withoutTracking = (url: string) =>
  url.replace(/([?&])(?:utm_\w+=[^&#]*(?:&|(?=#|$)))+/gi, '$1').replace(/[?&](?=#|$)/, '');

/**
 * Step 1's list as the AI wrote it, with only what the user wants (2026-12-28):
 * each product's name and its website or app links. The "Why" lines go (their
 * link is the website again); one that holds the product's only link becomes its
 * "Website:" line.
 */
export function referenceText(text: string): string {
  const out: string[] = [];
  let linked = false;
  for (const line of text.replace(/\r\n?/g, '\n').replace(URL, withoutTracking).split('\n')) {
    if (ITEM_START.test(line)) linked = false;
    const url = line.match(URL)?.[0];
    if (WHY_LINE.test(line)) {
      if (!url || linked) continue;
      out.push(`Website: ${cleanUrl(url)}`);
    } else out.push(line);
    if (url) linked = true;
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** A line that names a work (a heading, "**Acme Builders**"): no link, not a field ("Description: …"), short. */
function nameOf(line: string): string | null {
  const field = LABELED.exec(line);
  if (field && line.slice(field[0].length).trim()) return null;
  const name = line
    .replace(/^[ \t]*(?:[-*•#>]+[ \t]*)*/, '')
    .replace(/[*_]{1,2}/g, '')
    .replace(/[\s:]+$/, '')
    .trim();
  return name && name.length <= 100 ? name : null;
}

/**
 * Not numbered (2026-12-14, the user: "how can I select links"): each name line
 * and the links under it is one work, so it can be ticked as a numbered one is.
 */
function looseItems(lines: string[]): ReferenceItem[] {
  const groups: Array<{ name: string | null; lines: string[] }> = [];
  let name: string | null = null;
  let open: { name: string | null; lines: string[] } | null = null;
  for (const line of lines) {
    if (!line.trim()) {
      // A blank line ends a work.
      name = null;
      open = null;
      continue;
    }
    if (!line.match(URL)) {
      const named = nameOf(line);
      if (named) {
        name = named;
        open = null;
      }
      continue;
    }
    // Links under one name are one work (a second "Website:" is the next one); links with no name above are one each.
    const label = linksOf([line], 0)[0]!.label;
    const again: boolean = open ? linksOf(open.lines, 0).some((link) => link.label === label) : false;
    if (open && open.name !== null && !again) open.lines.push(line);
    else groups.push((open = { name: again ? null : name, lines: [line] }));
  }
  return groups.map((group, i) => {
    const links = linksOf(group.lines, 0);
    const site = links[0]?.url.replace(/^https?:[/][/](www[.])?/i, '').replace(/[/]$/, '');
    const title = group.name ?? site ?? `Work ${i + 1}`;
    const text = [group.name, ...group.lines].filter(Boolean).join('\n');
    return { n: i + 1, title: title.slice(0, 200), link: links[0]?.url ?? null, links, text };
  });
}

/**
 * The works in step 1's text: each numbered item ("1. Title — link" and its
 * lines), in order. Text before the first item (a heading) is left out. Not
 * numbered: each name with its links (looseItems). None: no links ("none fits").
 */
export function referenceItems(text: string | null | undefined): ReferenceItem[] {
  const items: string[][] = [];
  const all = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  for (const line of all) {
    if (ITEM_START.test(line)) items.push([line]);
    else if (items.length) items[items.length - 1]!.push(line);
  }
  if (!items.length) return looseItems(all);
  return items.map((lines, i) => {
    const body = lines.join('\n').trim();
    const first = lines[0]!.replace(ITEM_START, '').replace(/[*_]{1,2}/g, '').trim();
    const links = linksOf(lines);
    const title =
      first
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/[\s—–:|([-]+$/g, '')
        .trim() || `Work ${i + 1}`;
    return { n: i + 1, title: title.slice(0, 200), link: links[0]?.url ?? null, links, text: body };
  });
}

/** The solutions ticked: `picks`, else (nothing chosen yet) the best match, the first. */
export function pickedNumbers(items: ReferenceItem[], picks: number[] | null): number[] {
  if (picks) return items.filter((item) => picks.includes(item.n)).map((item) => item.n);
  return items.length ? [items[0]!.n] : [];
}

/**
 * "Use value" (2026-12-08): what step 2 gets from step 1, only the links: those
 * of the solutions ticked (the first when `picks` is null). A text that is not
 * numbered is ticked by its names and links too (2026-12-14).
 */
export function referenceLinks(text: string | null | undefined, picks: number[] | null): ReferenceItem['links'] {
  const items = referenceItems(text);
  const chosen = pickedNumbers(items, picks);
  const links = items.filter((item) => chosen.includes(item.n)).flatMap((item) => item.links);
  return links.filter((link, i) => links.findIndex((other) => other.url === link.url) === i);
}

/** The links as step 2's question has them: the link only, one a line (null: none). */
export function referenceLinksText(links: ReferenceItem['links']): string | null {
  return links.length ? links.map((link) => link.url).join('\n') : null;
}

/** Asked once more when an answer had nothing in it. */
export const AGAIN_QUESTION = `Your answer had no result in it. ${ANSWER_FORMAT}`;

// ------------------------------------------------------------------ the answer

/** The result in an answer: what is between ===BEGIN=== and ===END===, else the whole answer; tidied. */
export function proposalResult(answer: string): string {
  const text = String(answer ?? '').replace(/\r\n?/g, '\n');
  let body = text;
  const begin = /={2,}\s*BEGIN\s*={2,}/i.exec(text);
  if (begin) {
    const rest = text.slice(begin.index + begin[0].length);
    const end = /={2,}\s*END\s*={2,}/i.exec(rest);
    body = end ? rest.slice(0, end.index) : rest;
  } else {
    // No markers: an END alone ends it.
    const end = /={2,}\s*END\s*={2,}/i.exec(text);
    if (end) body = text.slice(0, end.index);
  }
  let out = withoutPageLabels(body.trim(), !begin);
  // A code block or quotes around the whole result.
  const fence = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(out);
  if (fence) out = (fence[1] ?? '').trim();
  // The label of the AI page's code box, read with its text ("Plain text", "Copy code"…).
  while (CODE_BOX_LABEL.test(out)) out = out.replace(CODE_BOX_LABEL, '').trim();
  if (/^["“][\s\S]*["”]$/.test(out) && !/["“”]/.test(out.slice(1, -1))) out = out.slice(1, -1).trim();
  out = withoutSectionLabels(out);
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
}

/** The AI page's own words, a whole line each: its heading, its thinking line, its composer's buttons. */
const PAGE_LABEL =
  /^(?:latest response|chatgpt said:?|thinking\W*|(?:thought|reasoned|worked) for .{1,40}|chatgpt(?: is ai and)? can make mistakes.*|auto|instant|minimal|light|low|medium|standard|high|extra high|max|extended|pro|gpt-[\w. -]{1,20}|ask anything)$/i;

/**
 * An older betaU handed in ChatGPT's "Latest response" heading and "High" thinking button as the proposal (2026-12-23):
 * nothing but such words is no answer (it is asked again); before an answer without ===BEGIN===, the heading is taken off.
 */
function withoutPageLabels(text: string, noBegin: boolean): string {
  const rows = text.split('\n').map((row) => row.trim());
  if (rows.every((row) => !row || PAGE_LABEL.test(row))) return '';
  return noBegin ? text.replace(/^(?:latest response|chatgpt said:?)[ \t]*\n\s*/i, '') : text;
}

// "Writing" (2026-12-18): ChatGPT's writing box, read above the title.
const CODE_BOX_LABEL = /^(?:plain ?text|text|plaintext|markdown|md|copy(?: code)?|edit|writing)[ \t]*\n/i;

/** A section heading line: "A) Hook Sentence", "**B. Past Projects**", "C) Why I Am a Strong Fit". */
const SECTION_LABEL = /^[ \t]*[*_#]*[ \t]*([A-H])[).][ \t]+[^\n.!?]{2,60}?[*_]*[ \t]*:?[ \t]*$/;

/**
 * The user wants only the proposal (2026-12-12): lines that are section
 * headings A), B), C)… in order are taken out, the text under them kept. Two
 * or more in a row from A, else nothing is touched (a lone "A) …" may be text).
 */
export function withoutSectionLabels(text: string): string {
  const rows = text.split('\n');
  const labels = rows.map((row, i) => [i, SECTION_LABEL.exec(row)?.[1]] as const).filter((x): x is readonly [number, string] => Boolean(x[1]));
  if (labels.length < 2 || labels[0]![1] !== 'A' || labels[1]![1] !== 'B') return text;
  const drop = new Set(labels.map(([i]) => i));
  return rows
    .filter((_, i) => !drop.has(i))
    .join('\n')
    .trim();
}

// ------------------------------------------------------------------ the free check

// No 'link' kind (2026-12-18): links in a proposal are never flagged, portfolio or not (the user's wish).
export type CheckKind = 'contact' | 'placeholder' | 'ai' | 'dash' | 'repeat' | 'caps' | 'length';

export interface CheckIssue {
  kind: CheckKind;
  label: string;
  count: number;
  /** Where in the text: [start, end) — a click marks the first, the next click the next. */
  ranges: Array<[number, number]>;
}

export interface ProposalCheck {
  words: number;
  chars: number;
  limit: number;
  issues: CheckIssue[];
}


/** Words and phrases that read as written by an AI, or as a template: [pattern, what the chip says]. */
const AI_WORDS: Array<[string, string]> = [
  ['delv(?:e|es|ing)', 'delve'],
  ['leverag(?:e|es|ing)', 'leverage'],
  ['tapestry', 'tapestry'],
  ['seamless(?:ly)?', 'seamless'],
  ['cutting-edge', 'cutting-edge'],
  ['synergy', 'synergy'],
  ['holistic', 'holistic'],
  ['meticulous(?:ly)?', 'meticulous'],
  ['elevate', 'elevate'],
  ['embark', 'embark'],
  ['realm', 'realm'],
  ['testament', 'testament'],
  ['game-changer', 'game-changer'],
  ['rest assured', 'rest assured'],
  ['look no further', 'look no further'],
  ["in today[’']s fast-paced", 'in today’s fast-paced'],
  ['i hope this (?:message|email|proposal|note) finds you well', 'I hope this finds you well'],
  ["i(?: am|[’']m) thrilled", 'I am thrilled'],
  ['dear hiring manager', 'Dear hiring manager'],
  ['dear sir', 'Dear Sir'],
  ['to whom it may concern', 'To whom it may concern'],
  ['as an ai', 'as an AI'],
  // 2026-12-07: more of what clients read as a template.
  ['i came across your (?:job )?(?:post|posting|listing|project)', 'I came across your job post'],
  ["i(?: am|[’']m) (?:very |so |really )?(?:excited|passionate)", 'I am excited / passionate'],
  ['proven track record', 'proven track record'],
  ['ensur(?:e|es|ing)', 'ensure'],
  ['robust', 'robust'],
  ['streamlin(?:e|es|ed|ing)', 'streamline'],
  ['dive (?:deep )?into', 'dive into'],
  ['navigat(?:e|ing) the complexit(?:y|ies)', 'navigate the complexities'],
  ['unlock(?:s|ing)? (?:the )?(?:full )?potential', 'unlock the potential'],
  ['empower(?:s|ing)?', 'empower'],
];

function matches(text: string, pattern: RegExp, keep: (match: RegExpExecArray) => boolean = () => true): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))) {
    if (keep(match as RegExpExecArray)) out.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
  }
  return out;
}

/** The text with the answers' frame (heading, "Q1:" lines) blanked out: the same length, so places stay right. */
function masked(text: string): string {
  let out = text;
  for (const [from, to] of frameRanges(text)) out = out.slice(0, from) + ' '.repeat(to - from) + out.slice(to);
  return out;
}

/** Contact outside Upwork: each kind's places. */
function contactRanges(value: string) {
  const emails = matches(value, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi);
  const phones = matches(value, /\+?\d[\d ().-]{6,}\d/g, (m) => {
    const digits = m[0].replace(/\D/g, '').length;
    const before = value[(m.index ?? 0) - 1] ?? '';
    const after = value[(m.index ?? 0) + m[0].length] ?? '';
    return digits >= 9 && digits <= 15 && before !== '$' && after !== '%' && !/[,]/.test(m[0]);
  });
  const messengers = matches(value, /\b(?:skype|whats\s?app|telegram|wechat|viber|discord)\b|\b(?:t|wa)\.me\/\S+/gi);
  const asks = matches(value, /\b(?:email|call|text|message|ping|reach|contact) me (?:at|on|via)\b/gi);
  return { emails, phones, messengers, asks };
}

/** The same sentence a second time (and after): its places. */
function repeatRanges(value: string): Array<[number, number]> {
  const seen = new Set<string>();
  const out: Array<[number, number]> = [];
  for (const match of value.matchAll(/[^.!?\n]+[.!?]?/g)) {
    const key = match[0].toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
    if (key.length < 25) continue;
    if (seen.has(key)) out.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
    else seen.add(key);
  }
  return out;
}

const CAPS = /\b[A-Z]{2,}(?:[ \t]+[A-Z]{2,}){2,}\b/g;

/**
 * The free check of a proposal (no AI, instant): what Upwork or a client could
 * read as spam or as written by an AI, and the length. Only shown: nothing is
 * changed. Links are never flagged. The screening answers' frame is left out,
 * and the length is the cover letter's.
 */
export function proposalCheck(text: string): ProposalCheck {
  const raw = String(text ?? '');
  const value = masked(raw);
  const issues: CheckIssue[] = [];
  const add = (kind: CheckKind, label: string, ranges: Array<[number, number]>) => {
    if (ranges.length) issues.push({ kind, label, count: ranges.length, ranges });
  };

  const contact = contactRanges(value);
  add('contact', 'Email', contact.emails);
  add('contact', 'Phone number', contact.phones);
  add('contact', 'Messenger (Skype, WhatsApp, Telegram…)', contact.messengers);
  add('contact', 'Asks to talk outside Upwork', contact.asks);

  // Left from a template.
  add(
    'placeholder',
    'Placeholder left',
    matches(value, /\[[^\]\n]{1,60}\](?!\()|\{[^}\n]{1,40}\}|\b(?:TBD|TBA|lorem ipsum)\b|\bX{2,}\b|\bX+%|\$X+\b/g),
  );

  // Words that read as written by an AI.
  for (const [pattern, shown] of AI_WORDS) add('ai', `“${shown}”`, matches(value, new RegExp(`\\b${pattern}\\b`, 'gi')));
  add('dash', 'Em dash', matches(value, /—/g));

  // Shouting: three capital words in a row.
  add('caps', 'ALL CAPS', matches(value, CAPS));
  add('repeat', 'Same sentence twice', repeatRanges(value));

  // Upwork's limit is the cover letter's: the screening answers go in boxes of their own.
  const letter = splitProposal(raw).letter;
  const heading = HEADING_LINE.exec(raw);
  const letterEnd = heading ? heading.index : raw.length;
  if (letter.length > COVER_LETTER_LIMIT) {
    issues.push({
      kind: 'length',
      label: `Too long: ${letter.length.toLocaleString('en-US')} of ${COVER_LETTER_LIMIT.toLocaleString('en-US')} characters`,
      count: 1,
      ranges: [[Math.min(COVER_LETTER_LIMIT, letterEnd), letterEnd]],
    });
  }
  return { words: raw.trim() ? raw.trim().split(/\s+/).length : 0, chars: letter.length, limit: COVER_LETTER_LIMIT, issues };
}
