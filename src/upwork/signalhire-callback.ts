/**
 * SignalHire's answers (`contact-sources.ts`: `signalhirePerson`). It collects a
 * person's contacts on its side and POSTs them to a callback address of ours,
 * with no way to sign the call: each search gets its own random address, which
 * only that one search waits on, and nothing else is ever read from it.
 *
 *   POST /api/upwork/signalhire/answer/:token   SignalHire's answer (no sign-in); 200 at once
 */
import { randomBytes } from 'node:crypto';
import express, { Router } from 'express';
import { env } from '../env.js';
import { logger } from '../logger.js';

interface Waiter {
  resolve: (rows: unknown) => void;
  timer: NodeJS.Timeout;
}

const waiting = new Map<string, Waiter>();

/**
 * Where SignalHire can reach this server: PUBLIC_URL, else the first https
 * CORS_ORIGIN (https://www.romva.space). Null on a local server. An object so
 * the tests can set it.
 */
export const signalhireAddress = {
  base: (): string | null => {
    const url = env.PUBLIC_URL ?? env.corsOrigins.find((origin) => origin.startsWith('https://')) ?? null;
    return url ? url.replace(/\/+$/, '') : null;
  },
};

/**
 * A callback address for one search, and its answer: what SignalHire sent, or
 * undefined after `maxMs`. `done()` stops waiting (always call it). Null: this
 * server has no public address.
 */
export function signalhireHook(maxMs: number): { url: string; answer: Promise<unknown>; done: () => void } | null {
  const base = signalhireAddress.base();
  if (!base) return null;
  const token = randomBytes(24).toString('hex');
  const answer = new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(token);
      resolve(undefined);
    }, maxMs);
    timer.unref?.();
    waiting.set(token, { resolve, timer });
  });
  const done = () => {
    const waiter = waiting.get(token);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    waiting.delete(token);
    waiter.resolve(undefined);
  };
  return { url: `${base}/api/upwork/signalhire/answer/${token}`, answer, done };
}

/** Hands SignalHire's answer to the search waiting on this token. False: nobody waits (late, or unknown). */
export function deliverSignalhire(token: string, rows: unknown): boolean {
  const waiter = waiting.get(token);
  if (!waiter) return false;
  clearTimeout(waiter.timer);
  waiting.delete(token);
  waiter.resolve(rows);
  return true;
}

export const signalhireRouter: Router = Router();

// JSON is read by the app already; sent as another type, it is read here.
signalhireRouter.post('/answer/:token', express.text({ type: () => true, limit: '5mb' }), (req, res) => {
  const token = String(req.params['token'] ?? '');
  let rows: unknown = req.body;
  if (typeof rows === 'string') {
    try {
      rows = JSON.parse(rows);
    } catch {
      rows = null;
    }
  }
  // SignalHire wants a 200 within 10 s, whatever we make of it.
  const taken = /^[0-9a-f]{48}$/.test(token) && deliverSignalhire(token, rows);
  if (!taken) logger.info({ requestId: req.get('Request-Id') ?? null }, 'SignalHire: an answer nobody waits for (late or unknown)');
  res.status(200).json({ ok: true });
});
