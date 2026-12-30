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
import { followUpQuestion, htmlQuestion } from './proposal-text.js';
import { isBidCv, mailCvFiles, type MailCv } from './bid-cv.js';
import { biddersOf, sameBidder } from './bidders.js';
import {
  clientOf,
  cvForEmail,
  htmlPromptOf,
  HtmlPromptMissingError,
  htmlRowOf,
  mailKindOf,
  ownLink,
  portfolioOf,
  proposalView,
  refuseCvInBrowser,
  shortProblems,
  startHtmlRun,
  type ProposalLink,
  type ProposalStarted,
  type ProposalView,
  type StepInput,
} from './proposal.service.js';
import { DEFAULT_OPT_OUT, DEFAULT_STYLE, STYLE_MAX, emailText, fillStyle, footerHtml, letterFor, listStyles, styleOf, withFooter, type EmailParts, type StyleView, type WorkCard } from './mail-styles.js';
import { cleanSignature, signatureFor, signaturesOf, withSignature, type MailSignature, type SignatureInput } from './mail-signature.js';
import { brandOf, brandWarnings } from './mail-brand.js';
import { addedWords, cleanEmailHtml, emailChecks, styleFromEmail, withoutFooter, type EmailChecks } from './mail-clean.js';
import { colorsIn, recolor } from './mail-colors.js';
import { freeQuestion, lookOf, pictureChoice, websiteQuestion, workCards, type PictureChoice } from './mail-design.js';
import { DESIGN_SPLIT, hasEmail } from './proposal-text.js';
import { browserSender, isEmail, listMailboxes, ownMailbox, sendFrom, shownMailboxId, type MailboxView } from './upwork-mailboxes.js';
import { publish } from './live.js';
import { expireMailTasks, latestMailTask, recordSent, startMailTask, type MailTaskView, type SentKind } from './upwork-mail-tasks.js';
import { startMailAi, type MailAiView } from './mail-ai.js';
import { checkWarmup, inMailboxTurn, nextSlot, threadOf, zoneOf } from './mail-inbox.js';
import { stopAutoFollow } from './mail-replies.js';
import { bannedAmong, refuseBanned } from './mail-ban.js';
import { mailboxConnected } from './betam.js';
import type { RouteInput } from './methods.js';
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
  /** Compose (PLAN.md §4 phase 2): emails a mailbox sends a day at most. */
  dailyLimit: number;
  /** Inbox first (PLAN.md §6): Apply sends a website-look email as a plain letter; the Follow up carries the design. */
  firstPlain: boolean;
  /** Compose sends in the reader's working hours (PLAN.md §6). */
  workHours: boolean;
  /** Auto follow-up (PLAN.md §9): on, and how many days after the proposal email. */
  autoFollow: boolean;
  autoFollowDays: number;
  /** The footer's signatures (2026-12-23), one per bidder name, and the bidders one can be made for. */
  signatures: MailSignature[];
  bidders: Array<{ name: string; country: string | null; address: string | null; title: string | null; whatsapp: string | null }>;
}

/** The days an auto follow-up may wait (PLAN.md §9). */
export const AUTO_FOLLOW_DAYS = [1, 2, 3, 5, 7] as const;

const listOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && isEmail(v)).map((v) => v.trim().toLowerCase()) : [];

export async function mailSettings(userId: string): Promise<MailSettings> {
  const unsubscribed = prisma.upworkMailMark.findMany({ where: { userId, kind: 'unsubscribed' }, orderBy: { at: 'desc' }, select: { email: true }, distinct: ['email'], take: 5000 });
  const row = await prisma.upworkUserSettings.findUnique({
    where: { userId },
    select: {
      mailOptOut: true,
      mailUnsubscribeLink: true,
      noMoreEmails: true,
      mailStyleDefault: true,
      lastMailboxId: true,
      mailDailyLimit: true,
      mailFirstPlain: true,
      mailWorkHours: true,
      mailAutoFollow: true,
      mailAutoFollowDays: true,
      mailSignatures: true,
      proposalBidders: true,
    },
  });
  return {
    optOut: row?.mailOptOut?.trim() || DEFAULT_OPT_OUT,
    unsubscribeLink: row?.mailUnsubscribeLink ?? true,
    // With those who unsubscribed from this user, so each can be seen and taken off.
    noMoreEmails: [...new Set([...listOf(row?.noMoreEmails), ...(await unsubscribed).map((mark) => mark.email)])],
    defaultStyle: row?.mailStyleDefault || DEFAULT_STYLE,
    lastMailboxId: row?.lastMailboxId ?? null,
    dailyLimit: row?.mailDailyLimit ?? 50,
    firstPlain: row?.mailFirstPlain ?? false,
    workHours: row?.mailWorkHours ?? true,
    autoFollow: row?.mailAutoFollow ?? true,
    autoFollowDays: row?.mailAutoFollowDays ?? 1,
    signatures: signaturesOf(row?.mailSignatures),
    bidders: biddersOf(row?.proposalBidders).map(({ name, country, address, whatsapp, profile }) => ({ name, country, address, title: profile?.title ?? null, whatsapp })),
  };
}

export async function saveMailSettings(
  userId: string,
  input: {
    optOut?: string | null;
    unsubscribeLink?: boolean | null;
    defaultStyle?: string | null;
    dailyLimit?: number | null;
    firstPlain?: boolean | null;
    workHours?: boolean | null;
    autoFollow?: boolean | null;
    autoFollowDays?: number | null;
  },
): Promise<MailSettings> {
  const data: Prisma.UpworkUserSettingsUncheckedUpdateInput = {};
  if (typeof input.autoFollow === 'boolean') data.mailAutoFollow = input.autoFollow;
  if (typeof input.autoFollowDays === 'number') data.mailAutoFollowDays = AUTO_FOLLOW_DAYS.includes(input.autoFollowDays as 1) ? input.autoFollowDays : 1;
  if (typeof input.firstPlain === 'boolean') data.mailFirstPlain = input.firstPlain;
  if (typeof input.workHours === 'boolean') data.mailWorkHours = input.workHours;
  if (typeof input.dailyLimit === 'number') data.mailDailyLimit = Math.max(1, Math.min(2000, Math.round(input.dailyLimit)));
  if (input.optOut !== undefined) data.mailOptOut = input.optOut?.trim().slice(0, 200) || null;
  if (typeof input.unsubscribeLink === 'boolean') data.mailUnsubscribeLink = input.unsubscribeLink;
  if (input.defaultStyle !== undefined) data.mailStyleDefault = input.defaultStyle ? (await styleOf(userId, input.defaultStyle)).key : null;
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { ...(data as Prisma.UpworkUserSettingsUncheckedCreateInput), userId }, update: data });
  return mailSettings(userId);
}

