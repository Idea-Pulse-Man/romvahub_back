/**
 * Compose (PLAN.md §4 phase 2, 2026-12-19): emails that are not proposals — to Person cards, a job's contacts or any
 * address typed. The AI writes the words from the user's notes (a title line, then the letter with "Hi {{name}},"),
 * and the look is a style + brand filled by romva (free), the AI's free design, or a hand edit.
 *
 * Several people: one email each (never CC), their first name in the greeting, sent one by one with the mailbox's
 * gap between them (PLAN.md §7; no gap: a 60–90 s pause) and at most the mailbox's daily limit in 24 hours (My
 * profile → Mail; default 50).
 *
 * The queue here also sends a job's proposal and follow-up that wait for their mailbox's gap (PLAN.md §7). Every email has romva's footer
 * and a plain-text part. "No more emails" addresses are skipped. Browser mailboxes (betaU) are not used here.
 */
import { publish } from './live.js';
import { gapFloorMs, gapMs, inMailboxTurn, lastSentAt, nextSlot, nextWorkTime, sentLastDay, threadOf, warmupOf, zoneOf } from './mail-inbox.js';
import { recordSent, startMailTask } from './upwork-mail-tasks.js';
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { Prisma } from '../generated/prisma/client.js';
import { brandOf } from './mail-brand.js';
import { cleanEmailHtml, emailChecks, withoutFooter, type EmailChecks } from './mail-clean.js';
import { getMailAi, startMailAi, type MailAiView } from './mail-ai.js';
import { composeQuestion, freeQuestion, lookOf, workCards, type ComposePurpose } from './mail-design.js';
import { signatureFor } from './mail-signature.js';
import { emailText, fillStyle, styleOf, withFooter, type EmailParts } from './mail-styles.js';
import { jobRecipients, mailSettings, namesLine } from './proposal-mail.js';
import { bannedAmong } from './mail-ban.js';
import { biddersOf } from './bidders.js';
import { htmlPromptOf, HtmlPromptMissingError, portfolioOf, type StepInput } from './proposal.service.js';
import { splitTitle, proposalResult } from './proposal-text.js';
import { isEmail, ownMailbox, sendFrom } from './upwork-mailboxes.js';
import { findOwned, type UpworkActor } from './upwork.service.js';
import { cvBuildOf, cvFile } from './proposal-cv.js';

export interface DraftRecipient {
  email: string;
  name: string | null;
}

export interface DraftView {
  id: string;
  to: DraftRecipient[];
  purpose: ComposePurpose;
  brief: string;
  subject: string;
  text: string;
  by: 'romva' | 'free' | 'edit';
  styleKey: string;
  brand: { key: string; name: string };
  usePortfolio: boolean;
  /** The email as the first person gets it (null: no words yet). */
  html: string | null;
  plain: string | null;
  designs: string[];
  design: number;
  words: MailAiView | null;
  designRun: MailAiView | null;
  status: string;
  queue: { waiting: number; sent: number; failed: number; items: Array<{ email: string; status: string; message: string | null; sentAt: string | null; sendAfter: string }> };
  checks: EmailChecks | null;
  problems: string[];
  jobUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

type DraftRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkMailDraft.findUnique>>>;

const recipientsOf = (value: unknown): DraftRecipient[] =>
  Array.isArray(value)
    ? value.flatMap((raw): DraftRecipient[] => {
        const row = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
        const email = typeof row['email'] === 'string' ? row['email'].trim().toLowerCase() : '';
        if (!isEmail(email)) return [];
        const name = typeof row['name'] === 'string' && row['name'].trim() ? row['name'].trim() : null;
        return [{ email, name }];
      })
    : [];

const designsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '') : []);

const firstName = (name: string | null) => namesLine(name ? [name] : []) || 'there';

/** "{{name}}" → the reader's first name ("there" when not known). */
const named = (text: string, name: string | null) => text.replace(/\{\{\s*name\s*\}\}/gi, firstName(name));

async function ownDraft(userId: string, id: string): Promise<DraftRow> {
  const row = await prisma.upworkMailDraft.findUnique({ where: { id } });
  if (!row || row.userId !== userId) throw new NotFoundError('No such draft of yours.');
  return row;
}

