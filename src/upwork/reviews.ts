/**
 * The reviews of an Upwork client's past jobs, read from what betaU sends or sent (no database here:
 * `client-reviews.ts` keeps them).
 *
 * Each past job can have two, always marked apart (2026-12-24, the user: "Both, marked apart"):
 * - `freelancer`: what the freelancer wrote about the client ("freelancer → client");
 * - `client`: what the client wrote about the freelancer, Upwork's "To freelancer:" part ("client → freelancer").
 *
 * The job page copies each side with its own button, and the client analysis is to use both. Finding who the
 * client is or their contact uses the first side only (`withoutClientsReviews`).
 *
 * betaU 3.1.3+ sends the past jobs ready (`context.pastJobs`); for older jobs they come from the kept texts.
 */

export type ReviewSide = 'freelancer' | 'client';

export interface OneReview {
  rating: number | null;
  review: string;
}
export interface PastJob {
  title: string;
  dates: string | null;
  freelancer: string;
  byFreelancer: OneReview | null;
  byClient: OneReview | null;
}

const DATES = /^[A-Z][a-z]{2} \d{4}(?:\s*[-–]\s*(?:[A-Z][a-z]{2} \d{4}|Present|Now))?$/;
const NO_REVIEW = /^No feedback given$/i;
const HEADING = /^Client.{0,2}s recent history\b/i;
const TO = /^To freelancer:\s*(.*)$/i;

// ------------------------------------------------------------------ the kept texts

/** A history as the page shows it ("Rating is 5 out of 5.", "Billed: $90"), not the one made from Upwork's own data. */
const isPage = (text: string) => /^\s*(?:Rating is |Billed:)/im.test(text);

/** "To freelancer: Bob S." and the client's review of Bob, up to the dates, "Billed:" or "View more". */
const PAGE_TO = /To freelancer:?[\s\S]*?(?=\n\s*[A-Z][a-z]{2} \d{4}\s*[-–]|Billed:|\n\s*View more|$)/gi;
const PAGE_DATES = /\b[A-Z][a-z]{2} \d{4}\s*[-–]\s*(?:[A-Z][a-z]{2} \d{4}|Present|Now)\b/;
const NOT_TITLE =
  /^(?:Client.{0,2}s recent history|Rating is|\d(?:\.\d+)?(?:\s|$)|[A-Z][a-z]{2} \d{4}\s*[-–]|\d[\d,.]*\+? hrs?\b|Billed:|No feedback given|Fixed[- ]price|Hourly|View more|Jobs in progress|\$)/i;

const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** A review's lines, with its stars taken off the front. Null: neither words nor stars. */
function ratedText(text: string): OneReview | null {
  let rating: number | null = null;
  const take = (_: string, stars: string) => {
    rating ??= Number(stars) || null;
    return ' ';
  };
  const review = text
    .replace(/Rating is ([\d.]+) out of 5\.?/gi, take)
    .replace(/^\s*(\d(?:\.\d+)?)(?=\s|$)/, take)
    .replace(new RegExp(PAGE_DATES.source, 'g'), ' ')
    .replace(/No feedback given|Jobs? in progress/gi, ' ')
    .replace(/(?:…|\.\.\.)\s*more\s*$/i, '…')
    .replace(/\s+/g, ' ')
    .trim();
  return review || rating !== null ? { rating, review } : null;
}

