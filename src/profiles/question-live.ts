/**
 * Live updates for betaR (QUESTION-GROUPS-PLAN phase 2): every betaR connected with a Profile's
 * token holds one stream (Server-Sent Events) open here, and is told at once when something it
 * keeps a copy of changed:
 *
 *   questions  the Profile's question list (an answer, ✓, Move, Merge, Generate, a new question)
 *   defaults   the Profile's shared answers document (the Job sites tab's Auto-submit / Dry run / Off)
 *   generate   a Generate part waits for a betaR's AI tab
 *
 * A signal carries only what changed, never the data: betaR then asks the normal routes (the
 * question list's version first). The version check stays the sure part; a missed signal is caught
 * by betaR's check when it connects again and every hour. In memory: one server process.
 */
import type { Response } from 'express';

export type QuestionSignal = 'questions' | 'defaults' | 'generate';

interface Listener {
  profileId: string;
  send: (signals: QuestionSignal[]) => void;
}

const listeners = new Set<Listener>();

export function listenerCount(profileId?: string): number {
  if (!profileId) return listeners.size;
  let count = 0;
  for (const listener of listeners) if (listener.profileId === profileId) count += 1;
  return count;
}

function deliver(profileId: string | null, signals: QuestionSignal[]) {
  for (const listener of listeners) {
    if (profileId && listener.profileId !== profileId) continue;
    try {
      listener.send(signals);
    } catch {
      // A stream that went away mid-write: its close handler removes it.
    }
  }
}

/**
 * Signals are gathered for a moment, so a Generate that writes 40 answers, or Study pages from
 * many computers, make one signal for each betaR rather than hundreds.
 */
export const GATHER_MS = 1500;
const waiting = new Map<string, Set<QuestionSignal>>();
let timer: NodeJS.Timeout | null = null;
const EVERYONE = '*';

function flush() {
  timer = null;
  const all = [...waiting.entries()];
  waiting.clear();
  const everyone = all.find(([key]) => key === EVERYONE)?.[1];
  for (const [key, signals] of all) {
    if (key === EVERYONE) continue;
    // A Profile already told by the "everyone" signal gets only what that one does not carry.
    const own = [...signals].filter((signal) => !everyone?.has(signal));
    if (own.length) deliver(key, own);
  }
  if (everyone?.size) deliver(null, [...everyone]);
}

/** Tells one Profile's betaRs (or everyone's: null — a Move or Merge changes every Profile's list). */
export function publish(profileId: string | null, signal: QuestionSignal): void {
  if (listeners.size === 0) return;
  const key = profileId ?? EVERYONE;
  (waiting.get(key) ?? waiting.set(key, new Set()).get(key)!).add(signal);
  if (!timer) {
    timer = setTimeout(flush, GATHER_MS);
    timer.unref?.();
  }
}

/**
 * A new question from Study changes every Profile's list (a new wording of an answered group, a new
 * Technical question): told at most once a minute, as many computers study pages at the same time.
 */
export const STUDY_EVERY_MS = 60_000;
let studyAt = 0;
let studyTimer: NodeJS.Timeout | null = null;
export function publishNewQuestions(): void {
  if (listeners.size === 0 || studyTimer) return;
  const wait = Math.max(0, studyAt + STUDY_EVERY_MS - Date.now());
  if (!wait) {
    studyAt = Date.now();
    publish(null, 'questions');
    return;
  }
  studyTimer = setTimeout(() => {
    studyTimer = null;
    studyAt = Date.now();
    publish(null, 'questions');
  }, wait);
  studyTimer.unref?.();
}

/** Sends what waits now (the tests). */
export function flushNow(): void {
  if (timer) clearTimeout(timer);
  flush();
}

/** Forgets the Study throttle (the tests). */
export function resetForTests(): void {
  if (studyTimer) clearTimeout(studyTimer);
  studyTimer = null;
  studyAt = 0;
  if (timer) clearTimeout(timer);
  timer = null;
  waiting.clear();
}

/** Keeps Caddy from closing a quiet connection; betaR also counts it as "still connected". */
export const PING_MS = 25_000;

/**
 * Turns an HTTP answer into one betaR's live stream: `event: questions` with
 * `{ signals: [...] }`, and a comment as a ping.
 */
export function openStream(res: Response, profileId: string): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  res.write('retry: 5000\n\n');
  res.write(': connected\n\n');
  const listener: Listener = {
    profileId,
    send: (signals) => {
      res.write(`event: questions\ndata: ${JSON.stringify({ signals })}\n\n`);
    },
  };
  listeners.add(listener);
  const ping = setInterval(() => res.write(': ping\n\n'), PING_MS);
  ping.unref?.();
  res.on('close', () => {
    clearInterval(ping);
    listeners.delete(listener);
  });
}