/** The sender for the footer: the user's last bidder (name, country, postal address). */
async function senderOf(userId: string) {
  const row = await prisma.upworkUserSettings.findUnique({ where: { userId }, select: { proposalBidders: true, portfolio: true } });
  const bidder = biddersOf(row?.proposalBidders)[0] ?? null;
  return { bidder, portfolio: portfolioOf(row?.portfolio) };
}

/** The email for one person, as it goes out; null: no words yet. */
async function render(row: DraftRow, to: DraftRecipient | null, from: string | null = null): Promise<{ subject: string; html: string; text: string } | null> {
  if (!row.text.trim() || !row.subject.trim()) return null;
  const [settings, sender, style, brand] = await Promise.all([mailSettings(row.userId), senderOf(row.userId), styleOf(row.userId, row.styleKey ?? 'web-clean'), brandOf(row.userId, row.brand)]);
  const { cards } = await workCards(row.userId, { refs: [], portfolio: sender.portfolio, choice: { refs: false, portfolio: row.usePortfolio } });
  const letter = named(row.text, to?.name ?? null);
  const parts: EmailParts = {
    subject: named(row.subject, to?.name ?? null),
    letter,
    bidder: sender.bidder?.name ?? null,
    bidderCountry: sender.bidder?.country ?? null,
    client: to?.name ?? null,
    clientLocation: null,
    address: sender.bidder?.address ?? '',
    optOut: settings.optOut,
    unsubscribeTo: settings.unsubscribeLink ? from : null,
    from,
    signature: signatureFor(settings.signatures, sender.bidder?.name),
    brand: lookOf(brand),
    cards,
  };
  const designs = designsOf(row.designs);
  const own = row.by === 'edit' ? row.html : row.by === 'free' ? (designs[0] ?? null) : null;
  const html = own ? withFooter(named(cleanEmailHtml(own), to?.name ?? null), parts) : fillStyle(style.html, parts);
  return { subject: parts.subject, html, text: emailText(parts) };
}