/** A bidder's signature kept (`signature`), or taken out (null: the short footer again). */
export async function saveSignature(userId: string, bidder: string, signature: SignatureInput | null): Promise<MailSettings> {
  const { signatures } = await mailSettings(userId);
  const next = withSignature(signatures, bidder, signature ? cleanSignature(signature) : null);
  const data = { mailSignatures: next as unknown as Prisma.InputJsonArray };
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return mailSettings(userId);
}

/** The footer as it would go out with this signature, before it is saved. */
export async function signaturePreview(userId: string, signature: SignatureInput): Promise<{ html: string }> {
  const [settings, mailboxes] = await Promise.all([mailSettings(userId), listMailboxes(userId)]);
  const clean = cleanSignature(signature);
  const bidder = settings.bidders.find((one) => one.name.toLowerCase() === clean.bidder.toLowerCase());
  const from = (mailboxes.find((box) => box.id === settings.lastMailboxId) ?? mailboxes[0])?.address ?? null;
  const html = footerHtml({
    subject: '',
    letter: '',
    bidder: clean.bidder,
    bidderCountry: bidder?.country ?? null,
    client: null,
    clientLocation: null,
    address: bidder?.address ?? '',
    optOut: settings.optOut,
    unsubscribeTo: settings.unsubscribeLink ? from : null,
    signature: signatureFor({ signatures: [clean], bidders: settings.bidders }, clean.bidder),
  });
  return { html };
}

/** "No more emails" on an address (from Apply ▾), or off again (My profile → Mail): its "Unsubscribed" marks go too. */
export async function markNoMoreEmails(userId: string, email: string, on: boolean): Promise<MailSettings> {
  const value = email.trim().toLowerCase();
  if (!isEmail(value)) throw new BadRequestError('That is not an email address.');
  const now = (await mailSettings(userId)).noMoreEmails;
  const next = on ? [value, ...now.filter((one) => one !== value)].slice(0, 5000) : now.filter((one) => one !== value);
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, noMoreEmails: next }, update: { noMoreEmails: next } });
  if (!on) await prisma.upworkMailMark.deleteMany({ where: { userId, email: value, kind: 'unsubscribed' } });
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
    whatsapp: link.proposalBidderWhatsapp,
    optOut: settings.optOut,
    unsubscribeTo: settings.unsubscribeLink ? from : null,
    signature: signatureFor(settings, link.proposalBidderName),
  };
}

const hash = (value: unknown) => createHash('sha1').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 12);

/** The AI makes the job's HTML and it is not made yet, or is old (Run all + Apply by HTML email makes it, 2026-12-21). */
const NO_HTML = 'Make the HTML first (HTML Style → Generate), or let romva make it.';
const OLD_HTML = 'The AI’s HTML is out of date: generate it again, or let romva make it.';

/** Who makes the job's HTML: romva (free), or the AI: layout only, website design (in the style), free design. */
export type HtmlBy = 'romva' | 'ai' | 'website' | 'free';
const byOf = (value: string | null | undefined): HtmlBy => (value === 'ai' || value === 'website' || value === 'free' ? value : 'romva');
const aiMade = (by: HtmlBy) => by !== 'romva';

/**
 * What the AI's HTML is made from: another value later means "Out of date". Layout only keeps its first formula
 * (an HTML made before PLAN.md §4 stays up to date); the website modes add the brand and the work cards (not their
 * pictures, which come later).
 */
const htmlInputs = (by: HtmlBy, prompt: string, styleHtml: string, parts: EmailParts) => ({
  html:
    by === 'website' || by === 'free'
      ? hash([
          by,
          prompt,
          by === 'free' ? '' : styleHtml,
          parts.subject,
          parts.letter,
          parts.bidder,
          parts.bidderCountry,
          parts.client,
          parts.clientLocation,
          parts.brand,
          (parts.cards ?? []).map((card) => [card.title, card.caption, card.link]),
        ])
      : hash([prompt, styleHtml, parts.subject, parts.letter, parts.bidder, parts.bidderCountry, parts.client, parts.clientLocation]),
});

/** What a hand edit was made on: the letter's words (another letter later: "Your edit is on an older letter"). */
const letterHash = (parts: EmailParts) => hash([parts.subject, parts.letter, parts.bidder, parts.bidderCountry, parts.client, parts.clientLocation]);

export interface EmailView {
  /** The user's own proposal (false: an Upwork Admin reading another user's). */
  mine: boolean;
  /** The job's HTML style, and who makes the HTML: romva (free) or the AI. */
  style: { key: string; name: string; builtin: boolean };
  by: HtmlBy;
  /** PLAN.md §4: the job's brand style. */
  brand: { key: string; name: string; theme: boolean };
  brandWarnings: string[];
  /** Which pictures the email shows, its work cards, and whether pictures are still being taken. */
  pictures: PictureChoice;
  cards: WorkCard[];
  picturesPending: boolean;
  /** Free design: every design (as it would go out) and the one used. */
  designs: string[];
  design: number;
  /** The email edited by hand: used instead of the rest while it exists. */
  edit: { has: boolean; outOfDate: boolean };
  /** The words the AI added to the letter (website and free design). */
  added: string[];
  checks: EmailChecks | null;
  /** The colors the email uses, the most used first (the swap list). */
  colors: Array<{ color: string; count: number }>;
  subject: string | null;
  /** The email as it would go out now (null: no letter yet, or the AI's HTML not made). */
  html: string | null;
  text: string | null;
  /**
   * Inbox first (PLAN.md §6): `on` when Apply sends this website-look email as a plain letter (`html`: that letter);
   * `designed`: the job's email has a website look at all.
   */
  inboxFirst: { on: boolean; designed: boolean; html: string | null };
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
  /** PLAN.md §9: the job's emails that bounced ("address not found"): never emailed again. */
  bounced: string[];
  /** PLAN.md §9: the auto follow-up of this job (null: not the user's own job); before the proposal went, only on or off. */
  autoFollow: AutoFollowView | null;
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
  /** The emails sent for this job (Apply and Follow up), newest first, with who bid (2026-12-20). */
  sent: Array<{ to: string; from: string; subject: string; sentAt: string; kind: SentKind; bidderName: string | null; bidderCountry: string | null }>;
  /** Follow up (2026-12-20): after the proposal email went; null before. */
  followUp: FollowUpView | null;
  /**
   * The newest email betaU sends (or sent) from the mail signed in in the browser (phase 3, in the last day): the
   * page hands a `waiting` one to betaU, and watches it until it is sent or failed.
   */
  mailTask: MailTaskView | null;
  /**
   * PLAN.md §7: the job's emails waiting for their mailbox's gap (`waiting`, `sending`), or that failed there
   * (`failed`, with why). A sent one leaves the list.
   */
  queued: QueuedMail[];
}

