/**
 * A proposal by email (PLAN.md §1 phase 2, 2026-12-17).
 *
 * Apply sends the final letter (as Copy final, without the screening answers) in the job's HTML style, with the
 * last card's title as the subject, from one of the user's mailboxes to an email found for the job; the job is
 * then marked Applied. No pop-up: the page's ▾ picks the mailbox and the email.
 *
 * Every email is in the US cold-email style (the user's wish): romva's footer with the sender, their postal
 * address and the "no more emails" line, a List-Unsubscribe header (SMTP), the proposal's own title as the
 * subject, and never an address the user marked "No more emails".
 *
 * The HTML is romva's (the style's places filled, free; the default) or the AI's (step 5, made on the HTML
 * Style tab with the "Proposal · HTML email" method), used only while it is up to date.
 *
 * Phase 3 (2026-12-18): a mailbox signed in in the browser sends through betaU (`upwork-mail-tasks.ts`).
 */
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { BadRequestError } from '../http/errors.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { savedContact } from './contact.service.js';
import { peopleOf, samePerson } from './people.js';
import { htmlQuestion } from './proposal-text.js';
import {
  clientOf,
  htmlPromptOf,
  htmlRowOf,
  ownLink,
  proposalView,
  startHtmlRun,
  type ProposalLink,
  type ProposalStarted,
  type ProposalView,
  type StepInput,
} from './proposal.service.js';
import { DEFAULT_OPT_OUT, DEFAULT_STYLE, emailText, fillStyle, letterFor, styleOf, withFooter, type EmailParts } from './mail-styles.js';
import { browserName, isEmail, listMailboxes, ownMailbox, sendFrom, type MailboxView } from './upwork-mailboxes.js';
import { expireMailTasks, latestMailTask, recordSent, startMailTask, type MailTaskView } from './upwork-mail-tasks.js';
import { findOwned, type UpworkActor } from './upwork.service.js';

// ------------------------------------------------------------------ the user's mail settings (My profile → Mail)

export interface MailSettings {
  /** The "no more emails" line. */
  optOut: string;
  /** The "click here" unsubscribe link at the end, a mailto to the sending mailbox (on: instead of the line above). */
  unsubscribeLink: boolean;
  /** Addresses never to email again. */
  noMoreEmails: string[];
  /** The ★ HTML style for new jobs. */
  defaultStyle: string;
  /** The profile's last mailbox (a browser with none of its own uses it). */
  lastMailboxId: string | null;
}

const listOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && isEmail(v)).map((v) => v.trim().toLowerCase()) : [];

export async function mailSettings(userId: string): Promise<MailSettings> {
  const row = await prisma.upworkUserSettings.findUnique({
    where: { userId },
    select: { mailOptOut: true, mailUnsubscribeLink: true, noMoreEmails: true, mailStyleDefault: true, lastMailboxId: true },
  });
  return {
    optOut: row?.mailOptOut?.trim() || DEFAULT_OPT_OUT,
    unsubscribeLink: row?.mailUnsubscribeLink ?? true,
    noMoreEmails: listOf(row?.noMoreEmails),
    defaultStyle: row?.mailStyleDefault || DEFAULT_STYLE,
    lastMailboxId: row?.lastMailboxId ?? null,
  };
}

export async function saveMailSettings(
  userId: string,
  input: { optOut?: string | null; unsubscribeLink?: boolean | null; defaultStyle?: string | null },
): Promise<MailSettings> {
  const data: { mailOptOut?: string | null; mailUnsubscribeLink?: boolean; mailStyleDefault?: string | null } = {};
  if (input.optOut !== undefined) data.mailOptOut = input.optOut?.trim().slice(0, 200) || null;
  if (typeof input.unsubscribeLink === 'boolean') data.mailUnsubscribeLink = input.unsubscribeLink;
  if (input.defaultStyle !== undefined) data.mailStyleDefault = input.defaultStyle ? (await styleOf(userId, input.defaultStyle)).key : null;
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return mailSettings(userId);
}

