/**
 * The server reads the Inbox of each app-password mailbox by IMAP (PLAN.md §9, 2026-12-21): replies, unsubscribes
 * and "address not found" emails for `mail-replies.ts`. Same app password as for sending; the Inbox is opened
 * read-only (EXAMINE), so nothing is marked read; a mail system's "not delivered" or "delayed" email then goes to
 * Trash (`trashNotFound`, 2026-12-28). Only emails from someone romva emailed, that answer an email romva sent
 * (2026-12-29: the client wrote from another address), or from a mail system, are read past their headers.
 *
 * Outlook and Google sign-in mailboxes were given "send only" permission (Mail.Send, gmail.send): the server can't
 * read them, betaM does when they are signed in in its browser.
 */
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { decryptSecret } from '../crypto/secret-box.js';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { trashNotFound } from './mail-folders.js';
import { emailedBy, fromMailSystem, noteInbox, sentIds, type InboxItem } from './mail-replies.js';

const IMAP_HOSTS: Record<string, string> = {
  gmail: 'imap.gmail.com',
  yahoo: 'imap.mail.yahoo.com',
  icloud: 'imap.mail.me.com',
  zoho: 'imap.zoho.com',
  murena: 'mail.ecloud.global',
};

/** The IMAP server of an app-password mailbox: the service's own, else its SMTP host's "imap." twin. */
export function imapHostOf(box: { provider: string; smtpHost: string | null }): string | null {
  if (IMAP_HOSTS[box.provider]) return IMAP_HOSTS[box.provider]!;
  const host = box.smtpHost?.trim().toLowerCase();
  if (!host) return null;
  return host.startsWith('smtp.') ? `imap.${host.slice(5)}` : host;
}

export interface ImapLogin {
  host: string;
  user: string;
  pass: string;
}

/** Where the last read stopped: the last UID, in this UIDVALIDITY (null: never read). */
export interface ImapPlace {
  uid: number | null;
  validity: string | null;
}

/** An email of the Inbox, as read. */
export interface ImapMail {
  uid: number;
  messageId: string | null;
  fromEmail: string;
  fromName: string | null;
  subject: string;
  at: Date | null;
  /** Its text (null: not read past the envelope). */
  text: string | null;
  /** The Message-IDs it answers (In-Reply-To, References). */
  refs?: string[];
  /** Its headers say a machine wrote it. */
  auto?: boolean;
}

/** A machine's email, by its headers (RFC 3834 and the older ways to say it). */
export function isAutoSource(source: Buffer): boolean {
  const head = source.toString('latin1').split(/\r?\n\r?\n/, 1)[0] ?? '';
  return /^auto-submitted:\s*(?!no\b)\S|^x-auto-?(reply|respond):|^precedence:\s*(auto_reply|bulk|junk)\b/im.test(head);
}

/** The words of an email's source; of a bounce, its report too ("Final-Recipient: rfc822; x@y.com", "Action: failed"). */
export async function wordsOfSource(source: Buffer): Promise<string> {
  const parsed = await simpleParser(source).catch(() => null);
  const report = (source.toString('utf8').match(/^(?:(?:final|original)-recipient|action):.+$/gim) ?? []).join('\n');
  return `${parsed?.text ?? ''}\n${report}`.trim();
}

const BOUNCE_HINT = /undeliver|delivery status|delivery fail|failure notice|returned mail|address not found|not delivered/i;
const DAY = 86_400_000;