export interface QueuedMail {
  id: string;
  kind: SentKind;
  status: 'waiting' | 'sending' | 'failed';
  /** When it goes (waiting), or went wrong. */
  at: string;
  from: string;
  to: string;
  message: string | null;
}

const RUNNING = ['waiting', 'working'];

/**
 * The auto follow-up (PLAN.md §9): `waiting` (it goes `at`, in the client's working hours, `zone`), `sent`,
 * `stopped` (with why), or null (none planned: the setting was off when the proposal went). `writing`: the AI is
 * writing its text. `on`: the My profile switch.
 */
export interface AutoFollowView {
  /** `off` / `on`: the user's choice for this job (`on`: before the proposal went). */
  state: 'waiting' | 'sent' | 'stopped' | 'off' | 'on' | null;
  at: string | null;
  zone: string | null;
  note: string | null;
  writing: boolean;
  on: boolean;
  days: number;
}

/**
 * The follow-up email (user, 2026-12-20): it goes out as the bidder of the proposal email, from the same mailbox,
 * to the same people, with "Re: " and the proposal's subject. The text is written by hand or by the AI with the
 * "Follow-up email (AI)" prompt.
 */
export interface FollowUpView {
  text: string;
  subject: string;
  mailboxId: string | null;
  from: string;
  bidderName: string | null;
  bidderCountry: string | null;
  to: string[];
  /** Follow-ups sent so far. */
  sent: number;
  /** Why it cannot be sent now (null: it can, once it has text). */
  problem: string | null;
  /** PLAN.md §6: it answers the proposal email (false: a mailbox in the browser, which sends a new email). */
  threaded: boolean;
  /** The proposal went as a plain letter (Inbox first): the designed email goes under the follow-up. */
  withDesign: boolean;
}

type SentRow = Awaited<ReturnType<typeof prisma.upworkMailSent.findMany>>[number];

export const reSubject = (subject: string) => (/^re:/i.test(subject.trim()) ? subject.trim() : `Re: ${subject.trim()}`);

/**
 * Who the follow-up goes to (PLAN.md §9): the people the proposal went to, less those marked "No more emails"; an
 * address that bounced is replaced by the same person's other emails (user, 2026-12-21: "if the card has another
 * mail, send to that one").
 */
export function followUpTo(sentTo: string, recipients: Recipient[], blocked: string[], bounced: string[]): string[] {
  const to: string[] = [];
  for (const one of sentTo.split(/[,;]/).map((v) => v.trim().toLowerCase()).filter(Boolean)) {
    if (!blocked.includes(one) && !bounced.includes(one)) {
      if (!to.includes(one)) to.push(one);
      continue;
    }
    if (!bounced.includes(one)) continue;
    const name = recipients.find((r) => r.email === one && !r.company)?.name;
    if (!name) continue;
    for (const other of recipients) {
      if (!other.company && other.name === name && !blocked.includes(other.email) && !bounced.includes(other.email) && !to.includes(other.email)) to.push(other.email);
    }
  }
  return to;
}

function followUpOf(
  link: ProposalLink,
  sentRows: SentRow[],
  mailboxes: MailboxView[],
  blocked: string[],
  mailTask: MailTaskView | null,
  queued: QueuedMail[],
  recipients: Recipient[] = [],
  bounced: string[] = [],
): FollowUpView | null {
  const bid = sentRows.find((row) => row.kind !== 'followup');
  if (!bid) return null;
  const box = mailboxes.find((one) => one.id === bid.mailboxId) ?? null;
  const to = followUpTo(bid.toAddress, recipients, blocked, bounced);
  const problem = !box
    ? `The mailbox the proposal went from (${bid.fromAddress}) is not on My profile → Mail any more.`
    : !to.length
      ? 'Everyone the proposal went to is marked “No more emails” or “Doesn’t exist”.'
      : mailTask && (mailTask.status === 'waiting' || mailTask.status === 'sending')
        ? browserSender(mailTask.provider, mailTask.from, mailboxes).replace('this email', 'an email')
        : queued.some((one) => one.kind === 'followup' && one.status !== 'failed')
          ? 'A follow-up is queued: it goes when the mailbox’s gap has passed.'
          : null;
  return {
    threaded: box ? box.kind !== 'browser' : false,
    withDesign: bid.heldDesign,
    text: link.proposalFollowUp ?? '',
    subject: reSubject(bid.subject),
    mailboxId: box?.id ?? null,
    from: bid.fromAddress,
    bidderName: bid.bidderName,
    bidderCountry: bid.bidderCountry,
    to,
    sent: sentRows.filter((row) => row.kind === 'followup' && row.sentAt > bid.sentAt).length,
    problem,
  };
}

function autoFollowOf(link: ProposalLink, settings: MailSettings): AutoFollowView {
  const state = (['waiting', 'sent', 'stopped', 'off', 'on'] as const).find((one) => one === link.autoFollowState) ?? null;
  return {
    state,
    at: link.autoFollowAt?.toISOString() ?? null,
    zone: zoneOf(link.job.clientCountry),
    note: link.autoFollowNote,
    writing: Boolean(link.autoFollowAiId),
    on: settings.autoFollow,
    days: settings.autoFollowDays,
  };
}

/** The job's email parts with the brand and the work cards (PLAN.md §4), and the style and prompt in force. */
async function designOf(link: ProposalLink, proposal: ProposalView, settings: MailSettings, from: string | null) {
  const by = byOf(link.proposalHtmlBy);
  const [style, brand, saved, prompt] = await Promise.all([
    styleOf(link.userId, link.proposalStyle ?? settings.defaultStyle),
    brandOf(link.userId, link.proposalBrand),
    prisma.upworkUserSettings.findUnique({ where: { userId: link.userId }, select: { portfolio: true } }),
    htmlPromptOf(link.userId, by === 'website' || by === 'free' ? 'website' : 'html'),
  ]);
  const choice = pictureChoice(link.proposalMailPictures);
  const step1 = proposal.steps.find((step) => step.step === 1);
  const refs = (step1?.items ?? []).filter((item) => (step1?.picked ?? []).includes(item.n));
  const { cards, pending } = await workCards(link.userId, { refs, portfolio: portfolioOf(saved?.portfolio), choice });
  const base = partsOf(link, proposal, settings, from);
  const parts: EmailParts | null = base ? { ...base, brand: lookOf(brand), cards } : null;
  return { by, style, brand, prompt, choice, cards, pending, parts };
}