/** "No more emails" on an address (from Apply ▾), or off again (My profile → Mail). */
export async function markNoMoreEmails(userId: string, email: string, on: boolean): Promise<MailSettings> {
  const value = email.trim().toLowerCase();
  if (!isEmail(value)) throw new BadRequestError('That is not an email address.');
  const now = (await mailSettings(userId)).noMoreEmails;
  const next = on ? [value, ...now.filter((one) => one !== value)].slice(0, 5000) : now.filter((one) => one !== value);
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, noMoreEmails: next }, update: { noMoreEmails: next } });
  return mailSettings(userId);
}

// ------------------------------------------------------------------ the email of one job

/** An email found for the job, and whose it is (null name: the company's). */
export interface Recipient {
  email: string;
  name: string | null;
  company: boolean;
}

/**
 * The emails found for a job, by whose they are: the person chosen on the Job tab (Right person) first, then the
 * other people, then the company's. `pick`: who Apply sends to unless the user picks others on its ▾ (2026-12-19):
 * every email of the chosen person; none chosen: of the first person with an email; no person: the company's;
 * none at all: nobody (the proposal and its email are still made).
 */
export function jobRecipients(job: ProposalLink['job'], blocked: string[] = []): { list: Recipient[]; pick: string[] } {
  const people = peopleOf(job.people);
  const contact = savedContact(job.contact);
  const company = new Set(
    [contact?.companyEmail, ...people.map((person) => person.contact.info?.companyEmail)].map((value) => value?.trim().toLowerCase()).filter(Boolean),
  );
  const seen = new Set<string>();
  const clean = (values: Array<string | null | undefined>, isCompany: boolean) =>
    values
      .map((value) => value?.trim().toLowerCase() ?? '')
      .filter((email) => isEmail(email) && company.has(email) === isCompany && !seen.has(email) && Boolean(seen.add(email)));
  const groups: Array<{ name: string | null; emails: string[]; right: boolean }> = [];
  // The right person first; the job's own contact counts for the person it names.
  const ordered = [...people.filter((p) => p.right), ...people.filter((p) => !p.right)];
  let ownUsed = false;
  for (const person of ordered) {
    const own = contact?.name && samePerson(contact.name, person.name) ? contact : null;
    if (own) ownUsed = true;
    const info = person.contact.info;
    groups.push({ name: person.name, right: person.right, emails: clean([info?.email, ...(info?.emails ?? []), own?.email, ...(own?.emails ?? [])], false) });
  }
  if (contact && !ownUsed) groups.push({ name: contact.name?.trim() || null, right: false, emails: clean([contact.email, ...(contact.emails ?? [])], false) });
  const companyEmails = clean([contact?.companyEmail, ...people.map((person) => person.contact.info?.companyEmail)], true);

  const list: Recipient[] = [
    ...groups.flatMap((group) => group.emails.map((email) => ({ email, name: group.name, company: false }))),
    ...companyEmails.map((email) => ({ email, name: null, company: true })),
  ];
  const open = (emails: string[]) => emails.filter((email) => !blocked.includes(email));
  const named = groups.filter((group) => open(group.emails).length);
  const chosen = named.find((group) => group.right) ?? named[0];
  return { list, pick: chosen ? open(chosen.emails) : open(companyEmails) };
}

/** "Danny", "Danny and Sophia", "Danny, Sophia and Ali": the first names of the people an email goes to. */
export function namesLine(names: string[]): string {
  const first = [...new Set(names.map((name) => name.trim().split(/\s+/)[0] ?? '').filter(Boolean))].map(
    (word) => (word === word.toLowerCase() ? word.charAt(0).toUpperCase() + word.slice(1) : word),
  );
  if (first.length <= 1) return first[0] ?? '';
  return `${first.slice(0, -1).join(', ')} and ${first[first.length - 1]}`;
}

const GREETING = /^(\s*)(hi|hello|hey|dear|greetings|good (?:morning|afternoon|evening))\b([ \t]+[^,!:\n]*)?([,!:]?)/i;

