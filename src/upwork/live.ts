/**
 * Upwork jobs, live (plan 1.6): when betaU saves a job, or a job is trashed,
 * put back or deleted, every open Jobs page that may see it is told at once,
 * like Vollna. The page (website or Qt app) never reloads: it reads the rows
 * through the normal jobs routes, so who sees what stays decided there.
 *
 * A signal carries only the job's id (the user's own job id in the API), whose
 * job it is and what happened. It goes to that user's pages and to the Upwork
 * Admins' pages, nobody else. Signals live in memory: one server process.
 */
import type { Response } from 'express';

export type LiveKind = 'new' | 'updated' | 'trashed' | 'restored' | 'deleted';

export interface LiveEvent {
  kind: LiveKind;
  /** The job's id in the API (the user's own copy). */
  id: string;
  /** Whose job it is. */
  userId: string;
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