/** A style with a website look: built-in website ones, or the user's own with pictures, sections or a layout. */
function styleDesigned(style: StyleView): boolean {
  if (style.group === 'website') return true;
  if (style.group === 'letter') return false;
  const tables = (style.html.match(/<table\b/gi) ?? []).length;
  return /<img\b|\{\{\s*(hero|heroBare|sections|sectionBoxes|portfolio|button|logo|logoLight)\s*\}\}/i.test(style.html) || tables >= 3;
}

/** How the short email goes out: romva's plain letter, whatever HTML the job's full proposal has. */
const PLAIN_LETTER = { proposalStyle: DEFAULT_STYLE, proposalHtmlBy: null, proposalHtmlEdit: null, proposalHtmlEditHash: null } as const;

/** The proposal with the short email as its letter (`finalStep` null: not made yet). */
const shortLetter = (proposal: ProposalView): ProposalView => ({
  ...proposal,
  final: proposal.shortMail.text,
  finalSubject: proposal.shortMail.subject,
  finalStep: proposal.shortMail.text ? 4 : null,
});

/** The HTML Style tab's changes are the full proposal's. */
function refuseShort(link: ProposalLink): void {
  if (mailKindOf(link) === 'short') throw new BadRequestError('This job sends the short email with the resume and cover letter, which has no HTML design. Pick “The full proposal” at “Apply sends” on the Proposal tab first.');
}

/**
 * `from`: the mailbox Apply sends from (its address goes in the unsubscribe link); none given: the profile's last
 * mailbox, else the ★ one (the preview).
 */
async function emailView(given: ProposalLink, actorId: string, from: string | null = null, toGiven: string[] | null = null): Promise<EmailView> {
  // Short email + CV (PLAN.md §18): the short email instead of the last card, as a plain letter by romva.
  const short = mailKindOf(given) === 'short';
  const link: ProposalLink = short ? { ...given, ...PLAIN_LETTER } : given;
  const mine = link.userId === actorId;
  await expireMailTasks(link.userId);
  const [full, settings, row, sentRows, mailTask, queueRows] = await Promise.all([
    proposalView(link, actorId),
    mailSettings(link.userId),
    htmlRowOf(link),
    // Not the Reply tab's: the Proposal tab is about the proposal and its follow-ups.
    prisma.upworkMailSent.findMany({ where: { jobUserId: link.id, kind: { not: 'reply' } }, orderBy: { sentAt: 'desc' }, take: 10 }),
    latestMailTask(link.id),
    prisma.upworkMailQueue.findMany({ where: { jobUserId: link.id, status: { not: 'sent' } }, orderBy: { sendAfter: 'asc' }, take: 10 }),
  ]);
  const proposal = short ? shortLetter(full) : full;
  // Never emailed: "No more emails" and, PLAN.md §9, those who unsubscribed and the addresses that bounced.
  const { bounced, stopped } = await bannedAmong(link.userId, [...jobRecipients(link.job).list.map((one) => one.email), ...sentRows.map((one) => one.toAddress)]);
  const blocked = [...new Set([...stopped, ...bounced])];
  const mailboxes = mine ? await listMailboxes(link.userId) : [];
  const queued: QueuedMail[] = queueRows.map((one) => ({
    id: one.id,
    kind: one.kind === 'followup' ? 'followup' : 'proposal',
    status: one.status === 'failed' ? 'failed' : one.status === 'sending' ? 'sending' : 'waiting',
    at: one.sendAfter.toISOString(),
    from: mailboxes.find((box) => box.id === one.mailboxId)?.address ?? '',
    to: one.toEmail,
    message: one.message,
  }));
  const sender = from ?? (mailboxes.find((box) => box.id === settings.lastMailboxId) ?? mailboxes[0])?.address ?? null;
  const { by, style, brand, prompt, choice, cards, pending, parts } = await designOf(link, proposal, settings, sender);
  const savedHash = row?.inputs && typeof row.inputs === 'object' && !Array.isArray(row.inputs) ? (row.inputs as Record<string, unknown>)['html'] : null;
  const outOfDate = Boolean(row?.text && parts && savedHash !== htmlInputs(by, prompt.madeWith, style.html, parts).html);
  const running = Boolean(row && RUNNING.includes(row.status));
  const task = running && row?.taskId ? await prisma.upworkAiTask.findUnique({ where: { id: row.taskId }, select: { id: true, site: true, auto: true } }) : null;

  // Who it goes to: the emails picked on Apply's ▾ (still found, not "No more emails"), else romva's pick.
  const found = jobRecipients(link.job, blocked);
  const emails = found.list.map((one) => one.email);
  const usable = (list: string[]) => list.map((one) => one.trim().toLowerCase()).filter((one) => emails.includes(one) && !blocked.includes(one));
  const picked = usable(toGiven ?? (Array.isArray(link.proposalMailTo) ? (link.proposalMailTo as unknown[]).filter((v): v is string => typeof v === 'string') : []));
  const to = picked.length ? [...new Set(picked)] : found.pick;
  // "Hi Justin," → "Hi Danny and Sophia,": the names of the people it goes to (the company's email: as written).
  const names = namesLine(to.map((email) => found.list.find((one) => one.email === email)?.name ?? '').filter(Boolean));
  const greeted = parts ? greetFor(parts.letter, names) : null;
  const shown = parts && greeted ? { ...parts, letter: greeted.letter } : parts;
  const esc = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const aiHtml = (text: string) =>
    greeted?.from && greeted.to ? text.replace(esc(greeted.from.replace(/[,!:]$/, '')), esc(greeted.to.replace(/[,!:]$/, ''))) : text;
  const finished = (doc: string) => (shown ? withFooter(aiHtml(cleanEmailHtml(doc)), shown) : doc);

  // Free design: the AI's designs (one, or several), and the one used.
  // A lone "<!doctype html>" piece (saved by the old split, before 2026-12-20) is no design: those emails show again.
  const designs = row?.text ? row.text.split(DESIGN_SPLIT).filter(hasEmail) : [];
  const design = Math.max(0, Math.min(link.proposalDesign ?? 0, designs.length - 1));
  const edit = link.proposalHtmlEdit?.trim() ? link.proposalHtmlEdit : null;
  const editOutOfDate = Boolean(edit && parts && link.proposalHtmlEditHash !== letterHash(parts));
  let html: string | null = null;
  if (shown) {
    if (edit) html = finished(edit);
    else if (by === 'romva') html = fillStyle(style.html, shown);
    else html = designs[design] ? finished(designs[design]!) : null;
  }

  // Inbox first (PLAN.md §6): a website look goes as the plain US cold email on Apply.
  const designed = Boolean(html) && (Boolean(edit) || by !== 'romva' || styleDesigned(style));
  const inboxFirst = {
    on: designed && settings.firstPlain,
    designed,
    html: designed && settings.firstPlain && shown ? fillStyle((await styleOf(link.userId, DEFAULT_STYLE)).html, shown) : null,
  };

  const problems: string[] = [];
  if (short) problems.push(...shortProblems(proposal));
  if (!parts) problems.push('Write the proposal first (step 2 or later).');
  else if (!parts.subject) problems.push('No title yet: generate the proposal, or type a title on its card (✎).');
  if (proposal.steps.some((step) => RUNNING.includes(step.status))) problems.push('A step is running: the text may still change.');
  if (edit) {
    if (editOutOfDate) problems.push('Your edit is on an older letter: keep it, or make the email again.');
  } else if (aiMade(by)) {
    if (running) problems.push('The AI is making the HTML.');
    else if (!row?.text) problems.push(NO_HTML);
    else if (outOfDate) problems.push(OLD_HTML);
  }
  // Name, country and address may be empty (user, 2026-12-19): the footer just leaves those lines out.
  if (mine && !mailboxes.length) problems.push('Add a mailbox to send from.');
  if (!to.length) problems.push(emails.length ? 'Every email of this job is marked “No more emails” or “Doesn’t exist”.' : 'No email found for this job: Find contact info first.');
  // Phase 3: one email at a time from the browser (a second click would send it twice).
  if (mailTask && (mailTask.status === 'waiting' || mailTask.status === 'sending')) {
    problems.push(browserSender(mailTask.provider, mailTask.from, mailboxes));
  }
  // PLAN.md §7: one waiting for its mailbox's gap (a second click would send it twice).
  if (queued.some((one) => one.kind === 'proposal' && one.status !== 'failed')) problems.push('Queued: it goes when the mailbox’s gap has passed.');

  const known = shown
    ? [shown.letter, shown.subject, shown.bidder, shown.bidderCountry, shown.client, shown.clientLocation, brand.name, brand.website, ...cards.flatMap((card) => [card.title, card.caption, card.description])]
    : [];
  return {
    mine,
    style: { key: style.key, name: style.name, builtin: style.builtin },
    by,
    brand: { key: brand.key, name: brand.name, theme: brand.theme },
    brandWarnings: brandWarnings(brand),
    pictures: choice,
    cards,
    picturesPending: pending,
    designs: by === 'free' && designs.length > 1 ? designs.map(finished) : [],
    design,
    edit: { has: Boolean(edit), outOfDate: editOutOfDate },
    added: html && !edit && (by === 'website' || by === 'free') ? addedWords(html, known) : [],
    checks: html ? emailChecks(html) : null,
    colors: html ? colorsIn(withoutFooter(html)).slice(0, 12) : [],
    subject: parts?.subject || null,
    html,
    text: shown ? emailText(shown) : null,
    inboxFirst,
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
    noMoreEmails: emails.filter((email) => stopped.includes(email)),
    bounced: emails.filter((email) => bounced.includes(email)),
    autoFollow: mine ? autoFollowOf(link, settings) : null,
    mailboxes,
    lastMailboxId: await shownMailboxId(link.userId, settings.lastMailboxId),
    hasAddress: Boolean(link.proposalBidderAddress?.trim()),
    sent: sentRows.map((sent) => ({
      to: sent.toAddress,
      from: sent.fromAddress,
      subject: sent.subject,
      sentAt: sent.sentAt.toISOString(),
      kind: sent.kind === 'followup' ? ('followup' as const) : ('proposal' as const),
      bidderName: sent.bidderName,
      bidderCountry: sent.bidderCountry,
    })),
    followUp: mine ? followUpOf(link, sentRows, mailboxes, blocked, mailTask, queued, found.list, bounced) : null,
    mailTask,
    queued,
  };
}

