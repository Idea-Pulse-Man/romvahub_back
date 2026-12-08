/**
 * An AI platform or an API key that could not be used, for the user's Telegram
 * (`telegram/upwork-alerts.ts` sets the hooks): "signout gemini", "limited
 * chatgpt", "verify human claude", "key failed hunter", "no credits prospeo",
 * "not working grok", "key cap openai · 200 runs (December)" (a key's monthly cap:
 * its methods use the window until the month ends). Each problem is sent once; it is cleared when that AI or
 * key works again (`reportWorks`), so the next failure is sent again.
 *
 * `name` is the AI ("gemini") or the contact service ("hunter"). A problem is
 * never a reason to fail the search more: the hooks' errors are swallowed.
 */
import { logger } from '../logger.js';
import { AiError, AiKeyError } from '../ai/web-search/index.js';

export type Problem = 'signout' | 'limited' | 'verify human' | 'key failed' | 'no credits' | 'not working' | 'key cap';

export const problemHooks: {
  failed?: (userId: string, problem: Problem, name: string) => Promise<void>;
  works?: (userId: string, name: string) => Promise<void>;
} = {};

const quiet = (what: string) => (error: unknown) =>
  logger.warn({ why: error instanceof Error ? error.message : String(error) }, `Upwork: ${what}`);

export function reportProblem(userId: string, problem: Problem, name: string): Promise<void> {
  return (problemHooks.failed?.(userId, problem, name) ?? Promise.resolve()).catch(quiet('a problem alert was not sent'));
}

export function reportWorks(userId: string, name: string): Promise<void> {
  return (problemHooks.works?.(userId, name) ?? Promise.resolve()).catch(quiet('a problem was not cleared'));
}

/** An AI's API failure: its kind. Null: not the key's or the AI's fault worth an alert (a bad answer…). */
export function problemOfAiError(error: unknown): Problem | null {
  if (error instanceof AiKeyError) return error.kind === 'credits' ? 'no credits' : error.kind === 'limited' ? 'limited' : 'key failed';
  if (error instanceof AiError && error.limited) return 'limited';
  return null;
}

/** Why betaU's AI window could not answer (its own words), as a problem. */
export function problemOfReason(reason: string): Problem {
  if (/not signed in|signed out|sign in|log in|logged out/i.test(reason)) return 'signout';
  if (/verify you are|human|captcha|just a moment/i.test(reason)) return 'verify human';
  if (/limit|too many|try again later|busy|usage cap|quota/i.test(reason)) return 'limited';
  return 'not working';
}

/** A contact service's failure (its message from `contact-sources.ts`), when it is the key's. */
export function problemOfService(message: string): Problem {
  if (/no credits|credits left|insufficient/i.test(message)) return 'no credits';
  if (/too many requests|limit\b.*used up/i.test(message)) return 'limited';
  return 'key failed';
}