/** How the Inbox is read (tests swap it, so they never reach a real server). */
export const imapCalls = {
  /**
   * The Inbox's emails after `place` (first time: the last `days`), at most `max`; `wanted` says which are read past
   * their headers (the start of the email, 64 KB at most).
   */
  read: async (login: ImapLogin, place: ImapPlace, wanted: (mail: Omit<ImapMail, 'text' | 'uid'>) => boolean, { days = 3, max = 200 } = {}): Promise<{ place: ImapPlace; mails: ImapMail[] }> => {
    const client = new ImapFlow({ host: login.host, port: 993, secure: true, auth: { user: login.user, pass: login.pass }, logger: false, socketTimeout: 60_000 });
    // A connection that drops emits 'error': without a listener it would stop the whole server.
    client.on('error', (error: unknown) => logger.debug({ err: error, host: login.host }, 'An inbox connection dropped'));
    await client.connect();
    try {
      const lock = await client.getMailboxLock('INBOX', { readOnly: true });
      try {
        const box = client.mailbox;
        const validity = box ? String(box.uidValidity) : '';
        const same = place.validity === validity && place.uid != null;
        const found = (await client.search(same ? { uid: `${place.uid! + 1}:*` } : { since: new Date(Date.now() - days * DAY) }, { uid: true })) || [];
        // "N:*" always answers the newest email, even when it is older than N.
        const uids = found.filter((uid) => !same || uid > place.uid!).sort((a, b) => a - b).slice(-max);
        let last = same ? place.uid! : Math.max(0, (box ? box.uidNext : 1) - 1);
        const mails: ImapMail[] = [];
        if (!uids.length) return { place: { uid: last, validity }, mails };
        const heads = await client.fetchAll(uids, { uid: true, envelope: true, internalDate: true, headers: ['in-reply-to', 'references'] }, { uid: true });
        for (const head of heads) {
          last = Math.max(last, head.uid);
          const from = head.envelope?.from?.[0];
          const mail = {
            messageId: head.envelope?.messageId ?? null,
            fromEmail: (from?.address ?? '').toLowerCase(),
            fromName: from?.name || null,
            subject: head.envelope?.subject ?? '',
            at: head.envelope?.date ?? (head.internalDate instanceof Date ? head.internalDate : null),
            refs: [...new Set(head.headers?.toString('latin1').match(/<[^<>\s]+@[^<>\s]+>/g) ?? [])],
          };
          if (!mail.fromEmail || !wanted(mail)) {
            mails.push({ ...mail, uid: head.uid, text: null });
            continue;
          }
          const body = await client.fetchOne(String(head.uid), { source: { maxLength: 64_000 } }, { uid: true });
          const source = body && body.source ? body.source : Buffer.alloc(0);
          mails.push({ ...mail, uid: head.uid, text: await wordsOfSource(source), auto: isAutoSource(source) });
        }
        return { place: { uid: last, validity }, mails };
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => client.close());
    }
  },
};

/** Mailboxes whose "not delivered" emails are in Trash since the server started: the ones from before are moved once too. */
const tidied = new Set<string>();

/** The mailbox's "not delivered" emails to Trash (those read up to `place`). Not possible now: tried again at the next read. */
async function tidy(box: { id: string; userId: string }, place: ImapPlace, newNotice: boolean): Promise<void> {
  if (tidied.has(box.id) && !newNotice) return;
  tidied.delete(box.id);
  try {
    const moved = await trashNotFound(box.userId, box.id, place);
    tidied.add(box.id);
    if (moved) logger.info({ mailboxId: box.id, moved }, 'Not delivered emails moved to Trash');
  } catch (error) {
    logger.warn({ err: error, mailboxId: box.id }, 'Not delivered emails stayed in the Inbox');
  }
}

const itemsOf = (box: { id: string; address: string }, place: ImapPlace, mails: ImapMail[]): InboxItem[] =>
  mails
    .filter((mail) => mail.text != null)
    .map((mail) => ({
      mailbox: box.address,
      key: mail.messageId?.trim() || `imap:${box.id}:${place.validity}:${mail.uid}`,
      fromEmail: mail.fromEmail,
      fromName: mail.fromName,
      subject: mail.subject,
      snippet: mail.text ?? '',
      at: mail.at,
      refs: mail.refs,
      auto: mail.auto,
    }));

type Emailed = Awaited<ReturnType<typeof emailedBy>>;

/** Mailboxes looked through once since the server started for answers from another address. */
const caughtUp = new Set<string>();

/**
 * Answers from another address were passed over until 2026-12-29: the last 14 days' are read once more. One romva
 * has already (also one the user removed from the chat) is left alone.
 */