async function viewOf(row: DraftRow): Promise<DraftView> {
  const to = recipientsOf(row.to);
  const [style, brand, words, design, queue] = await Promise.all([
    styleOf(row.userId, row.styleKey ?? 'web-clean'),
    brandOf(row.userId, row.brand),
    row.wordsAiId ? getMailAi(row.userId, row.wordsAiId).catch(() => null) : null,
    row.designAiId ? getMailAi(row.userId, row.designAiId).catch(() => null) : null,
    prisma.upworkMailQueue.findMany({ where: { draftId: row.id }, orderBy: { sendAfter: 'asc' }, take: 300 }),
  ]);
  const shown = await render(row, to[0] ?? null);
  const designs = designsOf(row.designs);
  const problems: string[] = [];
  if (!to.length) problems.push('Add someone to send to.');
  if (!row.subject.trim() || !row.text.trim()) problems.push('Write the email first (✨ Write with AI, or type it).');
  if (row.by === 'free' && !designs.length) problems.push('Make the design first, or let romva make it.');
  // PLAN.md §9: addresses that bounced or unsubscribed (any romva user's) are skipped too.
  const banned = await bannedAmong(row.userId, to.map((one) => one.email));
  const never = [...banned.stopped, ...banned.bounced];
  const blocked = to.filter((one) => never.includes(one.email));
  if (blocked.length) problems.push(`${blocked.length} address${blocked.length > 1 ? 'es are' : ' is'} marked “No more emails” or “Address not found”: skipped.`);
  return {
    id: row.id,
    to,
    purpose: (['intro', 'followup', 'thanks', 'other'].includes(row.purpose) ? row.purpose : 'intro') as ComposePurpose,
    brief: row.brief,
    subject: row.subject,
    text: row.text,
    by: row.by === 'free' || row.by === 'edit' ? row.by : 'romva',
    styleKey: style.key,
    brand: { key: brand.key, name: brand.name },
    usePortfolio: row.usePortfolio,
    html: shown?.html ?? null,
    plain: shown?.text ?? null,
    designs: shown ? await Promise.all(designs.map(async (_, i) => (await render({ ...row, by: 'free', designs: [designs[i]!] }, to[0] ?? null))?.html ?? '')) : [],
    design: 0,
    words,
    designRun: design,
    status: row.status,
    queue: {
      waiting: queue.filter((q) => q.status === 'waiting').length,
      sent: queue.filter((q) => q.status === 'sent').length,
      failed: queue.filter((q) => q.status === 'failed').length,
      items: queue.map((q) => ({ email: q.toEmail, status: q.status, message: q.message, sentAt: q.sentAt?.toISOString() ?? null, sendAfter: q.sendAfter.toISOString() })),
    },
    checks: shown ? emailChecks(shown.html) : null,
    problems,
    jobUserId: row.jobUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** A run that ended is taken into the draft once (the words, or the designs). */
async function takeRuns(row: DraftRow): Promise<DraftRow> {
  let next = row;
  if (row.wordsAiId) {
    const run = await prisma.upworkMailAi.findUnique({ where: { id: row.wordsAiId } });
    if (run?.status === 'done' && run.result) {
      const { subject, text } = splitTitle(proposalResult(run.result));
      next = await prisma.upworkMailDraft.update({ where: { id: row.id }, data: { subject: (subject ?? row.subject).slice(0, 300), text: text.slice(0, 20_000), wordsAiId: null } });
    } else if (run?.status === 'failed' || !run) {
      // Shown once on the page (its message), then let go on the next save.
    }
  }
  if (next.designAiId) {
    const run = await prisma.upworkMailAi.findUnique({ where: { id: next.designAiId } });
    if (run?.status === 'done' && run.result) {
      let designs: string[] = [];
      try {
        designs = (JSON.parse(run.result) as unknown[]).filter((v): v is string => typeof v === 'string').map((doc) => withoutFooter(cleanEmailHtml(doc)));
      } catch {
        designs = [];
      }
      next = await prisma.upworkMailDraft.update({ where: { id: next.id }, data: { designs: designs as Prisma.InputJsonArray, designAiId: null, by: 'free' } });
    }
  }
  return next;
}

export async function listDrafts(userId: string) {
  const rows = await prisma.upworkMailDraft.findMany({ where: { userId }, orderBy: { updatedAt: 'desc' }, take: 100 });
  return {
    drafts: rows.map((row) => ({
      id: row.id,
      subject: row.subject,
      to: recipientsOf(row.to).length,
      firstTo: recipientsOf(row.to)[0]?.email ?? null,
      status: row.status,
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

export async function getDraft(userId: string, id: string): Promise<DraftView> {
  return viewOf(await takeRuns(await ownDraft(userId, id)));
}

export interface DraftInput {
  to?: DraftRecipient[];
  purpose?: ComposePurpose;
  brief?: string;
  subject?: string;
  text?: string;
  html?: string | null;
  styleKey?: string | null;
  brand?: string | null;
  by?: 'romva' | 'free' | 'edit';
  design?: number;
  usePortfolio?: boolean;
}

function dataOf(input: DraftInput, row: DraftRow | null): Prisma.UpworkMailDraftUncheckedUpdateInput {
  const data: Prisma.UpworkMailDraftUncheckedUpdateInput = {};
  if (input.to) {
    const seen = new Set<string>();
    data.to = recipientsOf(input.to).filter((one) => !seen.has(one.email) && Boolean(seen.add(one.email))) as unknown as Prisma.InputJsonArray;
  }
  if (input.purpose) data.purpose = input.purpose;
  if (input.brief !== undefined) data.brief = input.brief.slice(0, 3000);
  if (input.subject !== undefined) data.subject = input.subject.slice(0, 300);
  if (input.text !== undefined) data.text = input.text.slice(0, 20_000);
  if (input.styleKey !== undefined) data.styleKey = input.styleKey;
  if (input.brand !== undefined) data.brand = input.brand;
  if (input.usePortfolio !== undefined) data.usePortfolio = input.usePortfolio;
  if (input.html !== undefined) {
    data.html = input.html ? withoutFooter(cleanEmailHtml(input.html)) : null;
    data.by = input.html ? 'edit' : 'romva';
  }
  if (input.by) data.by = input.by;
  // A design picked: it goes first (the one used).
  if (input.design !== undefined && row) {
    const designs = designsOf(row.designs);
    if (designs[input.design]) data.designs = [designs[input.design]!, ...designs.filter((_, i) => i !== input.design)] as Prisma.InputJsonArray;
  }
  return data;
}

export async function addDraft(userId: string, input: DraftInput & { jobUserId?: string | null }): Promise<DraftView> {
  const data = dataOf(input, null) as Prisma.UpworkMailDraftUncheckedCreateInput;
  const row = await prisma.upworkMailDraft.create({ data: { ...data, to: data.to ?? [], userId, jobUserId: input.jobUserId ?? null } });
  return viewOf(row);
}

export async function saveDraft(userId: string, id: string, input: DraftInput): Promise<DraftView> {
  const row = await ownDraft(userId, id);
  if (row.status === 'sending') throw new BadRequestError('This email is being sent: wait for it, or stop it.');
  const saved = await prisma.upworkMailDraft.update({ where: { id }, data: dataOf(input, row) });
  return viewOf(saved);
}

export async function removeDraft(userId: string, id: string) {
  await ownDraft(userId, id);
  await prisma.upworkMailDraft.delete({ where: { id } });
  return listDrafts(userId);
}

/** ✨ Write with AI (the words) or ✨ Make designs (free design from the words). */
export async function draftAi(userId: string, id: string, input: StepInput & { what: 'words' | 'design'; designs?: number | null }): Promise<DraftView> {
  const row = await ownDraft(userId, id);
  const { bidder, portfolio } = await senderOf(userId);
  const brand = await brandOf(userId, row.brand);
  const route = { site: input.site, via: input.via, keyId: input.keyId };
  if (input.what === 'words') {
    let job: { title: string; sent: string | null } | null = null;
    if (row.jobUserId) {
      const link = await prisma.upworkJobUser.findUnique({ where: { id: row.jobUserId }, select: { userId: true, job: { select: { title: true } } } });
      if (link?.userId === userId) job = { title: link.job.title, sent: null };
    }
    const question = composeQuestion({
      purpose: (row.purpose as ComposePurpose) ?? 'intro',
      brief: row.brief,
      names: recipientsOf(row.to).map((one) => one.name ?? '').filter(Boolean),
      bidder: bidder?.name ?? null,
      portfolio: row.usePortfolio ? portfolio : [],
      website: brand.website,
      bookingUrl: brand.bookingUrl,
      job,
    });
    const run = await startMailAi(userId, 'compose', question, route);
    return viewOf(await prisma.upworkMailDraft.update({ where: { id }, data: { wordsAiId: run.id } }));
  }
  if (!row.text.trim() || !row.subject.trim()) throw new BadRequestError('Write the email first: the design is made around its words.');
  const prompt = await htmlPromptOf(userId, 'website');
  if (prompt.source === 'missing') throw new HtmlPromptMissingError('website');
  const { cards } = await workCards(userId, { refs: [], portfolio, choice: { refs: false, portfolio: row.usePortfolio } });
  const question = freeQuestion(
    prompt.text,
    {
      subject: row.subject,
      letter: row.text,
      bidder: bidder?.name ?? null,
      bidderCountry: bidder?.country ?? null,
      client: null,
      clientLocation: null,
      brand: lookOf(brand),
      cards,
    },
    Math.max(1, Math.min(3, input.designs ?? 1)),
  );
  const run = await startMailAi(userId, 'design', question, route);
  return viewOf(await prisma.upworkMailDraft.update({ where: { id }, data: { designAiId: run.id } }));
}

/** Follow up on a job's sent email: a draft to the same people, "Re: <subject>", with that job. */
export async function followUp(actor: UpworkActor, jobUserId: string): Promise<DraftView> {
  const link = await findOwned(actor, jobUserId);
  if (link.userId !== actor.id) throw new BadRequestError('Only your own job can be followed up.');
  const last = await prisma.upworkMailSent.findFirst({ where: { jobUserId: link.id }, orderBy: { sentAt: 'desc' } });
  if (!last) throw new BadRequestError('No email was sent for this job yet.');
  const found = jobRecipients(link.job);
  const to = last.toAddress
    .split(/[,;]\s*/)
    .map((email) => email.trim().toLowerCase())
    .filter(isEmail)
    .map((email) => ({ email, name: found.list.find((one) => one.email === email)?.name ?? null }));
  const subject = /^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`;
  return addDraft(actor.id, { to, purpose: 'followup', subject, brief: `Follow up on my proposal for "${link.job.title}".`, jobUserId: link.id, styleKey: 'us-cold' });
}

// ------------------------------------------------------------------ sending

const PAUSE_MIN_MS = 60_000;
const PAUSE_MAX_MS = 90_000;

/**
 * Send: one email per person, queued with the mailbox's gap between them (PLAN.md §7; no gap: a 60–90 s pause); the
 * first when the mailbox's gap has passed (at once when it has). `test`: only the first
 * person's email, to the mailbox's own address, subject "[Test] …".
 */
export async function sendDraft(userId: string, id: string, input: { mailboxId: string; test?: boolean }): Promise<DraftView> {
  let row = await takeRuns(await ownDraft(userId, id));
  const box = await ownMailbox(userId, input.mailboxId);
  if (box.kind === 'browser') throw new BadRequestError('Compose sends from an app-password, Google or Outlook mailbox (not through betaU). Pick another mailbox.');
  const to = recipientsOf(row.to);
  if (input.test) {
    const mail = await render(row, to[0] ?? null, box.address);
    if (!mail) throw new BadRequestError('Write the email first.');
    await sendFrom(userId, box.id, { fromName: null, to: box.address, subject: `[Test] ${mail.subject}`, html: mail.html, text: mail.text, unsubscribe: true });
    return viewOf(row);
  }
  const view = await viewOf(row);
  const blocking = view.problems.filter((problem) => !problem.includes('No more emails'));
  if (blocking.length) throw new BadRequestError(blocking[0]!);
  if (row.status === 'sending') throw new BadRequestError('This email is being sent already.');
  const already = new Set((await prisma.upworkMailQueue.findMany({ where: { draftId: row.id, status: 'sent' }, select: { toEmail: true } })).map((q) => q.toEmail));
  const banned = await bannedAmong(userId, to.map((one) => one.email));
  const never = [...banned.stopped, ...banned.bounced];
  const people = to.filter((one) => !never.includes(one.email) && !already.has(one.email));
  if (!people.length) throw new BadRequestError('Nobody left to send to.');
  const mails: Array<{ person: DraftRecipient; mail: { subject: string; html: string; text: string } }> = [];
  for (const person of people) {
    const mail = await render(row, person, box.address);
    if (!mail) throw new BadRequestError('Write the email first.');
    mails.push({ person, mail });
  }
  await prisma.upworkMailQueue.deleteMany({ where: { draftId: row.id, status: { not: 'sent' } } });
  let at = (await nextSlot(box)).getTime();
  const rows: Prisma.UpworkMailQueueCreateManyInput[] = [];
  for (const { person, mail } of mails) {
    rows.push({ userId, draftId: row.id, mailboxId: box.id, toEmail: person.email, toName: person.name, subject: mail.subject, html: mail.html, text: mail.text, sendAfter: new Date(at) });
    at += gapMs(box) || PAUSE_MIN_MS + Math.floor(Math.random() * (PAUSE_MAX_MS - PAUSE_MIN_MS));
  }
  await prisma.upworkMailQueue.createMany({ data: rows });
  row = await prisma.upworkMailDraft.update({ where: { id: row.id }, data: { status: 'sending' } });
  void sendDue();
  return viewOf(row);
}

/** Stop: the emails not sent yet are dropped; the draft can be sent again (to those left). */
export async function stopDraft(userId: string, id: string): Promise<DraftView> {
  const row = await ownDraft(userId, id);
  await prisma.upworkMailQueue.deleteMany({ where: { draftId: row.id, status: 'waiting' } });
  return viewOf(await prisma.upworkMailDraft.update({ where: { id }, data: { status: 'draft' } }));
}

/** The reader's country: the job's client (a follow-up of a job), else a Person card with that email. */
async function readerCountry(userId: string, email: string, jobUserId: string | null): Promise<string | null> {
  if (jobUserId) {
    const link = await prisma.upworkJobUser.findUnique({ where: { id: jobUserId }, select: { job: { select: { clientCountry: true } } } });
    if (link?.job.clientCountry) return link.job.clientCountry;
  }
  const cards = await prisma.upworkPersonCard.findMany({ where: { userId, country: { not: null } }, select: { country: true, contact: true }, take: 2000 });
  const want = email.toLowerCase();
  return cards.find((card) => JSON.stringify(card.contact ?? '').toLowerCase().includes(`"${want}"`))?.country ?? null;
}

let sending = false;

/**
 * Sends the queued emails whose time has come: Compose's, and a job's proposal or follow-up waiting for its
 * mailbox's gap (PLAN.md §7). Each mailbox keeps its gap, its daily limit and its warm-up.
 */
export async function sendDue(now = new Date()): Promise<number> {
  if (sending) return 0;
  sending = true;
  let sent = 0;
  try {
    const due = await prisma.upworkMailQueue.findMany({ where: { status: 'waiting', sendAfter: { lte: now } }, orderBy: { sendAfter: 'asc' }, take: 10 });
    for (const item of due) {
      const settings = await mailSettings(item.userId);
      const box = await prisma.upworkMailbox.findUnique({ where: { id: item.mailboxId }, select: { warmupFrom: true, sendGapMinutes: true, sendGapRandom: true } });
      if (!box) {
        await prisma.upworkMailQueue.update({ where: { id: item.id }, data: { status: 'failed', message: 'Its mailbox was removed from My profile → Mail.' } });
        continue;
      }
      const draft = item.draftId ? await prisma.upworkMailDraft.findUnique({ where: { id: item.draftId }, select: { jobUserId: true, purpose: true } }) : null;
      // This one, or (Compose) this one and the draft's later ones.
      const andLater = (from: Date) => (item.draftId ? { draftId: item.draftId, status: 'waiting', sendAfter: { gte: from } } : { id: item.id });
      // Working hours (PLAN.md §6, Compose only): 8–17, Monday to Friday, in the reader's country (not known: any time).
      if (item.draftId && settings.workHours) {
        const at = nextWorkTime(now, zoneOf(await readerCountry(item.userId, item.toEmail, draft?.jobUserId ?? null)));
        if (at.getTime() > now.getTime()) {
          // This one and the draft's later ones move together, so their pauses stay.
          const shift = at.getTime() - item.sendAfter.getTime();
          const later = await prisma.upworkMailQueue.findMany({ where: andLater(item.sendAfter), select: { id: true, sendAfter: true } });
          for (const one of later) {
            await prisma.upworkMailQueue.update({
              where: { id: one.id },
              data: { sendAfter: new Date(one.sendAfter.getTime() + shift), ...(one.id === item.id ? { message: `Waits for the reader's working hours: ${at.toISOString().slice(0, 16).replace('T', ' ')} UTC.` } : {}) },
            });
          }
          continue;
        }
      }
      // The daily limit, or the warm-up's (PLAN.md §6) while the mailbox warms up.
      const warm = warmupOf(box.warmupFrom, settings.dailyLimit, now);
      const limit = warm?.limit ?? settings.dailyLimit;
      const today = await sentLastDay(item.mailboxId, now);
      if (today.length >= limit) {
        // Over the limit: waits until the oldest of the last 24 hours is a day old.
        const later = new Date(today[0]!.getTime() + 86_400_000 + 60_000);
        const why = warm && !warm.done ? `Warm-up day ${warm.day} (${limit} a day)` : `Daily limit (${limit})`;
        const where = item.draftId ? { draftId: item.draftId, status: 'waiting', sendAfter: { lt: later } } : { id: item.id };
        await prisma.upworkMailQueue.updateMany({ where, data: { sendAfter: later, message: `${why} reached: waits until ${later.toISOString().slice(11, 16)} UTC.` } });
        continue;
      }
      const went = await inMailboxTurn(item.mailboxId, async () => {
        // The gap (PLAN.md §7): another email of this mailbox went too short a time ago (Apply sent at once).
        const last = await lastSentAt(item.mailboxId);
        const floor = gapFloorMs(box);
        if (last && floor && now.getTime() - last.getTime() < floor) {
          await prisma.upworkMailQueue.updateMany({ where: { id: item.id, status: 'waiting' }, data: { sendAfter: new Date(last.getTime() + gapMs(box)) } });
          return false;
        }
        const { count } = await prisma.upworkMailQueue.updateMany({ where: { id: item.id, status: 'waiting' }, data: { status: 'sending' } });
        if (!count) return false;
        try {
          if (item.draftId) await sendCompose(item, draft);
          else await sendJobMail(item);
          return true;
        } catch (error) {
          const reason = (error instanceof Error ? error.message : 'Not sent.').slice(0, 300);
          await prisma.upworkMailQueue.update({ where: { id: item.id }, data: { status: 'failed', message: reason } });
          if (item.jobUserId && !item.draftId) await noteQueueFailed(item, reason);
          return false;
        }
      });
      if (went) sent += 1;
      // Sent, failed or moved: the Jobs list's "Queued · 2:35 PM" is read again.
      if (item.jobUserId) publish([{ kind: 'updated', id: item.jobUserId, userId: item.userId }]);
      if (item.draftId) {
        const left = await prisma.upworkMailQueue.count({ where: { draftId: item.draftId, status: { in: ['waiting', 'sending'] } } });
        if (!left) await prisma.upworkMailDraft.updateMany({ where: { id: item.draftId, status: 'sending' }, data: { status: 'sent' } });
      }
    }
  } catch (error) {
    logger.warn({ err: error }, 'Mail queue: queued emails were not sent');
  } finally {
    sending = false;
  }
  return sent;
}

