/**
 * The words of the Proposal tab (UPWORK-PROPOSAL-PLAN.md part A):
 * - the four steps' default prompts;
 * - the question romva sends: the user's instruction, then the data romva adds
 *   every time, so a prompt can never forget the job;
 * - how the result is read from an answer;
 * - the free check (no AI) of a proposal's text.
 *
 * Step 1 picks from the user's own portfolio only (answer 3a). Step 2 gets the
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
    'From my portfolio, pick the 5 projects closest to this job, the closest first (fewer if fewer fit). For each: title, link, ' +
    "one line on why it fits and what to highlight. Use only projects from my portfolio, and never present someone else's work as " +
    'mine. If none fits, say so.',
  2:
    "Write my Upwork proposal for this job, 120–220 words. Start with the client's problem, not \"Dear…\" or \"I am…\". Answer every " +
    'question the job asks, in order. Mention the step-1 projects with their links. End with one clear next step. Plain text, no ' +
    'headings, no emoji.',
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
  portfolio?: PortfolioItem[];
  /** Step 2: step 1's text. */
  reference?: string | null;
  /** Steps 3 and 4: the text to work on (step 2's, step 3's). */
  before?: string | null;
  /** Step 4: the links the proposal may keep (the portfolio's). */
  allowedLinks?: string[];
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

function portfolioBlock(items: PortfolioItem[]): string {
  if (items.length === 0) return '### My portfolio\n(empty: I have not listed any projects yet)';
  const text = items
    .slice(0, 30)
    .map((item, i) =>
      [
        `${i + 1}. ${item.title}`,
        item.link ? `   Link: ${item.link}` : null,
        item.description ? `   What I did: ${cut(item.description, 600)}` : null,
        item.skills.length ? `   Skills: ${item.skills.join(', ')}` : null,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n');
  return `### My portfolio\n${text}`;
}

/** Step 1's list, so each work can be ticked for step 2 (the user's own prompt cannot break it). */
export const REFERENCE_FORMAT =
  'Write each project as a numbered item: a line "1. Title — link", then its lines on why it fits. One item per project, nothing between the items.';

/** How every answer must be given: the result alone, between two lines romva finds. */
export const ANSWER_FORMAT = 'Answer with the result only, between a line ===BEGIN=== and a line ===END===. Nothing before or after them.';

/** The question for one step: the user's instruction, how to answer, then the data. */
export function proposalQuestion(step: ProposalStep, prompt: string, data: StepData): string {
  const blocks: Array<string | null> = [];
  if (step === 1) {
    blocks.push(jobBlock(data.job), portfolioBlock(data.portfolio ?? []));
  } else if (step === 2) {
    blocks.push(
      jobBlock(data.job),
      data.client ? clientBlock(data.client) : null,
      data.person ? personBlock(data.person) : null,
      data.reviews?.trim() ? `### What the client's past freelancers said\n${cut(data.reviews, 4000)}` : null,
      `### My reference work (step 1)\n${cut(data.reference, 6000) || '(none)'}`,
      data.note?.trim() ? `### My note for this proposal\n${cut(data.note, 1000)}` : null,
    );
  } else if (step === 3) {
    blocks.push(`### The job's title\n${data.job.title}`, `### The proposal to rewrite\n${cut(data.before, 12_000)}`);
  } else {
    const links = data.allowedLinks ?? [];
    blocks.push(
      `### The proposal to clean\n${cut(data.before, 12_000)}`,
      `### Links I may keep\n${links.length ? links.join('\n') : '(none: keep no links)'}`,
    );
  }
  const format = step === 1 ? [REFERENCE_FORMAT, ANSWER_FORMAT] : [ANSWER_FORMAT];
  return [prompt.trim(), ...format, ...blocks.filter((block): block is string => Boolean(block))].join('\n\n');
}

// ------------------------------------------------------------------ step 1's works

export interface ReferenceItem {
  /** Its place in the list, from 1. */
  n: number;
  title: string;
  link: string | null;
  /** The whole item, as step 2 gets it. */
  text: string;
}

const ITEM_START = /^[ \t]*(?:[*_#>]+[ \t]*)*\d{1,2}[.)][ \t]+/;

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
    const link = /https?:\/\/[^\s)>\]]+/i.exec(body)?.[0]?.replace(/[.,;:]+$/, '') ?? null;
    const title =
      first
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/[\s—–:|([-]+$/g, '')
        .trim() || `Work ${i + 1}`;
    return { n: i + 1, title: title.slice(0, 200), link, text: body };
  });
}