async function catchUp(box: { id: string; userId: string; address: string }, login: ImapLogin, emailed: Emailed, ids: Set<string>): Promise<void> {
  if (caughtUp.has(box.id)) return;
  caughtUp.add(box.id);
  try {
    const missed = (mail: Pick<ImapMail, 'fromEmail' | 'refs'>) => !emailed.has(mail.fromEmail) && Boolean(mail.refs?.some((id) => ids.has(id)));
    const { place, mails } = await imapCalls.read(login, { uid: null, validity: null }, missed, { days: 14, max: 1000 });
    const items = itemsOf(box, place, mails.filter(missed));
    if (!items.length) return;
    const have = await prisma.upworkReplyMessage.findMany({ where: { key: { in: items.map((item) => item.key) }, jobUser: { userId: box.userId } }, select: { key: true } });
    await noteInbox(box.userId, items.filter((item) => !have.some((row) => row.key === item.key)), 'imap');
  } catch (error) {
    logger.warn({ err: error, mailboxId: box.id }, 'Earlier answers from other addresses were not read');
  }
}

/** One mailbox read: its new emails handed to mail-replies.ts, its place kept, or why it could not be read. */
async function readOne(box: Awaited<ReturnType<typeof prisma.upworkMailbox.findMany>>[number], emailed: Emailed): Promise<void> {
  const host = imapHostOf(box);
  if (!host) {
    await prisma.upworkMailbox.update({ where: { id: box.id }, data: { inboxCheckedAt: new Date(), inboxError: 'romva does not know this mail server’s IMAP address.' } });
    return;
  }
  try {
    const login: ImapLogin = { host, user: box.address, pass: decryptSecret(box.secret) ?? '' };
    const ids = sentIds(emailed);
    const { place, mails } = await imapCalls.read(
      login,
      { uid: box.inboxUid, validity: box.inboxUidValidity },
      (mail) => emailed.has(mail.fromEmail) || Boolean(mail.refs?.some((id) => ids.has(id))) || fromMailSystem(mail.fromEmail, mail.fromName) || BOUNCE_HINT.test(mail.subject),
    );
    const items = itemsOf(box, place, mails);
    if (items.length) await noteInbox(box.userId, items, 'imap');
    await prisma.upworkMailbox.update({ where: { id: box.id }, data: { inboxUid: place.uid, inboxUidValidity: place.validity, inboxCheckedAt: new Date(), inboxError: null } });
    await tidy(box, place, items.some((item) => fromMailSystem(item.fromEmail, item.fromName)));
    await catchUp(box, login, emailed, ids);
  } catch (error) {
    const why = error instanceof Error ? error.message : 'IMAP did not answer.';
    const plain = /auth|login|credential|password/i.test(why) ? `The Inbox could not be opened with the app password (${why}).` : `The Inbox could not be read: ${why}`;
    await prisma.upworkMailbox.update({ where: { id: box.id }, data: { inboxCheckedAt: new Date(), inboxError: plain.slice(0, 300) } });
  }
}

let reading = false;

/** Every app-password mailbox whose user emailed someone lately. A mailbox that failed waits an hour. */
export async function readInboxes(now = new Date()): Promise<number> {
  if (reading) return 0;
  reading = true;
  let read = 0;
  try {
    const boxes = await prisma.upworkMailbox.findMany({ where: { kind: 'smtp' }, orderBy: { inboxCheckedAt: { sort: 'asc', nulls: 'first' } }, take: 200 });
    const byUser = new Map<string, Emailed>();
    for (const box of boxes) {
      if (box.inboxError && box.inboxCheckedAt && now.getTime() - box.inboxCheckedAt.getTime() < 3_600_000) continue;
      if (!byUser.has(box.userId)) byUser.set(box.userId, await emailedBy(box.userId, now));
      const emailed = byUser.get(box.userId)!;
      if (!emailed.size) continue;
      await readOne(box, emailed);
      read += 1;
    }
  } catch (error) {
    logger.warn({ err: error }, 'Inboxes were not read');
  } finally {
    reading = false;
  }
  return read;
}

/** In the background from the server's start: every 5 minutes. */
export function startInboxReader(): void {
  const timer = setInterval(() => void readInboxes(), 5 * 60_000);
  timer.unref();
}