/**
 * The letter's greeting for the people it goes to (2026-12-19): "Hi Justin," → "Hi Danny and Sophia,". The
 * greeting word stays the letter's own. No names (the company's email): the letter as written. `from`/`to`: the
 * greeting before and after (null: unchanged), so the AI's HTML can be changed the same way.
 */
export function greetFor(letter: string, names: string): { letter: string; from: string | null; to: string | null } {
  const match = names ? GREETING.exec(letter) : null;
  if (!match || match[0].length > 80) return { letter, from: null, to: null };
  const [whole, space = '', word = ''] = match;
  const after = match[4] || ',';
  const to = `${word} ${names}${after}`;
  return { letter: `${space}${to}${letter.slice(whole.length)}`, from: whole.trim(), to };
}

/**
 * What the email is made of; null: no letter yet (step 2 or later has no text). `from`: the mailbox it goes out
 * from, the unsubscribe link's address (when that link is on).
 */
function partsOf(link: ProposalLink, proposal: ProposalView, settings: MailSettings, from: string | null = null): EmailParts | null {
  if (!proposal.final || (proposal.finalStep ?? 0) < 2) return null;
  const client = clientOf(link.job);
  return {
    subject: proposal.finalSubject?.trim() || '',
    letter: proposal.final,
    bidder: link.proposalBidderName,
    bidderCountry: link.proposalBidderCountry,
    client: client.name,
    clientLocation: client.location,
    // The bidder's postal address, typed beside their name and country on the Proposal tab (2026-12-19).
    address: link.proposalBidderAddress?.trim() || '',
    optOut: settings.optOut,
    unsubscribeTo: settings.unsubscribeLink ? from : null,
  };
}

const hash = (value: unknown) => createHash('sha1').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 12);

/** What the AI's HTML is made from: another value later means "Out of date". */
const htmlInputs = (prompt: string, styleHtml: string, parts: EmailParts) => ({
  html: hash([prompt, styleHtml, parts.subject, parts.letter, parts.bidder, parts.bidderCountry, parts.client, parts.clientLocation]),
});

export interface EmailView {
  /** The user's own proposal (false: an Upwork Admin reading another user's). */
  mine: boolean;
  /** The job's HTML style, and who makes the HTML: romva (free) or the AI. */
  style: { key: string; name: string; builtin: boolean };
  by: 'romva' | 'ai';
  subject: string | null;
  /** The email as it would go out now (null: no letter yet, or the AI's HTML not made). */
  html: string | null;
  text: string | null;
  /** The AI option's HTML (step 5). */
  ai: {
    made: boolean;
    status: string;
    message: string | null;
    site: string | null;
    via: string | null;
    model: string | null;
    madeAt: string | null;
    outOfDate: boolean;
    /** betaU's task while it waits or runs in a window (the page hands it to betaU). */
    task: { id: string; site: string; auto: boolean } | null;
  };
  /** Why Apply cannot send now (none: it can). */
  problems: string[];
  /** The emails found for the job (the chosen person's first), and those marked "No more emails". */
  emails: string[];
  /** The same emails with whose they are (null name: the company's). */
  recipients: Recipient[];
  /** Who the email goes to now: the emails picked on Apply's ▾, else romva's pick (2026-12-19). */
  to: string[];
  noMoreEmails: string[];
  mailboxes: MailboxView[];
  /** The profile's last mailbox. */
  lastMailboxId: string | null;
  hasAddress: boolean;
  /** The emails Apply sent for this job, newest first. */
  sent: Array<{ to: string; from: string; subject: string; sentAt: string }>;
  /**
   * The newest email betaU sends (or sent) from the mail signed in in the browser (phase 3, in the last day): the
   * page hands a `waiting` one to betaU, and watches it until it is sent or failed.
   */
  mailTask: MailTaskView | null;
}

const RUNNING = ['waiting', 'working'];

/**
 * `from`: the mailbox Apply sends from (its address goes in the unsubscribe link); none given: the profile's last
 * mailbox, else the ★ one (the preview).
 */
