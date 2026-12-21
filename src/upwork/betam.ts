/**
 * betaM's browsers (PLAN.md §8B, 2026-12-21). One user may have many mail accounts in several browsers (Chrome
 * profiles or PCs), each with its own betaM. Every 5 minutes each betaM reports the mail signed in in its browser
 * and asks for due emails. romva:
 *
 *   - adds every reported address as a "signed in in the browser" mailbox, and shows where it is connected;
 *   - hands an email only to a betaM whose browser has its From address connected, so no betaM takes an email it
 *     cannot send;
 *   - lets a browser mailbox wait for its gap (PLAN.md §7) while some betaM has reported it lately.
 */
import { prisma } from '../prisma.js';
import { browserAddable, listMailboxes, type MailboxView } from './upwork-mailboxes.js';
import { BROWSER_PROVIDERS, expireMailTasks, takeMailTask, type BrowserProvider, type MailTaskForBetaU } from './upwork-mail-tasks.js';
import { ConflictError } from '../http/errors.js';

/** A report older than this is not "connected now" (betaM reports every 5 minutes; two missed reports). */
export const CONNECTED_MS = 12 * 60_000;

export interface ConnectedMail {
  provider: BrowserProvider;
  address: string;
}

const clean = (list: unknown): ConnectedMail[] => {
  const seen = new Set<string>();
  const out: ConnectedMail[] = [];
  for (const one of Array.isArray(list) ? list : []) {
    const provider = String((one as ConnectedMail)?.provider ?? '') as BrowserProvider;
    const address = String((one as ConnectedMail)?.address ?? '').trim().toLowerCase();
    if (!(BROWSER_PROVIDERS as readonly string[]).includes(provider) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) continue;
    if (seen.has(`${provider}:${address}`)) continue;
    seen.add(`${provider}:${address}`);
    out.push({ provider, address });
  }
  return out.slice(0, 50);
};

/** The user's browsers that reported lately: their names and the mail connected in each. */
export async function connectedBrowsers(userId: string, now = Date.now()): Promise<Array<{ betamId: string; name: string; seenAt: Date; mailboxes: ConnectedMail[] }>> {
  const rows = await prisma.upworkBetamBrowser.findMany({ where: { userId, seenAt: { gt: new Date(now - CONNECTED_MS) } }, orderBy: { seenAt: 'desc' } });
  return rows.map((row) => ({ betamId: row.betamId, name: row.name, seenAt: row.seenAt, mailboxes: clean(row.mailboxes) }));
}

/** Where an address is connected now: the browsers' names and when they reported. */
export async function connectedIn(userId: string): Promise<Map<string, Array<{ name: string; seenAt: string }>>> {
  const map = new Map<string, Array<{ name: string; seenAt: string }>>();
  for (const browser of await connectedBrowsers(userId)) {
    for (const box of browser.mailboxes) {
      const list = map.get(box.address) ?? [];
      list.push({ name: browser.name, seenAt: browser.seenAt.toISOString() });
      map.set(box.address, list);
    }
  }
  return map;
}

/** Some betaM reported this address connected lately (its emails may wait for the gap). */
export async function mailboxConnected(userId: string, address: string): Promise<boolean> {
  return (await connectedIn(userId)).has(address.trim().toLowerCase());
}

/**
 * betaM's 5-minute report: this browser's name and the mail signed in there. Each address becomes a browser mailbox
 * (when it is not one yet). Answers the user's browser mailboxes, each with where it is connected now.
 */
export async function reportBrowser(
  userId: string,
  input: { betamId: string; name: string; version?: string | null; mailboxes: unknown },
): Promise<{ mailboxes: MailboxView[] }> {
  const mailboxes = clean(input.mailboxes);
  const name = input.name.trim().slice(0, 80) || 'Chrome';
  await prisma.upworkBetamBrowser.upsert({
    where: { userId_betamId: { userId, betamId: input.betamId } },
    create: { userId, betamId: input.betamId, name, version: input.version ?? null, mailboxes: mailboxes as object[] },
    update: { name, version: input.version ?? null, mailboxes: mailboxes as object[], seenAt: new Date() },
  });
  // Not one the user removed on romva, nor one they have with a password (user, 2026-12-21: prefer the password).
  const addable = mailboxes.length ? await browserAddable(userId, mailboxes.map((box) => box.address)) : new Set<string>();
  const added = mailboxes.filter((box) => addable.has(box.address));
  if (added.length) {
    const any = await prisma.upworkMailbox.count({ where: { userId } });
    for (const [index, box] of added.entries()) {
      await prisma.upworkMailbox.upsert({
        where: { userId_kind_address: { userId, kind: 'browser', address: box.address } },
        create: { userId, kind: 'browser', address: box.address, provider: box.provider, secret: '', isDefault: any === 0 && index === 0, warmupFrom: new Date() },
        update: { provider: box.provider },
      });
    }
  }
  // All of them (2026-12-21): betaM shows an address romva sends with its password as such.
  return { mailboxes: await listMailboxes(userId) };
}

/**
 * betaM asks for the next due email: only one whose From address is connected in its browser (by its last report),
 * taken once. Null: none, or this browser has not reported yet.
 */
export async function nextForBrowser(userId: string, betamId: string): Promise<MailTaskForBetaU | null> {
  const row = await prisma.upworkBetamBrowser.findUnique({ where: { userId_betamId: { userId, betamId } } });
  if (!row) return null;
  await prisma.upworkBetamBrowser.update({ where: { id: row.id }, data: { seenAt: new Date() } });
  const addresses = clean(row.mailboxes).map((box) => box.address);
  if (!addresses.length) return null;
  await expireMailTasks(userId);
  const waiting = await prisma.upworkMailTask.findMany({
    where: { userId, status: 'waiting', fromAddress: { in: addresses } },
    orderBy: { createdAt: 'asc' },
    take: 5,
    select: { id: true },
  });
  for (const { id } of waiting) {
    try {
      return (await takeMailTask(userId, id)) as MailTaskForBetaU;
    } catch (error) {
      // Taken by another betaM (or betaU) in the meantime: the next one.
      if (!(error instanceof ConflictError)) throw error;
    }
  }
  return null;
}
