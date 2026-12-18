/**
 * The `state` carried through Microsoft's sign-in: which Profile is being
 * connected, by whom, and where to send the browser afterwards. Signed (HMAC
 * with a key derived from JWT_ACCESS_SECRET) and good for 15 minutes, so the
 * callback needs no session and a forged or replayed-late state is refused.
 */
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../env.js';

export interface OAuthState {
  /** `profile` (a Profile's Outlook, read by the server) or `upwork` (an Upwork user's mailbox to send from). */
  kind?: 'profile' | 'upwork';
  profileId: string;
  userId: string;
  origin: string;
  returnPath: string;
}

const TTL_MS = 15 * 60 * 1000;
let key: Buffer | null = null;

function stateKey(): Buffer {
  key ??= Buffer.from(hkdfSync('sha256', Buffer.from(env.JWT_ACCESS_SECRET, 'utf8'), 'romva-mail', 'oauth-state', 32));
  return key;
}

function sign(payload: string): string {
  return createHmac('sha256', stateKey()).update(payload).digest('base64url');
}

export function signState(state: OAuthState): string {
  const payload = Buffer.from(
    JSON.stringify({ ...state, exp: Date.now() + TTL_MS, n: randomBytes(8).toString('hex') }),
    'utf8',
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function verifyState(value: string): OAuthState | null {
  const [payload, signature] = value.split('.');
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as OAuthState & { exp: number };
    if (typeof data.exp !== 'number' || data.exp < Date.now()) return null;
    return {
      kind: data.kind === 'upwork' ? 'upwork' : 'profile',
      profileId: data.profileId,
      userId: data.userId,
      origin: data.origin,
      returnPath: data.returnPath,
    };
  } catch {
    return null;
  }
}
