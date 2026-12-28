/**
 * The auto follow-up (PLAN.md §9, 2026-12-21).
 *
 * When a proposal email goes out, its follow-up is planned: the proposal's time plus the user's days (1 by default),
 * moved into the client's working hours (8–17, Monday to Friday, in the time zone of the client's country). At the
 * same moment the default AI writes its text (the "Follow-up email (AI)" prompt, user: "when Apply, prepare the
 * follow-up message with the default AI"), kept as the job's follow-up so the user can read and change it first. A
 * follow-up the user typed is never replaced.
 *
 * Every minute: AI texts that are ready are kept, and due follow-ups go like Follow up (same mailbox, bidder and
 * thread, through the gap queue or betaM). One does not go when the client replied (the job is Reply), a follow-up
 * went already, or nobody is left to email (all "No more emails" / "Address not found").
 */
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { getMailAi } from './mail-ai.js';
import { nextWorkTime, zoneOf } from './mail-inbox.js';
import { stopAutoFollow } from './mail-replies.js';
import { followUpSend, getEmail, mailSettings, startFollowUpAi, type EmailView } from './proposal-mail.js';
import { mailboxOffNote } from './upwork-mailboxes.js';
import { findOwned, type UpworkActor } from './upwork.service.js';
import { ownLink } from './proposal.service.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** How long past its time a follow-up waits for the AI's text before it is given up. */
const TEXT_WAIT_MS = 3 * HOUR;
const ASKED_AGAIN = 'The AI was asked again for the text.';

/** When the follow-up goes: `sentAt` plus the days, in the client's working hours (country not known: as is). */
export function followTime(sentAt: Date, days: number, country: string | null | undefined): Date {
  return nextWorkTime(new Date(sentAt.getTime() + days * DAY), zoneOf(country));
}

const linkOf = (userId: string, jobUserId: string) => findOwned({ id: userId, upwork: 'user' } as UpworkActor, jobUserId);

/** The default AI writes the follow-up's text (the job keeps it when it is done). */
async function writeText(userId: string, jobUserId: string): Promise<void> {
  try {
    const run = await startFollowUpAi(await linkOf(userId, jobUserId));
    await prisma.upworkJobUser.update({ where: { id: jobUserId }, data: { autoFollowAiId: run.id } });
  } catch (error) {
    const why = error instanceof Error ? error.message : 'The AI could not be asked.';
    await prisma.upworkJobUser.update({ where: { id: jobUserId }, data: { autoFollowNote: `The AI could not write the text: ${why}`.slice(0, 300) } });
  }
}

/** A proposal email went out (recordSent): its follow-up is planned and its text asked of the AI. */
export async function planAutoFollow(jobUserId: string, sentAt = new Date()): Promise<void> {
  const link = await prisma.upworkJobUser.findUnique({
    where: { id: jobUserId },
    select: { id: true, userId: true, proposalFollowUp: true, autoFollowAiId: true, autoFollowState: true, job: { select: { clientCountry: true } } },
  });
  // The job's own choice wins ("each mail, each job", 2026-12-21), then the mailbox's, then My profile's.
  if (!link || link.autoFollowState === 'off') return;
  const settings = await mailSettings(link.userId);
  if (link.autoFollowState !== 'on') {
    if (!settings.autoFollow) return;
    const bid = await prisma.upworkMailSent.findFirst({
      where: { jobUserId: link.id, kind: { not: 'followup' } },
      orderBy: { sentAt: 'desc' },
      select: { mailbox: { select: { address: true, autoFollow: true } } },
    });
    if (bid?.mailbox && !bid.mailbox.autoFollow) {
      await prisma.upworkJobUser.update({ where: { id: link.id }, data: { autoFollowState: 'stopped', autoFollowNote: mailboxOffNote(bid.mailbox.address) } });
      return;
    }
  }
  await prisma.upworkJobUser.update({
    where: { id: link.id },
    data: { autoFollowAt: followTime(sentAt, settings.autoFollowDays, link.job.clientCountry), autoFollowState: 'waiting', autoFollowNote: null },
  });
  if (!link.proposalFollowUp?.trim() && !link.autoFollowAiId) await writeText(link.userId, link.id);
}

/**
 * One job's auto follow-up off (on: false; also for a proposal sent again) or on. Before the proposal went it is
 * only the choice; after it, on plans the follow-up.
 */
export async function setAutoFollow(actor: UpworkActor, id: string, on: boolean): Promise<EmailView> {
  const link = await ownLink(actor, id);
  if (!on) {
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { autoFollowState: 'off', autoFollowNote: null } });
    return getEmail(actor, id);
  }
  const bid = await prisma.upworkMailSent.findFirst({ where: { jobUserId: link.id, kind: { not: 'followup' } }, orderBy: { sentAt: 'desc' }, select: { sentAt: true } });
  if (!bid) {
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { autoFollowState: 'on', autoFollowNote: null } });
    return getEmail(actor, id);
  }
  const settings = await mailSettings(link.userId);
  const planned = followTime(bid.sentAt, settings.autoFollowDays, link.job.clientCountry);
  // Its time has passed already: the next working hour from now (a few minutes on, so it can be cancelled).
  const at = planned.getTime() > Date.now() ? planned : nextWorkTime(new Date(Date.now() + 10 * 60_000), zoneOf(link.job.clientCountry));
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { autoFollowAt: at, autoFollowState: 'waiting', autoFollowNote: null } });
  if (!link.proposalFollowUp?.trim() && !link.autoFollowAiId) await writeText(link.userId, link.id);
  return getEmail(actor, id);
}

