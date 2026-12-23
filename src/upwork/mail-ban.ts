/**
 * Who is never emailed (user, 2026-12-23: "ban"): an address that bounced ("Address not found"), and one whose person
 * unsubscribed (wrote "remove me", or pressed the one-click link; PLAN.md §9). One user's mark counts for **every**
 * romva user and mailbox. A user's own "No more emails" list counts for that user.
 *
 * Checked at the last step of every way out (`sendFrom`, and `startMailTask` for the browser), so no page, queue or
 * auto follow-up gets past it. The user who got the mark takes the ban off (✕).
 *
 * On its own (only prisma): the files that send are imported by the ones that read the inbox.
 */
import type { Prisma } from '../generated/prisma/client.js';
import { BadRequestError } from '../http/errors.js';
import { prisma } from '../prisma.js';

/**
 * Gmail's feed (betaM) may say only "Your message to x has been blocked", without the server's reason: that can be the
 * sender's own mailbox refused, so it counts for that user only.
 */
const reasonUnknown: Prisma.UpworkMailMarkWhereInput = { kind: 'bounced', via: 'betam', snippet: { contains: 'has been blocked', mode: 'insensitive' } };

export interface Banned {
  /** "Address not found". */
  bounced: string[];
  /** Unsubscribed, or on the user's own "No more emails". */
  stopped: string[];
  /** Those banned by another user's mark only. */
  byOthers: string[];
}

const listOf = (to: string | string[]) => [...new Set([to].flat().flatMap((one) => one.split(/[,;]/)).map((one) => one.trim().toLowerCase()).filter(Boolean))];

/** Which of these addresses this user may not email. */
export async function bannedAmong(userId: string, to: string | string[]): Promise<Banned> {
  const emails = listOf(to);
  if (!emails.length) return { bounced: [], stopped: [], byOthers: [] };
  const [marks, settings] = await Promise.all([
    prisma.upworkMailMark.findMany({
      where: { email: { in: emails }, kind: { in: ['bounced', 'unsubscribed'] }, OR: [{ userId }, { NOT: reasonUnknown }] },
      select: { email: true, kind: true, userId: true },
    }),
    prisma.upworkUserSettings.findUnique({ where: { userId }, select: { noMoreEmails: true } }),
  ]);
  const own = new Set(Array.isArray(settings?.noMoreEmails) ? settings.noMoreEmails.map((one) => String(one).trim().toLowerCase()) : []);
  const has = (email: string, kind: string) => marks.some((mark) => mark.email === email && mark.kind === kind);
  return {
    bounced: emails.filter((email) => has(email, 'bounced')),
    stopped: emails.filter((email) => own.has(email) || has(email, 'unsubscribed')),
    byOthers: emails.filter((email) => !own.has(email) && marks.some((mark) => mark.email === email) && !marks.some((mark) => mark.email === email && mark.userId === userId)),
  };
}

/**
 * Throws when one of `to` ("a@x.com, b@y.com") may not be emailed. `anyway`: a reply the user sends by hand to someone
 * who unsubscribed, after the page's warning (Upwork → Mail); an address that bounced is refused even so.
 */
export async function refuseBanned(userId: string, to: string | string[], { anyway = false }: { anyway?: boolean } = {}): Promise<void> {
  const { bounced, stopped, byOthers } = await bannedAmong(userId, to);
  const others = (list: string[]) => list.every((email) => byOthers.includes(email));
  if (bounced.length) {
    throw new BadRequestError(
      `Address not found: an email to ${bounced.join(', ')} came back before, so romva does not send to it again. ` +
        (others(bounced) ? 'Another romva user got that answer.' : 'If the address is right, remove its “Address not found” mark (✕) first.'),
    );
  }
  if (stopped.length && !anyway) {
    throw new BadRequestError(`${stopped.join(', ')} unsubscribed or is marked “No more emails”${others(stopped) ? ' (another romva user’s email)' : ''}: romva does not send to it.`);
  }
}