async function emailView(link: ProposalLink, actorId: string, from: string | null = null, toGiven: string[] | null = null): Promise<EmailView> {
  const mine = link.userId === actorId;
  await expireMailTasks(link.userId);
  const [proposal, settings, row, prompt, sentRows, mailTask] = await Promise.all([
    proposalView(link, actorId),
    mailSettings(link.userId),
    htmlRowOf(link),
    htmlPromptOf(link.userId),
    prisma.upworkMailSent.findMany({ where: { jobUserId: link.id }, orderBy: { sentAt: 'desc' }, take: 10 }),
    latestMailTask(link.id),
  ]);
  const style = await styleOf(link.userId, link.proposalStyle ?? settings.defaultStyle);
  const by: EmailView['by'] = link.proposalHtmlBy === 'ai' ? 'ai' : 'romva';
  const mailboxes = mine ? await listMailboxes(link.userId) : [];
  const sender = from ?? (mailboxes.find((box) => box.id === settings.lastMailboxId) ?? mailboxes[0])?.address ?? null;
  const parts = partsOf(link, proposal, settings, sender);
  const savedHash = row?.inputs && typeof row.inputs === 'object' && !Array.isArray(row.inputs) ? (row.inputs as Record<string, unknown>)['html'] : null;
  const outOfDate = Boolean(row?.text && parts && savedHash !== htmlInputs(prompt.text, style.html, parts).html);
  const running = Boolean(row && RUNNING.includes(row.status));
  const task = running && row?.taskId ? await prisma.upworkAiTask.findUnique({ where: { id: row.taskId }, select: { id: true, site: true, auto: true } }) : null;

  // Who it goes to: the emails picked on Apply's ▾ (still found, not "No more emails"), else romva's pick.
  const found = jobRecipients(link.job, settings.noMoreEmails);
  const emails = found.list.map((one) => one.email);
  const usable = (list: string[]) => list.map((one) => one.trim().toLowerCase()).filter((one) => emails.includes(one) && !settings.noMoreEmails.includes(one));
  const picked = usable(toGiven ?? (Array.isArray(link.proposalMailTo) ? (link.proposalMailTo as unknown[]).filter((v): v is string => typeof v === 'string') : []));
  const to = picked.length ? [...new Set(picked)] : found.pick;
  // "Hi Justin," → "Hi Danny and Sophia,": the names of the people it goes to (the company's email: as written).
  const names = namesLine(to.map((email) => found.list.find((one) => one.email === email)?.name ?? '').filter(Boolean));
  const greeted = parts ? greetFor(parts.letter, names) : null;
  const shown = parts && greeted ? { ...parts, letter: greeted.letter } : parts;
  const esc = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const aiHtml = (text: string) =>
    greeted?.from && greeted.to ? text.replace(esc(greeted.from.replace(/[,!:]$/, '')), esc(greeted.to.replace(/[,!:]$/, ''))) : text;
  const html = shown ? (by === 'ai' ? (row?.text ? withFooter(aiHtml(row.text), shown) : null) : fillStyle(style.html, shown)) : null;

  const problems: string[] = [];
  if (!parts) problems.push('Write the proposal first (step 2 or later).');
  else if (!parts.subject) problems.push('No title yet: generate the proposal, or type a title on its card (✎).');
  if (proposal.steps.some((step) => RUNNING.includes(step.status))) problems.push('A step is running: the text may still change.');
  if (by === 'ai') {
    if (running) problems.push('The AI is making the HTML.');
    else if (!row?.text) problems.push('Make the HTML first (HTML Style → Generate HTML), or let romva make it.');
    else if (outOfDate) problems.push('The AI’s HTML is out of date: generate it again, or let romva make it.');
  }
  // Name, country and address may be empty (user, 2026-12-19): the footer just leaves those lines out.
  if (mine && !mailboxes.length) problems.push('Add a mailbox to send from.');
  if (!to.length) problems.push(emails.length ? 'Every email of this job is marked “No more emails”.' : 'No email found for this job: Find contact info first.');
  // Phase 3: one email at a time from the browser (a second click would send it twice).
  if (mailTask && (mailTask.status === 'waiting' || mailTask.status === 'sending')) {
    problems.push(`betaU is sending this email from ${browserName(mailTask.provider)} in your browser.`);
  }

  return {
    mine,
    style: { key: style.key, name: style.name, builtin: style.builtin },
    by,
    subject: parts?.subject || null,
    html,
    text: shown ? emailText(shown) : null,
    ai: {
      made: Boolean(row?.text),
      status: row?.status ?? 'idle',
      message: row?.message ?? null,
      site: row?.site ?? null,
      via: row?.via ?? null,
      model: row?.model ?? null,
      madeAt: row?.madeAt?.toISOString() ?? null,
      outOfDate,
      task: task ? { id: task.id, site: task.site, auto: task.auto } : null,
    },
    problems,
    emails,
    recipients: found.list,
    to,
    noMoreEmails: emails.filter((email) => settings.noMoreEmails.includes(email)),
    mailboxes,
    lastMailboxId: settings.lastMailboxId,
    hasAddress: Boolean(link.proposalBidderAddress?.trim()),
    sent: sentRows.map((sent) => ({ to: sent.toAddress, from: sent.fromAddress, subject: sent.subject, sentAt: sent.sentAt.toISOString() })),
    mailTask,
  };
}

