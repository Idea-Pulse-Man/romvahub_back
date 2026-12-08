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
 * step 2 uses them as ideas only, never as the user's own work. Step 2 gets the
 * person the user picked on the job: their name, role and company, never their
 * email, phone or LinkedIn. A "possible" person gives only the company (answer 6a).
 */
import type { ProposalStep } from './methods.js';

export const STEP_TITLES: Record<ProposalStep, string> = {
  1: 'Reference work',
  2: 'Write proposal',
  3: 'Hand-written',
  4: 'Spam clean',
};

export const DEFAULT_PROMPTS: Record<ProposalStep, string> = {
  1:
    'Search the web for the 5 live products that best match what this job asks to build, the best match first: real, launched apps ' +
    'or websites people use today (not open-source code, demos or tutorials). If the job is a mobile app (iOS and/or Android), pick ' +
    'apps that are live in the stores and give their Google Play and Apple App Store links as well as their website. For each: its ' +
    'name, what it is and its country, its links, and one short line on why it matches. Only real pages you found: never make up a link.',
  2:
    "Write my Upwork proposal for this job, 120–220 words. Start with the client's problem, not \"Dear…\" or \"I am…\". Answer every " +
    'question the job asks, in order. Use the step-1 reference solutions only as ideas for how I would build it; never say I built ' +
    'them. End with one clear next step. Plain text, no headings, no emoji.',
  3:
    'Rewrite this proposal so it reads like I typed it myself: plain words, short and long sentences mixed, no em dashes, no ' +
    '"delve / leverage / I hope this finds you well", no bold, no bullet symbols unless the job asked for a list. Keep every fact, ' +
    'number and link. Same length or shorter.',
  4:
    'Remove anything Upwork or the client could see as spam: email, phone, Skype / WhatsApp / Telegram, links other than the allowed ' +
    'ones, repeated sentences, keyword lists, ALL CAPS, flattery, fake urgency. Keep everything else word for word. Return only the proposal.',
};

/** The longest prompt a user may save. */
export const PROMPT_MAX = 8000;

/** Upwork's cover-letter limit (characters), as the plan has it: to confirm on a live page. */
export const COVER_LETTER_LIMIT = 5000;

// ------------------------------------------------------------------ the data romva adds