/** The page's history, as betaU's own `pastJobs` reads it (lib/upwork-parse.js). */
function pageJobs(text: string): PastJob[] {
  const blocks = [...text.matchAll(PAGE_TO)];
  let from = 0;
  return blocks.flatMap((block, i) => {
    const end = block.index + block[0].length;
    const before = linesOf(text.slice(from, block.index));
    from = end;
    const at = before.findIndex((line) => !NOT_TITLE.test(line));
    if (at < 0) return [];
    // The dates come after the reviews (then before the next job's title), or before them.
    let dates: string | null = null;
    for (const line of linesOf(text.slice(end, blocks[i + 1]?.index))) {
      if (!NOT_TITLE.test(line)) break;
      dates ??= PAGE_DATES.exec(line)?.[0] ?? null;
    }
    dates ??= PAGE_DATES.exec(before.slice(at).join('\n'))?.[0] ?? null;
    const rest = block[0].replace(/^To freelancer:?\s*/i, '');
    const freelancer = (/^[^\n]*?(?=\s*(?:\d(?:\.\d+)?(?:\s|$)|Rating is|No feedback given|\n|$))/.exec(rest)?.[0] ?? '').trim();
    return [
      {
        title: before[at]!,
        dates,
        freelancer,
        byFreelancer: ratedText(before.slice(at + 1).join('\n')),
        byClient: ratedText(rest.slice(rest.indexOf(freelancer) + freelancer.length)),
      },
    ];
  });
}

/**
 * Whether the line after "To freelancer: Name" (at `to`) is the client's review of them. The text made from Upwork's
 * data has per job: title, dates (when known), the freelancer's review or "No feedback given", the name, and that
 * review only when there is one; so the lines up to the next name tell.
 */
function hasClientsReview(lines: string[], to: number): boolean {
  let next = to + 1;
  while (next < lines.length && !TO.test(lines[next]!)) next += 1;
  const between = next - to - 1;
  if (next === lines.length) return between > 0 && !DATES.test(lines[to + 2] ?? '');
  return between === (DATES.test(lines[next - 2]!) ? 4 : 3);
}

/** The history made from Upwork's own data (betaU's `historyText`). It has no stars. */
function dataJobs(text: string): PastJob[] {
  const lines = linesOf(text);
  return lines.flatMap((line, at) => {
    const to = TO.exec(line);
    if (!to || at < 2) return [];
    const review = lines[at - 1]!;
    const dates = DATES.test(lines[at - 2]!) ? lines[at - 2]! : null;
    const title = (dates ? lines[at - 3] : lines[at - 2]) ?? '';
    return [
      {
        title: HEADING.test(title) ? '' : title,
        dates,
        freelancer: to[1]!.trim(),
        byFreelancer: NO_REVIEW.test(review) || HEADING.test(review) ? null : { rating: null, review },
        byClient: hasClientsReview(lines, at) ? { rating: null, review: lines[at + 1]! } : null,
      },
    ];
  });
}

/** The past jobs in a history betaU sent before 3.1.3, with both reviews. None without its "To freelancer:" parts. */
export function pastJobsFromHistory(history: string | null | undefined): PastJob[] {
  const text = history?.trim() ?? '';
  if (!/To freelancer:/i.test(text)) return [];
  const jobs = isPage(text) ? pageJobs(text) : dataJobs(text);
  // "A job", Jan 2000 stand in for what betaU did not send (`historyOf`): the same jobs come with their titles elsewhere.
  return jobs.filter((job) => job.dates !== 'Jan 2000 - Jan 2000' && (job.byFreelancer || job.byClient));
}

/** The past jobs in betaU's own copy of the freelancers' reviews (2.3.1+, as `reviewsText` writes it): that side only, with its stars. */
function pastJobsFromCopy(copy: string | null): PastJob[] {
  return (copy ?? '').split(/\n\s*\n/).flatMap((part) => {
    const [head, from, ...words] = linesOf(part);
    const who = /^From (.+?)(?: · Rating ([\d.]+) of 5)?$/.exec(from ?? '');
    if (!head || !who || words.length === 0) return [];
    const cut = head.lastIndexOf(' · ');
    const dates = cut >= 0 && DATES.test(head.slice(cut + 3)) ? head.slice(cut + 3) : null;
    return [
      {
        title: dates ? head.slice(0, cut) : head,
        dates,
        freelancer: who[1] === 'the freelancer' ? '' : who[1]!,
        byFreelancer: { rating: Number(who[2]) || null, review: words.join(' ') },
        byClient: null,
      },
    ];
  });
}

