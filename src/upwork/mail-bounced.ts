/**
 * An address that bounced ("Address not found", PLAN.md §9) is never emailed again (user, 2026-12-23: "ban resend").
 * Checked at the last step of every way out (`sendFrom`, and `startMailTask` for the browser), so no page, queue or
 * reply gets past it. A wrong mark: its ✕ next to the email takes the ban off.
 *
 * On its own (only prisma): the files that send are imported by the ones that read the inbox.
 */
import { BadRequestError } from '../http/errors.js';
import { prisma } from '../prisma.js';

/** Throws when one of `to` ("a@x.com, b@y.com") bounced for this user. */
export async function refuseBounced(userId: string, to: string): Promise<void> {
  const emails = [...new Set(to.split(/[,;]/).map((one) => one.trim().toLowerCase()).filter(Boolean))];
  if (!emails.length) return;
  const rows = await prisma.upworkMailMark.findMany({ where: { userId, kind: 'bounced', email: { in: emails } }, select: { email: true }, distinct: ['email'] });
  if (!rows.length) return;
  const list = rows.map((row) => row.email).join(', ');
  throw new BadRequestError(`Address not found: an email to ${list} came back before, so romva does not send to it again. If the address is right, remove its “Address not found” mark (✕) first.`);
}
