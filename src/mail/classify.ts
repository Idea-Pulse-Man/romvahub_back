/**
 * What one email is, by rules: an emailed code or verification link for an
 * application form, a reply to an application (next step, rejection, the
 * "we received your application" auto-reply), or none of those.
 *
 * Rules first, like the job check: they are free, instant and explainable,
 * and the phrases employers use are few. An email the rules cannot place but
 * that is plainly about hiring comes back `unsure`, and `mail.service.ts` asks
 * the AI about it when a key is set (otherwise it is left alone).
 *
 * A "next step" counts only as a concrete one — an invitation, a request for
 * availability, a scheduling or assessment link. "If your experience matches,
 * we will reach out to schedule an interview" is the auto-reply, not a next
 * step: a sentence with "if / once / should / may / will review…" in it does
 * not count as one.
 */

export type MailKind = 'code' | 'next_step' | 'rejection' | 'received' | 'other';

export interface MailInput {
  subject: string;
  fromName: string;
  fromAddress: string;
  body: string;
}

export interface Classified {
  kind: MailKind;
  /** No rule decided, but the email is about hiring: worth asking the AI. */
  unsure: boolean;
  /** Why, in words ("rules: \"move forward with other candidates\""). */
  reason: string;
  code?: string;
  link?: string;
}