/** The texts of a job betaU's reviews were kept in. */
export interface ReviewTexts {
  clientHistory: string | null;
  clientReviewText: string | null;
  freelancerReviewText: string | null;
}

/** The kept texts of a job → its client's past jobs: the freelancers' side from betaU's own copy (it has the stars) when there is one. */
export function pastJobsOfTexts(row: ReviewTexts): PastJob[] {
  const history = pastJobsFromHistory(row.clientHistory);
  const jobs = history.length > 0 ? history : pastJobsFromHistory(row.clientReviewText);
  const copy = pastJobsFromCopy(row.freelancerReviewText);
  return copy.length > 0 ? [...copy, ...jobs.filter((job) => job.byClient).map((job) => ({ ...job, byFreelancer: null }))] : jobs;
}

/**
 * The reviews as a contact question gets them (2026-12-24, the user: finding the contact does not need the client's
 * reviews of their freelancers): the "To freelancer:" parts left out.
 */
export function withoutClientsReviews(text: string): string {
  if (!/To freelancer:/i.test(text)) return text;
  if (isPage(text)) return text.replace(PAGE_TO, '\n').replace(/\n\s*\n/g, '\n').trim();
  const lines = linesOf(text);
  const out = new Set<number>();
  lines.forEach((line, at) => {
    if (!TO.test(line)) return;
    out.add(at);
    if (hasClientsReview(lines, at)) out.add(at + 1);
  });
  return lines.filter((_, at) => !out.has(at)).join('\n');
}

// ------------------------------------------------------------------ the copy buttons

export interface CopiedReview {
  title: string;
  dates: string | null;
  freelancer: string;
  rating: number | null;
  text: string;
}

/** One side's reviews as the text a copy button gives, newest first as given. Null: none has words. */
export function reviewsText(side: ReviewSide, reviews: CopiedReview[]): string | null {
  const list = reviews.filter((one) => one.text);
  if (list.length === 0) return null;
  const [heading, who] = side === 'freelancer' ? ['Freelancers’ reviews of the client', 'From'] : ['The client’s reviews of freelancers', 'To'];
  return [
    `${heading} (${list.length})`,
    ...list.flatMap((one) => [
      '',
      [one.title || 'A job', one.dates].filter(Boolean).join(' · '),
      [`${who} ${one.freelancer || 'the freelancer'}`, one.rating === null ? null : `Rating ${one.rating} of 5`].filter(Boolean).join(' · '),
      one.text,
    ]),
  ].join('\n');
}

/** One side of the past jobs, for `reviewsText`. */
export const sideOf = (side: ReviewSide, jobs: PastJob[]): CopiedReview[] =>
  jobs.flatMap(({ title, dates, freelancer, byFreelancer, byClient }) => {
    const one = side === 'freelancer' ? byFreelancer : byClient;
    return one ? [{ title, dates, freelancer, rating: one.rating, text: one.review }] : [];
  });

/**
 * The freelancers' reviews of the client, from the history betaU kept for the
 * quick find. A page's history has the "To freelancer:" parts left out already
 * (betaU 1.5.1): it is given as it is. The Upwork API's (betaU 2.0.x) has each
 * job as title, dates, the freelancer's review, "To freelancer: Name" and the
 * client's review of them: only the freelancers' reviews are taken. Null: none.
 */
export function freelancerReviewsFromHistory(history: string | null | undefined): string | null {
  const text = history?.trim();
  if (!text) return null;
  if (!/^To freelancer:/im.test(text)) return text;
  return reviewsText('freelancer', sideOf('freelancer', pastJobsFromHistory(text)));
}

/** "Freelancer → client" for a job whose client has no kept reviews: betaU's own copy (2.3.1+), else from the kept history. */
export function reviewsToCopy(row: { freelancerReviewText: string | null; clientReviewText: string | null }): string | null {
  return row.freelancerReviewText || freelancerReviewsFromHistory(row.clientReviewText);
}