/** The HTML Style tab's preview and the Apply button's state (an Upwork Admin may read another user's). */
export async function getEmail(actor: UpworkActor, id: string): Promise<EmailView> {
  return emailView(await findOwned(actor, id), actor.id);
}

/**
 * The job's HTML style, who makes its HTML, its brand style, which pictures it shows and which free design is used
 * (each left out: unchanged).
 */
export async function saveStyleChoice(
  actor: UpworkActor,
  id: string,
  input: { style?: string | null; by?: HtmlBy | null; brand?: string | null; pictures?: Partial<PictureChoice> | null; design?: number | null },
): Promise<EmailView> {
  const link = await ownLink(actor, id);
  const data: Prisma.UpworkJobUserUpdateInput = {};
  if (input.style !== undefined) data.proposalStyle = input.style ? (await styleOf(link.userId, input.style)).key : null;
  if (input.by !== undefined) data.proposalHtmlBy = input.by && input.by !== 'romva' ? input.by : null;
  if (input.brand !== undefined) data.proposalBrand = input.brand ? (await brandOf(link.userId, input.brand)).key : null;
  if (input.pictures !== undefined) {
    const now = pictureChoice(link.proposalMailPictures);
    data.proposalMailPictures = { ...now, ...(input.pictures ?? {}) } as Prisma.InputJsonObject;
  }
  if (input.design !== undefined) data.proposalDesign = input.design ?? null;
  await prisma.upworkJobUser.update({ where: { id: link.id }, data });
  return emailView(await ownLink(actor, id), actor.id);
}

/**
 * The AI's HTML (step 5), in the mode given (left out: the job's; romva: layout only): layout only from the style,
 * website design from romva's email in the style, or free design (`designs`: how many, 1–3). Making it chooses that
 * mode, and drops a hand edit (the new HTML is what the user asked for).
 */
export async function generateHtml(
  actor: UpworkActor,
  id: string,
  given: StepInput & { mode?: Exclude<HtmlBy, 'romva'> | null; designs?: number | null },
): Promise<EmailView & Pick<ProposalStarted, 'task' | 'done'>> {
  const link = await ownLink(actor, id);
  refuseShort(link);
  const started = await startHtml(link, given, false);
  return { ...(await emailView(await ownLink(actor, id), actor.id)), task: started.task, done: started.done };
}