/** The HTML Style tab's preview and the Apply button's state (an Upwork Admin may read another user's). */
export async function getEmail(actor: UpworkActor, id: string): Promise<EmailView> {
  return emailView(await findOwned(actor, id), actor.id);
}

/** The job's HTML style and who makes its HTML (romva, free; or the AI). */
export async function saveStyleChoice(actor: UpworkActor, id: string, input: { style?: string | null; by?: 'romva' | 'ai' | null }): Promise<EmailView> {
  const link = await ownLink(actor, id);
  const data: { proposalStyle?: string | null; proposalHtmlBy?: string | null } = {};
  if (input.style !== undefined) data.proposalStyle = input.style ? (await styleOf(link.userId, input.style)).key : null;
  if (input.by !== undefined) data.proposalHtmlBy = input.by === 'ai' ? 'ai' : null;
  await prisma.upworkJobUser.update({ where: { id: link.id }, data });
  return emailView(await ownLink(actor, id), actor.id);
}

/**
 * The AI option: the HTML email made by the "Proposal · HTML email" method's AI (or another one, the window or a
 * key for this once) from the final letter in the job's style. Choosing to make it chooses the AI's HTML.
 */
export async function generateHtml(actor: UpworkActor, id: string, given: StepInput): Promise<EmailView & Pick<ProposalStarted, 'task' | 'done'>> {
  const link = await ownLink(actor, id);
  const [proposal, settings, prompt] = await Promise.all([proposalView(link, actor.id), mailSettings(link.userId), htmlPromptOf(link.userId)]);
  const parts = partsOf(link, proposal, settings);
  if (!parts) throw new BadRequestError('Write the proposal first (step 2 or later).');
  if (!parts.subject) throw new BadRequestError('No title yet: generate the proposal, or type a title on its card (✎).');
  const style = await styleOf(link.userId, link.proposalStyle ?? settings.defaultStyle);
  const question = htmlQuestion(prompt.text, {
    styleHtml: style.html,
    subject: parts.subject,
    // A style that shows {{bidder}} under the letter gets the letter without the name it is signed with (2026-12-18).
    letter: letterFor(style.html, parts).letter,
    bidder: parts.bidder,
    bidderCountry: parts.bidderCountry,
    client: parts.client,
    clientLocation: parts.clientLocation,
  });
  const started = await startHtmlRun(link, question, htmlInputs(prompt.text, style.html, parts), given);
  if (link.proposalHtmlBy !== 'ai') await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalHtmlBy: 'ai' } });
  return { ...(await emailView(await ownLink(actor, id), actor.id)), task: started.task, done: started.done };
}

