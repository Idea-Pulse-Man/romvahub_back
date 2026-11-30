/**
 * Which application an email is about.
 *
 * The email went to the Profile's address, so only that Profile's
 * applications are looked at. Each is scored by where its company appears:
 * the sender's name or domain (strongest: "Acme Recruiting",
 * talent@acme.com), the subject, then the body. The role's title in the email
 * breaks a tie between two applications at one company. A recruiter's job is
 * also matched by its agency and its end client, as the job check named them.
 */
import { companyKey } from '../domain/company.js';

export interface BidCandidate {
  id: string;
  company: string;
  role: string;
  /** The agency and the client, from the job check (recruiter jobs). */
  otherNames: string[];
  /** When it was sent, else saved: the newer wins a tie. */
  at: Date;
}

export interface MatchMail {
  subject: string;
  fromName: string;
  fromAddress: string;
  body: string;
}

function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

interface Haystack {
  spaced: string;
  joined: string;
}

function haystack(text: string): Haystack {
  const list = words(text);
  return { spaced: ` ${list.join(' ')} `, joined: list.join('') };
}

/** Whether a name appears in the text: long names anywhere, short ones as whole words only ("HP" is not in "shop"). */
function mentions(text: Haystack, name: string): boolean {
  const key = companyKey(name);
  if (!key || key.length < 2) return false;
  if (key.length >= 5) return text.joined.includes(key);
  // The key itself ("Acme Inc." → "acme"), or the name as written ("H P" style names).
  if (text.spaced.includes(` ${key} `)) return true;
  const nameWords = words(name).join(' ');
  return Boolean(nameWords) && text.spaced.includes(` ${nameWords} `);
}

/** Domains that say nothing about the employer: mail and applicant-tracking hosts. */
const GENERIC_DOMAINS =
  /(gmail|outlook|hotmail|yahoo|icloud|proton|aol|greenhouse|lever|ashbyhq|workday|myworkday|icims|smartrecruiters|jobvite|bamboohr|breezy|workable|recruitee|teamtailor|jazzhr|applytojob|paylocity|ultipro|adp|successfactors|taleo|oraclecloud|dayforce|rippling|gusto|linkedin|indeed|ziprecruiter|glassdoor|dice|wellfound|hire|mail|email|notifications?|noreply|no-reply)/i;

function senderDomainLabel(address: string): string {
  const domain = address.split('@')[1]?.toLowerCase() ?? '';
  const parts = domain.split('.').filter(Boolean);
  // The registrable label: "talent.acme.com" → "acme", "acme.co.uk" → "acme".
  const label = parts.length >= 3 && parts[parts.length - 2]!.length <= 3 ? parts[parts.length - 3] : parts[parts.length - 2];
  return label && !GENERIC_DOMAINS.test(label) ? label : '';
}

export function scoreBid(mail: MatchMail, bid: BidCandidate): number {
  const from = haystack(mail.fromName);
  const subject = haystack(mail.subject);
  const body = haystack(mail.body.slice(0, 12_000));
  const domain = senderDomainLabel(mail.fromAddress);

  let score = 0;
  for (const name of [bid.company, ...bid.otherNames].filter(Boolean)) {
    let s = 0;
    if (mentions(from, name)) s = Math.max(s, 4);
    const key = companyKey(name);
    if (domain && key && (key === domain || (key.length >= 4 && (key.startsWith(domain) || domain.startsWith(key))))) {
      s = Math.max(s, 4);
    }
    if (mentions(subject, name)) s = Math.max(s, 3) + (s >= 3 ? 1 : 0);
    if (mentions(body, name)) s = Math.max(s, 2);
    score = Math.max(score, s);
  }
  if (score === 0) return 0;

  // The role's title, when it is specific enough to mean something.
  const role = words(bid.role).join(' ');
  if (role.length >= 8 && (subject.spaced.includes(` ${role} `) || body.spaced.includes(` ${role} `))) score += 2;
  return score;
}

/** The application the email is about, or null when none is named clearly enough. */
export function bestBid(mail: MatchMail, bids: BidCandidate[]): { bid: BidCandidate; score: number } | null {
  let best: { bid: BidCandidate; score: number } | null = null;
  for (const bid of bids) {
    const score = scoreBid(mail, bid);
    if (score < 2) continue;
    if (!best || score > best.score || (score === best.score && bid.at > best.bid.at)) best = { bid, score };
  }
  return best;
}