export interface PortfolioItem {
  title: string;
  link: string | null;
  description: string | null;
  skills: string[];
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

export interface ProposalClient {
  name: string | null;
  company: string | null;
  website: string | null;
  country: string | null;
  city: string | null;
  industry: string | null;
  size: string | null;
  rating: number | null;
  reviews: number | null;
  spent: number | null;
  hires: number | null;
  jobsPosted: number | null;
  hireRate: number | null;
  memberSince: string | null;
  paymentVerified: boolean | null;
  avgHourly: number | null;
}

/** The person the user picked on the job (answer 6a): only who they are, never how to reach them. */
export interface ProposalPerson {
  name: string | null;
  title: string | null;
  company: string | null;
}

export interface StepData {
  job: ProposalJob;
  client?: ProposalClient;
  reviews?: string | null;
  person?: ProposalPerson | null;
  note?: string | null;
  /** Step 2: the links of the step-1 solutions the user ticked, only when "Use value" is on (from the web: ideas, not the user's work). */
  reference?: string | null;
  /** Steps 3 and 4: the text to work on (step 2's, step 3's). */
  before?: string | null;
  /** Step 4: the links the proposal may keep (the portfolio's). */
  allowedLinks?: string[];
  /** Step 2: the job's screening questions (Upwork asks them in boxes of their own), in order. */
  questions?: string[] | null;
  /** Step 3 when step 4 is done in its run ("In step 3's run"): step 4's prompt, and the links it may keep. */
  with4?: { prompt: string; allowedLinks: string[] } | null;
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

/** How step 2 answers the screening questions: after the proposal, under a line romva finds. */
export function screeningFormat(count: number): string {
  return (
    `The job also asks ${count} screening question${count === 1 ? '' : 's'}, answered in boxes of their own (not in the proposal). ` +
    `After the proposal, write a line "${SCREENING_HEADING}", then for each question, in order, a line "Q1: <the question as given>" ` +
    'and under it my answer: plain text, 1–5 sentences, true to my portfolio, no greeting. Answer every one.'
  );
}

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

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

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

function clientBlock(client: ProposalClient): string {
  const place = [client.city, client.country].filter(Boolean).join(', ');
  const facts = lines([
    ['Name on the job page', client.name],
    ['Company', client.company],
    ['Website', client.website],
    ['Place', place || null],
    ['Industry', client.industry],
    ['Company size', client.size],
    ['Rating', client.rating === null ? null : `${client.rating.toFixed(2)}${client.reviews !== null ? ` (${client.reviews} reviews)` : ''}`],
    ['Spent on Upwork', client.spent === null ? null : usd.format(client.spent)],
    ['Hires', client.hires],
    ['Jobs posted', client.jobsPosted],
    ['Hire rate', client.hireRate === null ? null : `${client.hireRate}%`],
    ['Average hourly rate paid', client.avgHourly === null ? null : `${usd.format(client.avgHourly)}/hr`],
    ['Member since', client.memberSince],
    ['Payment verified', client.paymentVerified],
  ]);
  return `### The client\n${facts || '(nothing known)'}`;
}

function personBlock(person: ProposalPerson): string | null {
  const facts = lines([
    ['Name', person.name],
    ['Role', person.title],
    ['Company', person.company],
  ]);
  return facts ? `### Who I write to\n${facts}` : null;
}

/** Step 1's list, so each solution can be ticked for step 2 (the user's own prompt cannot break it). */
export const REFERENCE_FORMAT =
  'Search the web for them. Write each product as a numbered item: a line "1. Name — what it is (country)", then one line per link: ' +
  '"Website: <link>", and for a mobile app also "Google Play: <link>" and "Apple App Store: <link>" (leave out a store it is not in), ' +
  'then a line "Why: …". One item per product, nothing between the items.';

/** Step 2 reads the ticked solutions as ideas: they are other people's work. */
export const REFERENCE_NOTE = 'Links to other people’s live products, found on the web, for ideas only: never say or suggest I built them.';

/** How many solutions step 2 may get: the user ticks one or two (the best match is ticked at first). */
export const PICKS_MAX = 2;

/** How every answer must be given: the result alone, between two lines romva finds. */
export const ANSWER_FORMAT = 'Answer with the result only, between a line ===BEGIN=== and a line ===END===. Nothing before or after them.';

/** The question for one step: the user's instruction, how to answer, then the data. */
export function proposalQuestion(step: ProposalStep, prompt: string, data: StepData): string {
  const blocks: Array<string | null> = [];
  if (step === 1) {
    blocks.push(jobBlock(data.job));
  } else if (step === 2) {
    blocks.push(
      jobBlock(data.job),
      data.client ? clientBlock(data.client) : null,
      data.person ? personBlock(data.person) : null,
      data.reviews?.trim() ? `### What the client's past freelancers said\n${cut(data.reviews, 4000)}` : null,
      // Only when the user clicked "Use value" on card 1 (2026-12-08); else step 2 gets nothing from step 1.
      data.reference?.trim() ? `### Reference links from the web (step 1)\n${REFERENCE_NOTE}\n${cut(data.reference, 6000)}` : null,
      data.note?.trim() ? `### My note for this proposal\n${cut(data.note, 1000)}` : null,
      data.questions?.length ? `### The job's screening questions\n${data.questions.map((q, i) => `Q${i + 1}: ${cut(q, 1000)}`).join('\n')}` : null,
    );
  } else if (step === 3) {
    blocks.push(`### The job's title\n${data.job.title}`, `### The proposal to rewrite\n${cut(data.before, 12_000)}`);
    if (data.with4) blocks.push(linksBlock(data.with4.allowedLinks));
  } else {
    blocks.push(`### The proposal to clean\n${cut(data.before, 12_000)}`, linksBlock(data.allowedLinks ?? []));
  }
  const format: string[] = [];
  if (step === 1) format.push(REFERENCE_FORMAT);
  if (step === 2 && data.questions?.length) format.push(screeningFormat(data.questions.length));
  // Step 4's instruction in step 3's run (one run fewer): the rewrite, then the clean.
  const instruction = step === 3 && data.with4 ? `${prompt.trim()}\n\nThen, in the same answer: ${data.with4.prompt.trim()}` : prompt.trim();
  if (step >= 3 && HEADING_LINE.test(String(data.before ?? ''))) format.push(KEEP_SCREENING);
  format.push(ANSWER_FORMAT);
  return [instruction, ...format, ...blocks.filter((block): block is string => Boolean(block))].join('\n\n');
}

const linksBlock = (links: string[]) => `### Links I may keep\n${links.length ? links.join('\n') : '(none: keep no links)'}`;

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

/**
 * The works in step 1's text: each numbered item ("1. Title — link" and its
 * lines), in order. Text before the first item (a heading) is left out. None:
 * the text is not a list ("none fits", or typed by hand).
 */
export function referenceItems(text: string | null | undefined): ReferenceItem[] {
  const items: string[][] = [];
  for (const line of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    if (ITEM_START.test(line)) items.push([line]);
    else if (items.length) items[items.length - 1]!.push(line);
  }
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
 * of the solutions ticked (the first when `picks` is null), else, when the text
 * is not a list (typed by hand), every link in it.
 */
export function referenceLinks(text: string | null | undefined, picks: number[] | null): ReferenceItem['links'] {
  const items = referenceItems(text);
  let links: ReferenceItem['links'];
  if (items.length) {
    const chosen = pickedNumbers(items, picks);
    links = items.filter((item) => chosen.includes(item.n)).flatMap((item) => item.links);
  } else {
    links = linksOf(String(text ?? '').replace(/\r\n?/g, '\n').split('\n'), 0);
  }
  return links.filter((link, i) => links.findIndex((other) => other.url === link.url) === i);
}

/** The links as step 2's question has them, one a line: "Google Play: https://…" (null: none). */
export function referenceLinksText(links: ReferenceItem['links']): string | null {
  return links.length ? links.map((link) => (link.label === 'Link' ? link.url : `${link.label}: ${link.url}`)).join('\n') : null;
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
  let out = body.trim();
  // A code block or quotes around the whole result.
  const fence = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(out);
  if (fence) out = (fence[1] ?? '').trim();
  if (/^["“][\s\S]*["”]$/.test(out) && !/["“”]/.test(out.slice(1, -1))) out = out.slice(1, -1).trim();
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
}

// ------------------------------------------------------------------ the free check

export type CheckKind = 'contact' | 'link' | 'placeholder' | 'ai' | 'dash' | 'repeat' | 'caps' | 'length';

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

/** A link as compared: no scheme, no www, no trailing slash or punctuation, lower case. */
const normalLink = (link: string) =>
  link
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[).,;:!?'"]+$/, '')
    .replace(/\/+$/, '');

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

/** Links that are not the portfolio's (nor Upwork's). */
function linkRanges(value: string, allowedLinks: string[], emails: Array<[number, number]>): Array<[number, number]> {
  const allowed = allowedLinks.map(normalLink).filter(Boolean);
  const inEmail = (start: number) => emails.some(([a, b]) => start >= a && start < b);
  return matches(value, /\bhttps?:\/\/[^\s<>()]+|\bwww\.[^\s<>()]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|dev|app|co|ai|me|site|xyz|tech|design|studio)(?:\/[^\s<>()]*)?/gi, (m) => {
    if (inEmail(m.index ?? 0) || value[(m.index ?? 0) - 1] === '@') return false;
    const link = normalLink(m[0].replace(/[.,;:!?]+$/, ''));
    if (/^([a-z0-9-]+\.)*upwork\.com(\/|$)/.test(link)) return false;
    return !allowed.some((ok) => link === ok || link.startsWith(`${ok}/`));
  }).map(([from, to]) => {
    // A full stop or comma after a link ends the sentence, not the link.
    let end = to;
    while (end > from && /[.,;:!?]/.test(value[end - 1]!)) end -= 1;
    return [from, end] as [number, number];
  });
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
 * changed. `allowedLinks`: the portfolio's links (and Upwork's own) may stay.
 * The screening answers' frame is left out, and the length is the cover letter's.
 */
export function proposalCheck(text: string, allowedLinks: string[] = []): ProposalCheck {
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
  add('link', 'Link not in your portfolio', linkRanges(value, allowedLinks, contact.emails));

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

// ------------------------------------------------------------------ the spam clean by rules (free, no AI)

/** The sentence around [from, to): from after the end of the sentence before, to its own end (and the space after). */
function sentenceAround(text: string, from: number, to: number): [number, number] {
  let start = from;
  while (start > 0) {
    const ch = text[start - 1]!;
    if (ch === '\n') break;
    if (/[.!?]/.test(ch) && /\s/.test(text[start] ?? ' ')) break;
    start -= 1;
  }
  // The space after the sentence before stays with it.
  while (start < from && /[ \t]/.test(text[start]!)) start += 1;
  let end = to;
  while (end < text.length) {
    const ch = text[end]!;
    if (ch === '\n') break;
    end += 1;
    if (/[.!?]/.test(ch) && (end >= text.length || /\s/.test(text[end]!))) break;
  }
  while (end < text.length && /[ \t]/.test(text[end]!)) end += 1;
  return [start, end];
}

/** The places in order; touching or overlapping places are one. */
function merged(ranges: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const range of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else out.push([...range]);
  }
  return out;
}

/** Takes the places out (the last first). A line left empty goes too, so no gap is made. */
function cutOut(text: string, ranges: Array<[number, number]>): string {
  let out = text;
  for (const [from, to] of merged(ranges).reverse()) {
    const wholeLine = (from === 0 || out[from - 1] === '\n') && out[to] === '\n';
    out = out.slice(0, from) + out.slice(wholeLine ? to + 1 : to);
  }
  return out;
}

/** Short words that are words, not acronyms: lower case in a shouted run ("THIS IS URGENT NOW"). */
const SMALL_WORDS = new Set(
  'a an the to of in on at for and or but is are be am was it its my me we us you our now new can do get go so as by if no not all any one two how why who what'.split(' '),
);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Words left in a sentence once a link is out: none worth keeping ("See: ."), the sentence goes. */
const wordsIn = (text: string) => (text.match(/[A-Za-z]{2,}/g) ?? []).length;

function tidy(text: string): string {
  return text
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/(\S)[ \t]{2,}/g, '$1 ')
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .replace(/([,;:])(?=[.!?])/g, '')
    .replace(/,{2,}/g, ',')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

function cleanPart(part: string, allowedLinks: string[], counts: Record<string, number>): string {
  let text = part;
  // 1. A sentence that gives contact outside Upwork, or asks for it: out, whole.
  const contact = contactRanges(text);
  const sentences = [...contact.emails, ...contact.phones, ...contact.messengers, ...contact.asks].map(([a, b]) => sentenceAround(text, a, b));
  // A sentence with an email and "email me at" is one sentence.
  counts['contact'] = (counts['contact'] ?? 0) + new Set(sentences.map(([a]) => a)).size;
  if (sentences.length) text = cutOut(text, sentences);

  // 2. Links not in the portfolio: the link out; its sentence too when nothing is left of it.
  const links = linkRanges(text, allowedLinks, contactRanges(text).emails);
  counts['link'] = (counts['link'] ?? 0) + links.length;
  if (links.length) {
    const ranges = links.map(([a, b]) => {
      const [s, e] = sentenceAround(text, a, b);
      const rest = text.slice(s, a) + text.slice(b, e);
      return wordsIn(rest) <= 3 ? ([s, e] as [number, number]) : ([a, b] as [number, number]);
    });
    text = cutOut(text, ranges);
  }

  // 3. The same sentence again: out.
  const repeats = repeatRanges(text);
  counts['repeat'] = (counts['repeat'] ?? 0) + repeats.length;
  if (repeats.length) text = cutOut(text, repeats.map(([a, b]) => [a, Math.min(text.length, b + (text.slice(b).match(/^[ \t]*/)?.[0].length ?? 0))] as [number, number]));

  // 4. Em dashes: a comma between words, a hyphen inside one.
  counts['dash'] = (counts['dash'] ?? 0) + (text.match(/—/g)?.length ?? 0);
  text = text.replace(/[ \t]*—[ \t]*(?=\S)/g, (m) => (/\s/.test(m) ? ', ' : '-')).replace(/[ \t]*—/g, '');

  // 5. Shouting: in lower case, but for short acronyms (API, AWS, SEO); a capital where a sentence starts.
  text = text.replace(CAPS, (run: string, at: number, whole: string) => {
    counts['caps'] = (counts['caps'] ?? 0) + 1;
    let out = run.replace(/[A-Z]{2,}/g, (word) => (word.length >= 4 || SMALL_WORDS.has(word.toLowerCase()) ? word.toLowerCase() : word));
    const before = whole.slice(0, at).replace(/[ \t]+$/, '');
    if (!before || /[.!?:\n]$/.test(before)) out = out.charAt(0).toUpperCase() + out.slice(1);
    return out;
  });
  return tidy(text);
}

/**
 * Step 4 without an AI (free, at once): what Upwork or a client could read as
 * spam, taken out by rules: a sentence with an email, phone, messenger or "contact
 * me at"; links not in the portfolio; a sentence said twice; em dashes; ALL CAPS.
 * The rest stays word for word, and the screening answers' frame as it is.
 * `changes`: what was done, for the card ("removed 1 email, 2 links").
 */
export function rulesClean(text: string, allowedLinks: string[] = []): { text: string; changes: string[] } {
  const value = String(text ?? '').replace(/\r\n?/g, '\n');
  const frame = frameRanges(value);
  const counts: Record<string, number> = {};
  // The parts between the frame's lines are cleaned each on its own; the frame stays.
  let out = '';
  let at = 0;
  for (const [from, to] of frame) {
    out += cleanPart(value.slice(at, from), allowedLinks, counts) + value.slice(from, to);
    at = to;
  }
  out += cleanPart(value.slice(at), allowedLinks, counts);
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  const changes = [
    counts['contact'] ? `${plural(counts['contact'], 'sentence')} with contact info` : null,
    counts['link'] ? plural(counts['link'], 'link') : null,
    counts['repeat'] ? plural(counts['repeat'], 'repeated sentence') : null,
    counts['dash'] ? plural(counts['dash'], 'em dash', 'em dashes') : null,
    counts['caps'] ? 'ALL CAPS' : null,
  ].filter((change): change is string => Boolean(change));
  return { text: out, changes };
}