/** Starts the AI's HTML (step 5) for `generateHtml`, or (`auto`) for Run all + Apply by HTML email. */
async function startHtml(link: ProposalLink, given: StepInput & { mode?: Exclude<HtmlBy, 'romva'> | null; designs?: number | null }, auto: boolean) {
  const now = byOf(link.proposalHtmlBy);
  const mode: Exclude<HtmlBy, 'romva'> = given.mode ?? (now === 'romva' ? 'ai' : now);
  const [proposal, settings] = await Promise.all([proposalView(link, link.userId), mailSettings(link.userId)]);
  const design = await designOf({ ...link, proposalHtmlBy: mode }, proposal, settings, null);
  if (design.prompt.source === 'missing') throw new HtmlPromptMissingError(mode === 'ai' ? 'html' : 'website');
  const parts = design.parts;
  if (!parts) throw new BadRequestError('Write the proposal first (step 2 or later).');
  if (!parts.subject) throw new BadRequestError('No title yet: generate the proposal, or type a title on its card (✎).');
  const style = design.style;
  const letter = letterFor(style.html, parts).letter;
  const data = {
    subject: parts.subject,
    letter,
    bidder: parts.bidder,
    bidderCountry: parts.bidderCountry,
    client: parts.client,
    clientLocation: parts.clientLocation,
    brand: parts.brand!,
    cards: parts.cards ?? [],
  };
  const question =
    mode === 'free'
      ? freeQuestion(design.prompt.text, data, Math.max(1, Math.min(3, given.designs ?? 1)))
      : mode === 'website'
        ? websiteQuestion(design.prompt.text, withoutFooter(fillStyle(style.html, parts)), data)
        : htmlQuestion(design.prompt.text, { styleHtml: style.html, ...data });
  const { mode: _mode, designs: _designs, ...route } = given;
  const started = await startHtmlRun(link, question, htmlInputs(mode, design.prompt.text, style.html, parts), route, auto);
  await prisma.upworkJobUser.update({
    where: { id: link.id },
    data: { proposalHtmlBy: mode === 'ai' ? 'ai' : mode, proposalDesign: null, proposalHtmlEdit: null, proposalHtmlEditHash: null },
  });
  return started;
}

/**
 * The edit tools' Save (PLAN.md §4 part D): the email edited by hand, cleaned and without romva's footer (it is
 * added again); `keep`: the edit stays as it is on a newer letter; `html` null: the edit is dropped.
 */
export async function saveHtmlEdit(actor: UpworkActor, id: string, input: { html?: string | null; keep?: boolean }): Promise<EmailView> {
  const link = await ownLink(actor, id);
  refuseShort(link);
  const [proposal, settings] = await Promise.all([proposalView(link, actor.id), mailSettings(link.userId)]);
  const parts = partsOf(link, proposal, settings);
  if (input.html === null) {
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalHtmlEdit: null, proposalHtmlEditHash: null } });
  } else if (typeof input.html === 'string') {
    if (!parts) throw new BadRequestError('Write the proposal first (step 2 or later).');
    const clean = withoutFooter(cleanEmailHtml(input.html));
    if (clean.length > STYLE_MAX * 2) throw new BadRequestError('The email is too big: put pictures in as links.');
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalHtmlEdit: clean, proposalHtmlEditHash: letterHash(parts) } });
  } else if (input.keep && parts && link.proposalHtmlEdit) {
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalHtmlEditHash: letterHash(parts) } });
  }
  return emailView(await ownLink(actor, id), actor.id);
}

/**
 * "Save as my default style" (user, 2026-12-20): the email this job shows (the AI's, or the hand edit) becomes one of
 * the user's styles and the ★ one, so new jobs start with it. Not saved: the AI's email stays this job's only.
 */
export async function saveEmailAsStyle(actor: UpworkActor, id: string): Promise<{ styles: StyleView[]; defaultStyle: string; name: string }> {
  const link = await ownLink(actor, id);
  refuseShort(link);
  const view = await emailView(link, actor.id);
  if (!view.html || !view.text) throw new BadRequestError('Make the HTML first.');
  const [proposal, settings] = await Promise.all([proposalView(link, actor.id), mailSettings(link.userId)]);
  const parts = partsOf(link, proposal, settings);
  const html = styleFromEmail(view.html, { letter: view.text, subject: parts?.subject ?? view.subject, bidder: parts?.bidder ?? null });
  if (!html) throw new BadRequestError('romva could not find the letter in this email, so it cannot be a style. Use “Make your own” instead.');
  if (html.length > STYLE_MAX) throw new BadRequestError('The email is too big for a style: put pictures in as links.');
  const day = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const name = `AI · ${view.style.name} · ${day}`.slice(0, 80);
  const row = await prisma.upworkMailStyle.create({ data: { userId: link.userId, name, html } });
  // This job keeps the style its email was made from (following the ★, its AI email would read "out of date").
  if (!link.proposalStyle) await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalStyle: view.style.key } });
  await saveMailSettings(link.userId, { defaultStyle: row.id });
  return { styles: await listStyles(link.userId), defaultStyle: row.id, name };
}

/**
 * Colors (PLAN.md §4 part E): `map` changes each color everywhere in the email as it is now (kept as a hand edit);
 * `brand`: the job's brand style too. With romva making the email and no map, only the brand changes.
 */
export async function recolorEmail(actor: UpworkActor, id: string, input: { map?: Record<string, string> | null; brand?: string | null }): Promise<EmailView> {
  const link = await ownLink(actor, id);
  refuseShort(link);
  if (input.brand !== undefined) {
    await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalBrand: input.brand ? (await brandOf(link.userId, input.brand)).key : null } });
  }
  const map = input.map ?? {};
  if (Object.keys(map).length) {
    const before = await emailView(await ownLink(actor, id), actor.id);
    if (!before.html) throw new BadRequestError('There is no email to change yet.');
    const [proposal, settings] = await Promise.all([proposalView(link, actor.id), mailSettings(link.userId)]);
    const parts = partsOf(link, proposal, settings);
    if (!parts) throw new BadRequestError('Write the proposal first (step 2 or later).');
    await prisma.upworkJobUser.update({
      where: { id: link.id },
      data: { proposalHtmlEdit: withoutFooter(recolor(cleanEmailHtml(before.html), map)), proposalHtmlEditHash: letterHash(parts) },
    });
  }
  return emailView(await ownLink(actor, id), actor.id);
}

/**
 * Send test to me: the email as it would go out, to the mailbox's own address or to `toGiven` (user, 2026-12-20:
 * pick the address that gets it), subject "[Test] …". Not kept in the sent list; the job is not marked Applied.
 * A browser mailbox: a task the page hands betaU.
 */