type QueueRow = Awaited<ReturnType<typeof prisma.upworkMailQueue.findMany>>[number];

/** A Compose email: sent, kept in the sent list, its queue row marked sent. */
async function sendCompose(item: QueueRow, draft: { jobUserId: string | null; purpose: string } | null): Promise<void> {
  // A follow-up of a job answers the emails sent to this person (PLAN.md §6).
  const reply = draft?.jobUserId && draft.purpose === 'followup' ? await threadOf(draft.jobUserId, [item.toEmail]) : null;
  const result = await sendFrom(item.userId, item.mailboxId, { fromName: null, to: item.toEmail, subject: item.subject, html: item.html, text: item.text, unsubscribe: true, reply });
  await prisma.upworkMailSent.create({
    data: {
      jobUserId: draft?.jobUserId ?? null,
      draftId: item.draftId,
      mailboxId: item.mailboxId,
      fromAddress: result.from,
      toAddress: item.toEmail,
      subject: item.subject,
      messageId: result.messageId,
      threadId: result.threadId,
      ...(draft?.purpose === 'followup' && draft.jobUserId ? { kind: 'followup' } : {}),
    },
  });
  await prisma.upworkMailQueue.update({ where: { id: item.id }, data: { status: 'sent', sentAt: new Date(), message: null } });
}