/** What step 2 gets from step 1: the works ticked (all when `picks` is null), else the whole text when it is not a list. */
export function pickedReference(text: string | null | undefined, picks: number[] | null): string | null {
  const items = referenceItems(text);
  if (!items.length) return text ?? null;
  const chosen = picks ? items.filter((item) => picks.includes(item.n)) : items;
  return chosen.map((item) => item.text).join('\n\n');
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

/**
 * The free check of a proposal (no AI, instant): what Upwork or a client could
 * read as spam or as written by an AI, and the length. Only shown: nothing is
 * changed. `allowedLinks`: the portfolio's links (and Upwork's own) may stay.
 */
export function proposalCheck(text: string, allowedLinks: string[] = []): ProposalCheck {
  const value = String(text ?? '');
  const issues: CheckIssue[] = [];
  const add = (kind: CheckKind, label: string, ranges: Array<[number, number]>) => {
    if (ranges.length) issues.push({ kind, label, count: ranges.length, ranges });
  };

  // Contact outside Upwork.
  const emails = matches(value, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi);
  add('contact', 'Email', emails);
  add(
    'contact',
    'Phone number',
    matches(value, /\+?\d[\d ().-]{6,}\d/g, (m) => {
      const digits = m[0].replace(/\D/g, '').length;
      const before = value[(m.index ?? 0) - 1] ?? '';
      const after = value[(m.index ?? 0) + m[0].length] ?? '';
      return digits >= 9 && digits <= 15 && before !== '$' && after !== '%' && !/[,]/.test(m[0]);
    }),
  );
  add('contact', 'Messenger (Skype, WhatsApp, Telegram…)', matches(value, /\b(?:skype|whats\s?app|telegram|wechat|viber|discord)\b|\b(?:t|wa)\.me\/\S+/gi));
  add('contact', 'Asks to talk outside Upwork', matches(value, /\b(?:email|call|text|message|ping|reach|contact) me (?:at|on|via)\b/gi));

  // Links that are not the portfolio's (nor Upwork's).
  const allowed = allowedLinks.map(normalLink).filter(Boolean);
  const inEmail = (start: number) => emails.some(([a, b]) => start >= a && start < b);
  add(
    'link',
    'Link not in your portfolio',
    matches(value, /\bhttps?:\/\/[^\s<>()]+|\bwww\.[^\s<>()]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|dev|app|co|ai|me|site|xyz|tech|design|studio)(?:\/[^\s<>()]*)?/gi, (m) => {
      if (inEmail(m.index ?? 0) || value[(m.index ?? 0) - 1] === '@') return false;
      const link = normalLink(m[0]);
      if (/^([a-z0-9-]+\.)*upwork\.com(\/|$)/.test(link)) return false;
      return !allowed.some((ok) => link === ok || link.startsWith(`${ok}/`));
    }),
  );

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
  add('caps', 'ALL CAPS', matches(value, /\b[A-Z]{2,}(?:[ \t]+[A-Z]{2,}){2,}\b/g));

  // The same sentence twice.
  const seen = new Map<string, number>();
  const repeats: Array<[number, number]> = [];
  for (const match of value.matchAll(/[^.!?\n]+[.!?]?/g)) {
    const key = match[0].toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
    if (key.length < 25) continue;
    if (seen.has(key)) repeats.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
    else seen.set(key, match.index ?? 0);
  }
  add('repeat', 'Same sentence twice', repeats);

  if (value.length > COVER_LETTER_LIMIT) {
    issues.push({ kind: 'length', label: `Too long: ${value.length.toLocaleString('en-US')} of ${COVER_LETTER_LIMIT.toLocaleString('en-US')} characters`, count: 1, ranges: [[COVER_LETTER_LIMIT, value.length]] });
  }
  return { words: value.trim() ? value.trim().split(/\s+/).length : 0, chars: value.length, limit: COVER_LETTER_LIMIT, issues };
}