export async function sendTest(actor: UpworkActor, id: string, mailboxId: string, toGiven: string | null = null): Promise<EmailView & { testTask?: MailTaskView }> {
  const link = await ownLink(actor, id);
  const box = await ownMailbox(link.userId, mailboxId);
  const to = toGiven?.trim().toLowerCase() || box.address;
  await refuseBanned(link.userId, to);
  const cv = await cvForEmail(link, box.address);
  if (cv) await refuseCvInBrowser(link.userId, box.id, isBidCv(cv));
  const now = await emailView(link, link.userId, box.address, null);
  if (!now.subject || !now.html || !now.text) throw new BadRequestError(now.problems[0] ?? 'The email is not ready yet.');
  const subject = `[Test] ${now.subject}`;
  // What Apply sends (Inbox first: the plain letter).
  const html = now.inboxFirst.html ?? now.html;
  if (box.kind === 'browser') {
    const testTask = await startMailTask({ userId: link.userId, jobUserId: null, mailbox: box, to, subject, html, text: now.text });
    return { ...now, testTask };
  }
  await sendFrom(link.userId, mailboxId, { fromName: link.proposalBidderName, to, subject, html, text: now.text, unsubscribe: true, ...(cv ? { attachments: await mailCvFiles(cv) } : {}) });
  return now;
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
  const asked = toGiven?.map((one) => one.trim().toLowerCase()).filter(Boolean) ?? null;
  if (asked) await refuseBanned(link.userId, asked);
  // The email as it goes out from this mailbox (the unsubscribe link carries its address) to these people.
  const now = await emailView(link, link.userId, box.address, asked);
  if (asked?.some((one) => !now.emails.includes(one))) throw new BadRequestError('Send only to an email found for this job.');
  const blocking = now.problems.filter((problem) => !problem.startsWith('Add a mailbox'));
  if (blocking.length) throw new BadRequestError(blocking[0]!);
  if (!now.subject || !now.html || !now.text || !now.to.length) throw new BadRequestError('The email is not ready yet.');
  // The CV ticked on the Proposal tab (2026-12-23) goes with it, as a PDF.
  const cv = await cvForEmail(link, box.address);
  if (cv) await refuseCvInBrowser(link.userId, box.id, isBidCv(cv));
  await checkWarmup(box, (await mailSettings(link.userId)).dailyLimit);
  const to = now.to.join(', ');
  // Inbox first (PLAN.md §6): the plain letter; the designed email waits for the Follow up.
  const html = now.inboxFirst.html ?? now.html;
  const heldDesign = Boolean(now.inboxFirst.html);
  if (box.kind === 'browser') {
    const task = () => startMailTask({ userId: link.userId, jobUserId: link.id, mailbox: box, to: now.to.join(','), subject: now.subject!, html, text: now.text!, heldDesign }).then(() => undefined);
    // A betaM reports this address (PLAN.md §8B): it takes due emails itself, so this one may wait for the gap.
    if (await mailboxConnected(link.userId, box.address)) await sendOrQueue(link, box, 'proposal', { to: now.to.join(','), subject: now.subject, html, text: now.text, fromName: link.proposalBidderName, heldDesign }, task);
    else await task();
    return;
  }
  const subject = now.subject;
  const text = now.text;
  await sendOrQueue(link, box, 'proposal', { to, subject, html, text, fromName: link.proposalBidderName, heldDesign, cv }, async () => {
    const attachments = cv ? await mailCvFiles(cv) : undefined;
    const sent = await sendFrom(link.userId, mailboxId, { attachments, fromName: link.proposalBidderName, to, subject, html, text, unsubscribe: true });
    await recordSent(link.id, { mailboxId: sent.mailboxId, from: sent.from, to, subject, messageId: sent.messageId, threadId: sent.threadId, heldDesign, short: isBidCv(cv) });
  });
}

/**
 * PLAN.md §7: sends now when the mailbox's gap has passed and nothing waits; else the email waits in the queue
 * with its time, and the server sends it then (mail-compose.ts sendDue).
 */
async function sendOrQueue(
  link: ProposalLink,
  box: { id: string; sendGapMinutes: number; sendGapRandom: boolean },
  kind: SentKind,
  mail: { to: string; subject: string; html: string; text: string; fromName: string | null; heldDesign?: boolean; cv?: MailCv | null },
  sendNowWork: () => Promise<void>,
): Promise<void> {
  await inMailboxTurn(box.id, async () => {
    // An earlier one of this kind that failed in the queue: this click replaces it.
    await prisma.upworkMailQueue.deleteMany({ where: { jobUserId: link.id, kind, status: 'failed' } });
    const slot = await nextSlot(box);
    if (slot.getTime() <= Date.now() + 1_000) return sendNowWork();
    await prisma.upworkMailQueue.create({
      data: {
        userId: link.userId,
        jobUserId: link.id,
        kind,
        mailboxId: box.id,
        toEmail: mail.to,
        fromName: mail.fromName,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        heldDesign: mail.heldDesign ?? false,
        ...(mail.cv ? { cv: { ...mail.cv } } : {}),
        sendAfter: slot,
      },
    });
    // The Jobs list shows when it goes.
    publish([{ kind: 'updated', id: link.id, userId: link.userId }]);
  });
}

/** PLAN.md §7: the job's emails waiting in the queue (and failed ones there) are dropped. */
export async function cancelQueued(actor: UpworkActor, id: string): Promise<EmailView> {
  const link = await ownLink(actor, id);
  await prisma.upworkMailQueue.deleteMany({ where: { jobUserId: link.id, status: { in: ['waiting', 'failed'] } } });
  publish([{ kind: 'updated', id: link.id, userId: link.userId }]);
  return emailView(await ownLink(actor, id), actor.id);
}

/** The follow-up's text, as typed (or as the AI wrote it); empty: none. */
export async function saveFollowUp(actor: UpworkActor, id: string, text: string | null): Promise<EmailView> {
  const link = await ownLink(actor, id);
  const value = text?.replace(/\r\n?/g, '\n').trim().slice(0, 8000) || null;
  await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalFollowUp: value } });
  return emailView(await ownLink(actor, id), actor.id);
}

/** The AI writes the follow-up (the "Follow-up email (AI)" prompt); the page waits for the run and keeps its text. */
export async function followUpAi(actor: UpworkActor, id: string, given: RouteInput = {}): Promise<MailAiView> {
  return startFollowUpAi(await ownLink(actor, id), given);
}

/** The follow-up AI run for a job (the page's, or the auto follow-up's at Apply, PLAN.md §9: the default AI). */
export async function startFollowUpAi(link: ProposalLink, given: RouteInput = {}): Promise<MailAiView> {
  const [proposal, bid, followUps, prompt] = await Promise.all([
    proposalView(link, link.userId),
    prisma.upworkMailSent.findFirst({ where: { jobUserId: link.id, kind: 'proposal' }, orderBy: { sentAt: 'desc' } }),
    prisma.upworkMailSent.count({ where: { jobUserId: link.id, kind: 'followup' } }),
    htmlPromptOf(link.userId, 'followup'),
  ]);
  if (!bid) throw new BadRequestError('Send the proposal first: a follow-up comes after it.');
  const question = followUpQuestion({
    prompt: prompt.text,
    first: { subject: bid.subject, letter: bid.mailKind === 'short' ? (proposal.shortMail.text ?? proposal.final) : proposal.final, sentAt: bid.sentAt, to: bid.toAddress },
    followUps,
    bidder: bid.bidderName,
    bidderCountry: bid.bidderCountry,
    job: { title: link.job.title, description: link.job.description },
    client: clientOf(link.job).name,
  });
  const { done: _done, ...run } = await startMailAi(link.userId, 'compose', question, given);
  return run;
}