/** Lowercase, one line, typographic quotes made plain. */
function flat(text: string): string {
  return text
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** Sentences, roughly: enough to tell a conditional sentence from a plain one. */
function sentences(text: string): string[] {
  return flat(text)
    .split(/(?<=[.!?])\s+|\s*[\r\n]+\s*|\s+-\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------- codes and links

/** The email is about a code to type (Greenhouse's security code, a sign-in code, an account check). */
const CODE_CONTEXT =
  /\b(verification|verify|security|one[- ]time|confirmation|sign[- ]?in|log[- ]?in|login|access|authentication|activation)\s+(pass)?code\b|\bpasscode\b|\b(otp|one[- ]time password)\b|\byour code\b|\bcode (is|below)\b|\benter (this|the following) code\b/;

/** The email asks to open a link to confirm the address or the new account. */
const LINK_CONTEXT =
  /\b(verify|confirm|validate|activate) (your )?(email|e-mail|email address|account|candidate account|profile)\b|\b(complete|finish) (your )?(registration|sign[- ]?up|account (setup|creation))\b|\bemail (address )?verification\b|\baccount activation\b/;

/** Words a code never is, though they have the shape of one. */
const NOT_CODES = new Set(['code', 'below', 'please', 'thanks', 'thank', 'hello', 'dear', 'security', 'verify', 'minutes', 'expires', 'expire']);

function looksLikeCode(token: string): boolean {
  if (!/^[A-Za-z0-9]{4,10}$/.test(token)) return false;
  if (NOT_CODES.has(token.toLowerCase())) return false;
  // A number of 4 digits that reads as a year is not a code ("© 2026").
  if (/^(19|20)\d{2}$/.test(token)) return false;
  // Letters only is too often a word; mixed or all digits is a code.
  return /\d/.test(token);
}

/**
 * The code in an email that says it holds one: a line that is only the code,
 * else the token right after "code", else a 4–8 digit number near "code".
 */
export function extractCode(body: string, subject = ''): string | undefined {
  const lines = body.split(/\r?\n/).map((line) => line.trim());

  // A line that is the code alone, after a line that talks about the code.
  let sawCodeLine = false;
  for (const line of lines) {
    if (/code|passcode|otp/i.test(line)) sawCodeLine = true;
    const bare = line.replace(/^[\s*"'`:|-]+|[\s*"'`.|-]+$/g, '');
    if (sawCodeLine && looksLikeCode(bare)) return bare;
  }

  const text = `${subject}\n${body}`;
  // "Your code is 123456", "security code: aB3dE9fG", "code - 4821".
  const after = /\b(?:pass)?code\b(?:\s+(?:is|was))?\s*[:\-–—=]?\s*["'`*]?([A-Za-z0-9]{4,10})\b/gi;
  for (const match of text.matchAll(after)) {
    if (looksLikeCode(match[1]!)) return match[1]!;
  }
  // "123456 is your verification code".
  const before = /\b([A-Za-z0-9]{4,10})\s+is\s+your\s+(?:\w+\s+){0,2}code\b/i.exec(text);
  if (before && looksLikeCode(before[1]!)) return before[1]!;

  // A lone 6-digit number in an email about a code.
  const digits = /(?<![\d-])(\d{6})(?![\d-])/.exec(body);
  return digits?.[1];
}

/** The link to open in an email that asks to confirm the address or account. */
export function extractLink(body: string): string | undefined {
  const urls = [...body.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)].map((m) => m[0]!.replace(/[.,;]+$/, ''));
  return (
    urls.find((url) => /verif|confirm|activat|validat|token=|registration|signup|sign-up|email-check/i.test(url)) ??
    undefined
  );
}

// ---------------------------------------------------------------- replies to applications

/** About hiring at all: without one of these, rejection-like words are about something else. */
const HIRING =
  /\b(application|applied|applying|position|role|candidate|candidacy|opportunity|interview|recruit\w*|hiring|talent|resume|job|req(uisition)?)\b/;

const REJECTION: RegExp[] = [
  /\b(decided|chosen|elected|opted|choose|decide|made the decision) to (move|go) forward with (other|another|different|a different|the other|candidates|applicants)/,
  /\bmove forward with (other|another|different) (candidates?|applicants?|individuals?)/,
  /\b(not|won't|will not|unable to|cannot|can't) (be )?(moving|move|proceed(ing)?|going|advance|advancing) (forward |ahead )?with your (application|candidacy|profile)/,
  /\bnot (to )?(move|moving|proceed|proceeding|advance|advancing) (forward )?with your (application|candidacy)/,
  /\b(decided|chosen|decision) to (pursue|proceed with|continue with) (other|another|different) (candidates?|applicants?)/,
  /\bpursue other (candidates?|applicants?)\b/,
  /\bregret to (inform|let you know|tell you)\b/,
  /\b(will not|won't|are not|aren't) (be )?(moving|proceeding) (forward|ahead)\b/,
  /\bno longer (being )?(considered|under consideration|in consideration)\b/,
  /\bposition has (already )?been filled\b/,
  /\b(you were|you have|you've|have) not been selected\b/,
  /\bnot (been )?selected (to move forward|for (this|the) (role|position|opportunity))\b/,
  /\bcandidates? (whose|who|with) [^.]{0,80}(more closely|better|best) (match|matches|matched|align|aligns|aligned|fit|fits)/,
  /\bdecided not to (proceed|move forward|advance|continue)\b/,
  /\bnot (the right |a )?(fit|match) (for|at) this time\b/,
  /\b(position|role|requisition|job) (has been|was|is now|have been) (closed|cancell?ed|filled|put on hold)\b/,
  /\bunable to offer you\b/,
  /\bnot moving forward\b/,
  /\bwe will not be (able to )?(offer|proceed|move)/,
];

/** A concrete next step. Checked sentence by sentence (see `CONDITIONAL`). */
const NEXT_STEP: RegExp[] = [
  /\b(would|'d|we'd) (like|love) to (schedule|set up|arrange|invite you|speak|chat|talk|connect|meet|have a (call|chat|conversation)|move (you )?forward (with you|to the next))/,
  /\binvite you (to|for) (an? |the |our )?(interview|phone|video|virtual|call|screen|conversation|chat|next (step|round|stage)|assessment|on[- ]?site|technical)/,
  /\binvit(e|ing) you to (complete|take|participate)/,
  /\b(let (me|us) know|share|send( me| us)?|provide|reply with) (your |a few |some |the )?(availability|available (times|dates|slots)|times that work|a (good )?time that works)/,
  /\b(what|when) (is|are|would be) your availability\b/,
  /\b(schedule|book|pick|select|choose|find) (a|your|an?) (time|slot|date|interview|call|meeting)\b/,
  /\bschedul(e|ing) (an? |your |the |our )?(interview|phone screen|phone call|video call|call|meeting|chat|conversation|zoom|teams)\b/,
  /\b(are you|would you be) (available|free|open) (for|to|this|next|on|tomorrow)/,
  /\binterview (invitation|invite|request|confirmation|scheduled|details)\b/,
  /\b(moved?|moving|advance[ds]?|advancing) (you |your application )?(forward |on )?(to|into) the (next|interview|following) (step|round|stage|phase)/,
  /\b(complete|take|finish) (the|an|our|a|this) (online |technical |coding |short |brief |skills? )?(assessment|test|challenge|questionnaire|exercise|evaluation)\b/,
  /\btake[- ]home (assignment|exercise|test|challenge|project)\b/,
  /\b(pleased|happy|excited|delighted|glad) to (invite|offer|extend|let you know that you)/,
  /\b(extend|offer) (you )?(an|the|this) offer\b|\boffer letter\b/,
  /calendly\.com\/|goodtime\.io|cal\.com\/|calendar\.app\.google|calendar\.google\.com\/calendar\/appointments|outlook\.office(365)?\.com\/(owa\/calendar|book)|bookings\.|\/schedul(e|ing)\//,
  /\b(hackerrank|codesignal|codility|testgorilla|hirevue|karat|coderbyte|qualified\.io|vervoe|canditech|criteria ?corp|imocha|mettl)\b/,
];

/** A sentence about what *may* happen later: the auto-reply's promise, not a step. */
const CONDITIONAL =
  /\b(if|should|once|may|might|in the event|whether|unless|will review|after (we )?review|we will be in touch|will reach out|will contact you|will be contacting|are reviewing|review (your|all) application|qualifications match|best qualified)\b/;

const RECEIVED: RegExp[] = [
  /\bthank(s| you) (so much )?for (applying|your application|your interest|submitting|considering)/,
  /\b(we('ve| have)|has been|have) (successfully )?received your (application|resume|submission)/,
  /\byour application (has been|was|is) (successfully )?(received|submitted|complete)/,
  /\bapplication (received|submitted|confirmation|complete)\b/,
  /\bwe('ll| will) (be in touch|review|reach out|contact you|get back to you)\b/,
  /\bif (your|there is a|we|you are) (qualifications|skills|experience|background|match|selected|a (good )?fit)/,
];

/** Job alerts and newsletters: about jobs, never a reply to an application. */
const ALERT_SENDER =
  /jobalert|job-alert|jobs-listings|jobs-noreply@linkedin|newsletter|digest|marketing|promo|recommendations@|alert@indeed|noreply@glassdoor|@ziprecruiter|@e\.dice|@talent\.com|@hiring\.cafe/i;

function quoted(re: RegExp, text: string): string {
  const match = re.exec(text);
  return match ? `"${match[0].slice(0, 70)}"` : '';
}

export function classify(mail: MailInput): Classified {
  const head = flat(`${mail.subject}\n${mail.body.slice(0, 2500)}`);
  const all = flat(`${mail.subject}\n${mail.body.slice(0, 12_000)}`);

  // An emailed code or link first: betaR waits for it.
  if (CODE_CONTEXT.test(head)) {
    const code = extractCode(mail.body, mail.subject);
    const link = code ? undefined : LINK_CONTEXT.test(head) ? extractLink(mail.body) : undefined;
    if (code || link) {
      return {
        kind: 'code',
        unsure: false,
        reason: `rules: ${quoted(CODE_CONTEXT, head)}`,
        ...(code ? { code } : {}),
        ...(link ? { link } : {}),
      };
    }
  }
  if (LINK_CONTEXT.test(head)) {
    const link = extractLink(mail.body);
    if (link) return { kind: 'code', unsure: false, reason: `rules: ${quoted(LINK_CONTEXT, head)}`, link };
  }

  if (ALERT_SENDER.test(mail.fromAddress) || !HIRING.test(all)) {
    return { kind: 'other', unsure: false, reason: 'rules: not about an application' };
  }

  const rejection = REJECTION.find((re) => re.test(all));
  const next = sentences(`${mail.subject}\n${mail.body.slice(0, 12_000)}`)
    .filter((sentence) => !CONDITIONAL.test(sentence))
    .map((sentence) => ({ sentence, re: NEXT_STEP.find((re) => re.test(sentence)) }))
    .find((hit) => hit.re);
  const received = RECEIVED.find((re) => re.test(all));

  if (rejection && next) {
    return { kind: 'other', unsure: true, reason: `rules: both ${quoted(rejection, all)} and ${quoted(next.re!, next.sentence)}` };
  }
  if (rejection) return { kind: 'rejection', unsure: false, reason: `rules: ${quoted(rejection, all)}` };
  if (next) return { kind: 'next_step', unsure: false, reason: `rules: ${quoted(next.re!, next.sentence)}` };
  if (received) return { kind: 'received', unsure: false, reason: `rules: ${quoted(received, all)}` };
  return { kind: 'other', unsure: true, reason: 'rules: about hiring, no rule decided' };
}
