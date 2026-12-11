/**
 * "Copy reviews" on an Upwork job: the freelancers' reviews of the client
 * (12-10, the user: "copy the review from freelancer to client"), never the
 * client's own reviews of their freelancers (the "To freelancer:" parts).
 *
 * betaU 2.3.1+ sends them ready (`context.freelancerReviews`). For a job saved
 * before, they come from the client's history betaU kept (`clientReviewText`).
 */

const DATES = /^[A-Z][a-z]{2} \d{4}(?:\s*[-–]\s*(?:[A-Z][a-z]{2} \d{4}|Present|Now))?$/;
const NO_REVIEW = /^No feedback given$/i;
const HEADING = /^Client.{0,2}s recent history\b/i;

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

  const lines = text.split('\n').map((line) => line.trim());
  const out: string[] = [];
  lines.forEach((line, at) => {
    const to = /^To freelancer:\s*(.*)$/i.exec(line);
    if (!to || at < 2) return;
    const review = lines[at - 1]!;
    if (!review || NO_REVIEW.test(review) || HEADING.test(review)) return;
    const dates = DATES.test(lines[at - 2]!) ? lines[at - 2]! : null;
    const title = dates ? lines[at - 3] : lines[at - 2];
    out.push('', [title && !HEADING.test(title) ? title : 'A job', dates].filter(Boolean).join(' · '));
    out.push(to[1] ? `From ${to[1]}` : 'From the freelancer', review);
  });
  const count = out.filter((line) => line === '').length;
  return count ? [`Freelancers’ reviews of the client (${count})`, ...out].join('\n') : null;
}

/** What "Copy reviews" gives: betaU's own copy (2.3.1+), else the one from the kept history. */
export function reviewsToCopy(row: { freelancerReviewText: string | null; clientReviewText: string | null }): string | null {
  return row.freelancerReviewText || freelancerReviewsFromHistory(row.clientReviewText);
}
