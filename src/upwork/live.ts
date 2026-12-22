/**
 * Upwork jobs, live (plan 1.6): when betaU saves a job, or a job is trashed,
 * put back or deleted, every open Jobs page that may see it is told at once,
 * like Vollna. The page (website or Qt app) never reloads: it reads the rows
 * through the normal jobs routes, so who sees what stays decided there.
 *
 * A signal carries only the job's id (the user's own job id in the API), whose
 * job it is and what happened. It goes to that user's pages and to the Upwork
 * Admins' pages, nobody else. Signals live in memory: one server process.
 *
 * The job is shared (2026-12-21): a change to the card is told to every user
 * who has the job (`jobsChanged`), each about their own copy, with who changed
 * it, except restricted users (`activity.ts`), who hear only their own changes.
 * The status is each user's own (2026-12-21, the user: "a bid is not same b
 * bided"): only its user hears it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Response } from 'express';
import type { UpworkJobStatus } from '../generated/prisma/client.js';
import { prisma, upworkJobWrites } from '../prisma.js';

export type LiveKind = 'new' | 'updated' | 'trashed' | 'restored' | 'deleted';

export interface LiveEvent {
  kind: LiveKind;
  /** The job's id in the API (the user's own copy). */
  id: string;
  /** Whose job it is. */
  userId: string;
  /** Who changed the job (a user id), when a user did; left out when romva did (a search ending…). */
  by?: string;
  /** Their name, for "Updated by …". */
  byName?: string;
}

/** The user whose request is changing jobs right now (the Upwork routes set it): a signal says who it was. */
export const changer = new AsyncLocalStorage<string>();

/** How long changes to shared jobs are gathered: a transaction ends first, and many writes make one signal. */
export const SHARED_WAIT_MS = 400;

const pending = new Map<string, string | undefined>();
let timer: NodeJS.Timeout | null = null;

/**
 * Shared jobs changed (the card, or the status): every user who has one of them hears it about their own copy
 * (2026-12-21: "each job status changed, just ping all users have this job").
 */
export function jobsChanged(jobIds: string[], by: string | undefined = changer.getStore()): void {
  for (const id of jobIds) pending.set(id, by ?? pending.get(id));
  if (timer || pending.size === 0) return;
  timer = setTimeout(() => {
    timer = null;
    void flushShared();
  }, SHARED_WAIT_MS);
  timer.unref?.();
}

/** Sends what `jobsChanged` gathered (at once, for tests). */
export async function flushShared(): Promise<void> {
  if (pending.size === 0) return;
  const batch = new Map(pending);
  pending.clear();
  if (listeners.size === 0) return;
  try {
    const found = await prisma.upworkJobUser.findMany({
      where: { jobId: { in: [...batch.keys()] } },
      select: { id: true, userId: true, jobId: true, user: { select: { upworkRestricted: true } } },
    });
    // A restricted user's lists do not light up for other users' changes (2026-12-21: "not auto-updated").
    const links = found.filter((link) => !link.user.upworkRestricted || batch.get(link.jobId) === link.userId);
    const who = [...new Set([...batch.values()].filter((id): id is string => Boolean(id)))];
    const users = who.length
      ? await prisma.user.findMany({ where: { id: { in: who } }, select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } })
      : [];
    const names = new Map(users.map((u) => [u.id, [u.profile?.firstName, u.profile?.lastName].filter(Boolean).join(' ') || u.email]));
    publish(
      links.map((link) => {
        const by = batch.get(link.jobId);
        return { kind: 'updated' as const, id: link.id, userId: link.userId, ...(by ? { by, byName: names.get(by) ?? '' } : {}) };
      }),
    );
  } catch {
    // The list's once-a-minute check is the backup.
  }
}

upworkJobWrites.changed = (jobIds) => jobsChanged(jobIds);

/**
 * One user's status of a job (each user's own since 2026-12-21: "a bid is not same b bided"); only they hear it.
 * `unless`: a copy already at one of these statuses is left as it is.
 */
export async function setStatus(jobUserId: string, status: UpworkJobStatus, unless: UpworkJobStatus[] = []): Promise<void> {
  const link = await prisma.upworkJobUser.findUnique({ where: { id: jobUserId }, select: { userId: true, status: true } });
  if (!link || link.status === status || unless.includes(link.status)) return;
  await prisma.upworkJobUser.update({ where: { id: jobUserId }, data: { status } });
  publish([{ kind: 'updated', id: jobUserId, userId: link.userId }]);
}

interface Listener {
  userId: string;
  /** An Upwork Admin sees everyone's jobs, so everyone's signals. */
  admin: boolean;
  send: (events: LiveEvent[]) => void;
}

const listeners = new Set<Listener>();

/** Adds a page; returns the function that removes it. */
export function listen(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function listenerCount(): number {
  return listeners.size;
}

/** Sends each page the signals it may see (its user's jobs; an Upwork Admin: all). */
export function publish(events: LiveEvent[]): void {
  if (events.length === 0 || listeners.size === 0) return;
  for (const listener of listeners) {
    const own = listener.admin ? events : events.filter((event) => event.userId === listener.userId);
    if (own.length === 0) continue;
    try {
      listener.send(own);
    } catch {
      // A page that went away mid-write: its close handler removes it.
    }
  }
}

/** Keeps Caddy (and other proxies) from closing a quiet connection. */
export const PING_MS = 25_000;

/**
 * Turns an HTTP answer into the live stream for one page (Server-Sent Events):
 * `event: jobs` with `{ events: [...] }` for each change, a comment as a ping.
 */
export function openStream(res: Response, who: { userId: string; admin: boolean }): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  // nginx-style proxies: do not hold the stream back.
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  // The browser waits this long before connecting again by itself.
  res.write('retry: 5000\n\n');
  res.write(': connected\n\n');

  const stop = listen({
    ...who,
    send: (events) => {
      res.write(`event: jobs\ndata: ${JSON.stringify({ events })}\n\n`);
    },
  });
  const ping = setInterval(() => res.write(': ping\n\n'), PING_MS);
  ping.unref?.();
  res.on('close', () => {
    clearInterval(ping);
    stop();
  });
}