/** A job's proposal or follow-up that waited for the gap (PLAN.md §7): sent, the job marked Applied, the row gone. */
async function sendJobMail(item: QueueRow): Promise<void> {
  const kind = item.kind === 'followup' ? 'followup' : 'proposal';
  const to = item.toEmail;
  // A mailbox signed in in the browser (PLAN.md §8): the email becomes due for betaM, which takes it at its next ask.
  const box = await prisma.upworkMailbox.findUnique({ where: { id: item.mailboxId }, select: { id: true, kind: true, provider: true, address: true } });
  if (box?.kind === 'browser') {
    await startMailTask({ userId: item.userId, jobUserId: item.jobUserId, mailbox: box, to, subject: item.subject, html: item.html, text: item.text, kind, heldDesign: item.heldDesign });
    await prisma.upworkMailQueue.delete({ where: { id: item.id } });
    return;
  }
  const reply = kind === 'followup' ? await threadOf(item.jobUserId!, to.split(/[,;]\s*/)) : null;
  // The CV ticked when it was queued (2026-12-23).
  const cv = cvBuildOf(item.cv);
  const attachments = cv ? [await cvFile(cv, 'pdf')] : undefined;
  const result = await sendFrom(item.userId, item.mailboxId, { attachments, fromName: item.fromName, to, subject: item.subject, html: item.html, text: item.text, unsubscribe: true, reply });
  await recordSent(item.jobUserId!, { mailboxId: result.mailboxId, from: result.from, to, subject: item.subject, messageId: result.messageId, threadId: result.threadId, heldDesign: item.heldDesign, kind });
  await prisma.upworkMailQueue.delete({ where: { id: item.id } });
}

/** The page may be closed when a queued job email fails: a bell notification says so. */
async function noteQueueFailed(item: QueueRow, reason: string): Promise<void> {
  const link = await prisma.upworkJobUser.findUnique({ where: { id: item.jobUserId! }, select: { id: true, job: { select: { title: true } } } });
  if (!link) return;
  await prisma.notification
    .create({
      data: {
        recipientId: item.userId,
        title: `Not sent: ${item.kind === 'followup' ? 'follow-up' : 'proposal'} for “${link.job.title}”`.slice(0, 200),
        message: reason.slice(0, 1000),
        link: `/upwork/jobs/${link.id}/proposal`,
      },
    })
    .catch(() => undefined);
}

/** In the background from the server's start: queued emails (Compose's, and jobs' waiting for the gap) every 15 seconds. */
export function startMailQueue(): void {
  // One being sent when the server stopped: not known whether it went, so it is not sent twice.
  void prisma.upworkMailQueue
    .updateMany({ where: { status: 'sending' }, data: { status: 'failed', message: 'The server restarted while sending: look in your Sent folder before sending again.' } })
    .catch(() => undefined);
  const timer = setInterval(() => void sendDue(), 15_000);
  timer.unref();
}