/**
 * Apply: the email goes out from `mailboxId` to `to` (an email found for the job, not marked "No more emails"),
 * is kept in the job's sent list, and the job is marked Applied (a Reply stays Reply).
 *
 * A mailbox signed in in the browser (phase 3): the email becomes a task for betaU, and the view's `mailTask` is
 * it, `waiting` (the page hands it to betaU). The job is marked Applied only when betaU says it was sent.
 */
export async function applyByEmail(actor: UpworkActor, id: string, input: { mailboxId: string; to?: string | string[] | null }): Promise<EmailView> {
  const link = await ownLink(actor, id);
  await sendNow(link, input.mailboxId, input.to == null ? null : [input.to].flat());
  return emailView(await ownLink(actor, id), actor.id);
}

/** Sends the job's email from `mailboxId` to `toGiven` (null: who the page shows), in one email to them all. */
async function sendNow(link: ProposalLink, mailboxId: string, toGiven: string[] | null): Promise<void> {
  const box = await ownMailbox(link.userId, mailboxId);
  const blocked = (await mailSettings(link.userId)).noMoreEmails;
  const asked = toGiven?.map((one) => one.trim().toLowerCase()).filter(Boolean) ?? null;
  for (const one of asked ?? []) if (blocked.includes(one)) throw new BadRequestError(`${one} is marked “No more emails”: romva does not send to it.`);
  // The email as it goes out from this mailbox (the unsubscribe link carries its address) to these people.
  const now = await emailView(link, link.userId, box.address, asked);
  if (asked?.some((one) => !now.emails.includes(one))) throw new BadRequestError('Send only to an email found for this job.');
  const blocking = now.problems.filter((problem) => !problem.startsWith('Add a mailbox'));
  if (blocking.length) throw new BadRequestError(blocking[0]!);
  if (!now.subject || !now.html || !now.text || !now.to.length) throw new BadRequestError('The email is not ready yet.');
  const to = now.to.join(', ');
  if (box.kind === 'browser') {
    await startMailTask({ userId: link.userId, jobUserId: link.id, mailbox: box, to: now.to.join(','), subject: now.subject, html: now.html, text: now.text });
    return;
  }
  const sent = await sendFrom(link.userId, mailboxId, { fromName: link.proposalBidderName, to, subject: now.subject, html: now.html, text: now.text, unsubscribe: true });
  await recordSent(link.id, { mailboxId: sent.mailboxId, from: sent.from, to, subject: now.subject, messageId: sent.messageId });
}

/** The emails picked on Apply's ▾ (several: one email to them all, "Hi Danny and Sophia,"); [] = romva's pick again. */
export async function saveMailTo(actor: UpworkActor, id: string, to: string[]): Promise<EmailView> {
  const link = await ownLink(actor, id);
  const list = [...new Set(to.map((one) => one.trim().toLowerCase()).filter(isEmail))].slice(0, 20);
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalMailTo: list.length ? list : Prisma.DbNull } });
  return emailView(await ownLink(actor, id), actor.id);
}

/**
 * "Run all + Apply by email" (2026-12-19): Run all ended, so the email goes out from the mailbox it was started
 * with, to who the page shows. No email for the job: nothing is sent, the proposal and its email are ready.
 * Never throws (Run all's chain calls it); why it did not send is kept on the job's mailbox ▾ (the mailbox's error).
 */
export async function applyAfterRunAll(jobUserId: string, mailboxId: string): Promise<void> {
  const owner = await prisma.upworkJobUser.findUnique({ where: { id: jobUserId }, select: { userId: true } });
  if (!owner) return;
  const link = await findOwned({ id: owner.userId, upwork: 'user' }, jobUserId).catch(() => null);
  if (!link) return;
  const view = await emailView(link, link.userId, null).catch(() => null);
  if (!view?.to.length) return;
  await sendNow(link, mailboxId, null).catch((error: unknown) =>
    logger.warn({ err: error, jobUserId }, 'Run all + Apply by email: not sent'),
  );
}