async function bell(userId: string, jobUserId: string, title: string, message: string): Promise<void> {
  await prisma.notification
    .create({ data: { recipientId: userId, title: title.slice(0, 200), message: message.slice(0, 1000), link: `/upwork/jobs/${jobUserId}/proposal` } })
    .catch(() => undefined);
}

/** The AI texts that are ready go into their jobs (a text the user typed meanwhile is kept). */
async function takeTexts(): Promise<void> {
  const writing = await prisma.upworkJobUser.findMany({
    where: { autoFollowAiId: { not: null } },
    select: { id: true, userId: true, autoFollowAiId: true, proposalFollowUp: true },
    take: 50,
  });
  for (const one of writing) {
    const run = await getMailAi(one.userId, one.autoFollowAiId!).catch(() => null);
    if (run && (run.status === 'waiting' || run.status === 'working')) continue;
    const text = run?.status === 'done' ? run.result?.trim() : null;
    await prisma.upworkJobUser.update({
      where: { id: one.id },
      data: {
        autoFollowAiId: null,
        ...(text && !one.proposalFollowUp?.trim() ? { proposalFollowUp: text.slice(0, 8000) } : {}),
        ...(!text ? { autoFollowNote: `The AI could not write the text: ${run?.message ?? 'no answer'}`.slice(0, 300) } : {}),
      },
    });
  }
}

let ticking = false;

/** Every minute: texts taken, and the due follow-ups sent (or stopped, with why). */
export async function tickAutoFollow(now = new Date()): Promise<number> {
  if (ticking) return 0;
  ticking = true;
  let sent = 0;
  try {
    await takeTexts();
    const due = await prisma.upworkJobUser.findMany({
      where: { autoFollowState: 'waiting', autoFollowAt: { lte: now } },
      orderBy: { autoFollowAt: 'asc' },
      select: { id: true, userId: true },
      take: 10,
    });
    for (const row of due) {
      const link = await linkOf(row.userId, row.id).catch(() => null);
      if (!link) {
        await stopAutoFollow(row.id, 'The job is gone.');
        continue;
      }
      if (link.status === 'REPLY') {
        await stopAutoFollow(link.id, 'The client replied.');
        continue;
      }
      if (link.status === 'WARM') {
        await stopAutoFollow(link.id, 'The job is marked Warm.');
        continue;
      }
      const rows = await prisma.upworkMailSent.findMany({ where: { jobUserId: link.id }, orderBy: { sentAt: 'desc' }, take: 20, select: { kind: true, sentAt: true } });
      const bid = rows.find((one) => one.kind !== 'followup');
      if (!bid) {
        await stopAutoFollow(link.id, 'No proposal email was sent.');
        continue;
      }
      if (rows.some((one) => one.kind === 'followup' && one.sentAt > bid.sentAt)) {
        await stopAutoFollow(link.id, 'A follow-up went already.');
        continue;
      }
      if (!link.proposalFollowUp?.trim()) {
        const late = now.getTime() - (link.autoFollowAt?.getTime() ?? now.getTime()) > TEXT_WAIT_MS;
        if (link.autoFollowAiId && !late) continue;
        if (!late && link.autoFollowNote !== ASKED_AGAIN) {
          await writeText(link.userId, link.id);
          await prisma.upworkJobUser.update({ where: { id: link.id }, data: { autoFollowNote: ASKED_AGAIN } });
          continue;
        }
        if (!late) continue;
        const why = 'The AI wrote no follow-up text. Write it on the Mail tab and press Follow up.';
        await stopAutoFollow(link.id, why);
        await bell(link.userId, link.id, `Auto follow-up not sent: “${link.job.title}”`, why);
        continue;
      }
      try {
        await followUpSend(link);
        await prisma.upworkJobUser.update({ where: { id: link.id }, data: { autoFollowState: 'sent', autoFollowNote: null } });
        sent += 1;
      } catch (error) {
        const why = (error instanceof Error ? error.message : 'Not sent.').slice(0, 300);
        // Warm-up or the daily limit, or an email of this job going now: it tries again later.
        const later = /warming up|daily limit/i.test(why) ? HOUR : /is sending|queued/i.test(why) ? 10 * 60_000 : 0;
        if (later) {
          await prisma.upworkJobUser.update({ where: { id: link.id }, data: { autoFollowAt: new Date(now.getTime() + later), autoFollowNote: why } });
          continue;
        }
        await stopAutoFollow(link.id, why);
        await bell(link.userId, link.id, `Auto follow-up not sent: “${link.job.title}”`, why);
      }
    }
  } catch (error) {
    logger.warn({ err: error }, 'Auto follow-ups were not looked at');
  } finally {
    ticking = false;
  }
  return sent;
}

/** In the background from the server's start: every minute. */
export function startAutoFollow(): void {
  const timer = setInterval(() => void tickAutoFollow(), 60_000);
  timer.unref();
}