/**
 * Sends the follow-up: as the proposal's bidder, from its mailbox, to its people, "Re: " its subject, in the job's
 * letter style (a website style: the US cold email). Kept in the sent list as a follow-up; the text is cleared when
 * it went (from the browser: when betaU says so).
 */
export async function sendFollowUp(actor: UpworkActor, id: string, text: string | null): Promise<EmailView> {
  const link = await ownLink(actor, id);
  if (text != null) await prisma.upworkJobUser.update({ where: { id: link.id }, data: { proposalFollowUp: text.replace(/\r\n?/g, '\n').trim().slice(0, 8000) || null } });
  await followUpSend(await ownLink(actor, id));
  // Sent by hand: the auto follow-up (PLAN.md §9) is not needed any more.
  await stopAutoFollow(link.id, 'You sent a follow-up yourself.');
  return emailView(await ownLink(actor, id), actor.id);
}

/** Sends the job's follow-up as it stands (Follow up, or the auto follow-up when its time came, PLAN.md §9). */
export async function followUpSend(fresh: ProposalLink): Promise<void> {
  const view = await emailView(fresh, fresh.userId);
  const follow = view.followUp;
  if (!follow) throw new BadRequestError('Send the proposal first: a follow-up comes after it.');
  if (follow.problem) throw new BadRequestError(follow.problem);
  const letter = follow.text.trim();
  if (!letter) throw new BadRequestError('Write the follow-up first (or let the AI write it).');
  const box = await ownMailbox(fresh.userId, follow.mailboxId!);
  const settings = await mailSettings(fresh.userId);
  const parts: EmailParts = {
    subject: follow.subject,
    letter,
    bidder: follow.bidderName,
    bidderCountry: follow.bidderCountry,
    client: clientOf(fresh.job).name,
    clientLocation: clientOf(fresh.job).location,
    address: fresh.proposalBidderAddress?.trim() || '',
    // It goes as the one who bid: a bidder put on the job later has another number.
    whatsapp: sameBidder(follow.bidderName ?? '', fresh.proposalBidderName ?? '') ? fresh.proposalBidderWhatsapp : null,
    optOut: settings.optOut,
    unsubscribeTo: settings.unsubscribeLink ? box.address : null,
    signature: signatureFor(settings, follow.bidderName),
  };
  await checkWarmup(box, settings.dailyLimit);
  const jobStyle = await styleOf(fresh.userId, mailKindOf(fresh) === 'short' ? DEFAULT_STYLE : fresh.proposalStyle ?? settings.defaultStyle);
  const style = jobStyle.group === 'letter' ? jobStyle : await styleOf(fresh.userId, 'us-cold');
  let html = fillStyle(style.html, parts);
  let plain = emailText(parts);
  // Inbox first (PLAN.md §6): the proposal went as a plain letter, so the designed email goes under the follow-up.
  if (follow.withDesign) {
    const designed = await emailView(fresh, fresh.userId, box.address, follow.to);
    if (designed.html && designed.inboxFirst.designed) {
      html = withDesignBelow(html, designed.html);
      if (designed.text) plain = `${plain}\n\n---------- My proposal ----------\n\n${designed.text}`;
    }
  }
  if (box.kind === 'browser') {
    const task = () => startMailTask({ userId: fresh.userId, jobUserId: fresh.id, mailbox: box, to: follow.to.join(','), subject: follow.subject, html, text: plain, kind: 'followup' }).then(() => undefined);
    if (await mailboxConnected(fresh.userId, box.address)) await sendOrQueue(fresh, box, 'followup', { to: follow.to.join(','), subject: follow.subject, html, text: plain, fromName: follow.bidderName }, task);
    else await task();
  } else {
    const to = follow.to.join(', ');
    // PLAN.md §7: waits for the mailbox's gap; its reply headers are read when it goes.
    await sendOrQueue(fresh, box, 'followup', { to, subject: follow.subject, html, text: plain, fromName: follow.bidderName }, async () => {
      // A real reply (PLAN.md §6): In-Reply-To/References to the emails before, Gmail's thread.
      const reply = await threadOf(fresh.id, follow.to);
      const sent = await sendFrom(fresh.userId, box.id, { fromName: follow.bidderName, to, subject: follow.subject, html, text: plain, unsubscribe: true, reply });
      await recordSent(fresh.id, { mailboxId: sent.mailboxId, from: sent.from, to, subject: follow.subject, messageId: sent.messageId, threadId: sent.threadId, kind: 'followup' });
    });
  }
}

/**
 * The follow-up letter with the designed email under it (PLAN.md §6): the design's body goes in before the
 * follow-up's footer, without its own footer (one footer at the end).
 */
export function withDesignBelow(followHtml: string, designedHtml: string): string {
  const body = /<body[^>]*>([\s\S]*)<\/body\s*>/i.exec(designedHtml)?.[1] ?? designedHtml;
  const inner = withoutFooter(body).trim();
  const block = `<div style="margin:24px 0 0 0;padding-top:16px;border-top:1px solid #e5e7eb;">${inner}</div>`;
  const at = followHtml.indexOf('<div data-romva-footer="1"');
  return at >= 0 ? `${followHtml.slice(0, at)}${block}\n${followHtml.slice(at)}` : `${followHtml}\n${block}`;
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
 *
 * Run all + Apply by HTML email (2026-12-21): the AI makes the job's HTML and it is not made yet (or old): with
 * `makeHtml`, the AI is asked first (betaU's window takes it by itself) and true is returned: the email goes when the
 * HTML is done (proposal.service.ts afterHtml).
 */
export async function applyAfterRunAll(jobUserId: string, mailboxId: string, { makeHtml = false }: { makeHtml?: boolean } = {}): Promise<boolean> {
  const owner = await prisma.upworkJobUser.findUnique({ where: { id: jobUserId }, select: { userId: true } });
  if (!owner) return false;
  const link = await findOwned({ id: owner.userId, upwork: 'user' }, jobUserId).catch(() => null);
  if (!link) return false;
  const view = await emailView(link, link.userId, null).catch(() => null);
  if (!view?.to.length) return false;
  if (makeHtml && view.problems.some((problem) => problem === NO_HTML || problem === OLD_HTML)) {
    try {
      await startHtml(link, {}, true);
      return true;
    } catch (error) {
      logger.warn({ err: error, jobUserId }, 'Run all + Apply by HTML email: the HTML could not be started');
      return false;
    }
  }
  await sendNow(link, mailboxId, null).catch((error: unknown) =>
    logger.warn({ err: error, jobUserId }, 'Run all + Apply by email: not sent'),
  );
  return false;
}
