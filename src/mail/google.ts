/**
 * Gmail through Google's sign-in (2026-12-19): an Upwork user's Gmail mailbox to send proposal emails from, with
 * no app password and no 2-Step Verification. OAuth 2.0 authorization code (a web app with a client secret), the
 * `gmail.send` permission only, and the Gmail API's messages.send with the whole email (MIME, built by nodemailer).
 * Plain `fetch`, no SDK.
 *
 * The Google app (OAuth client) is saved once for the whole site (My profile → Mail, admins) or in the environment.
 * Its consent screen must list the gmail.send scope; while the app is "Testing", Google ends each sign-in after
 * 7 days and only its test users can sign in, so it should be "In production".
 */
import { decryptSecret, encryptSecret } from '../crypto/secret-box.js';
import { env } from '../env.js';
import { BadGatewayError } from '../http/errors.js';
import { prisma } from '../prisma.js';

const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const USERINFO = 'https://openidconnect.googleapis.com/v1/userinfo';
const SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

/** Who signed in (email, name) and sending mail, nothing else. */
export const GMAIL_SEND_SCOPES = 'openid email profile https://www.googleapis.com/auth/gmail.send';

export interface GoogleApp {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface GoogleTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}

/** The refresh token no longer works (revoked, expired, password changed): sign in again. */
export class GoogleSignInExpiredError extends Error {}

/** Where Google sends the browser back: GOOGLE_REDIRECT_URI, else /api/mail/google/callback on the Outlook one's site. */
export const googleRedirectUri = (): string => env.GOOGLE_REDIRECT_URI?.trim() || new URL('/api/mail/google/callback', env.MICROSOFT_REDIRECT_URI).toString();

// ------------------------------------------------------------------ the Google app (admins)

export interface GoogleSettingsView {
  clientId: string;
  hasSecret: boolean;
  redirectUri: string;
  source: 'database' | 'environment' | 'none';
}

const settingsRow = () => prisma.serverSettings.findUnique({ where: { id: 1 }, select: { googleClientId: true, googleClientSecret: true } });

/** The Google app in use, or null when none is set. */
export async function googleApp(): Promise<GoogleApp | null> {
  const row = await settingsRow();
  const clientId = row?.googleClientId?.trim() || env.GOOGLE_CLIENT_ID?.trim() || '';
  const clientSecret = decryptSecret(row?.googleClientSecret) || env.GOOGLE_CLIENT_SECRET?.trim() || '';
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri: googleRedirectUri() };
}

export async function getGoogleSettings(): Promise<GoogleSettingsView> {
  const row = await settingsRow();
  const fromDb = Boolean(row?.googleClientId && row.googleClientSecret);
  const fromEnv = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  return {
    clientId: row?.googleClientId || env.GOOGLE_CLIENT_ID || '',
    hasSecret: Boolean(row?.googleClientSecret || env.GOOGLE_CLIENT_SECRET),
    redirectUri: googleRedirectUri(),
    source: fromDb ? 'database' : fromEnv ? 'environment' : 'none',
  };
}

/** Saves the Google app; an empty secret keeps the saved one. */
export async function saveGoogleSettings(input: { clientId: string; clientSecret?: string }): Promise<GoogleSettingsView> {
  const clientId = input.clientId.trim() || null;
  const secret = input.clientSecret?.trim() ? { googleClientSecret: encryptSecret(input.clientSecret.trim()) } : {};
  await prisma.serverSettings.upsert({ where: { id: 1 }, create: { id: 1, googleClientId: clientId, ...secret }, update: { googleClientId: clientId, ...secret } });
  return getGoogleSettings();
}

// ------------------------------------------------------------------ the sign-in

export function authorizeUrl(app: GoogleApp, state: string): string {
  const url = new URL(AUTHORIZE);
  url.searchParams.set('client_id', app.clientId);
  url.searchParams.set('redirect_uri', app.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GMAIL_SEND_SCOPES);
  url.searchParams.set('state', state);
  // A refresh token every time (offline + consent), and the account picker.
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent select_account');
  url.searchParams.set('include_granted_scopes', 'true');
  return url.toString();
}

/** Google's token endpoint (tests swap `googleCalls`). */
async function tokenRequest(app: GoogleApp, fields: Record<string, string>): Promise<GoogleTokens> {
  const response = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...fields }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const code = String(json.error ?? response.status);
    const description = String(json.error_description ?? '').split(/\r?\n/)[0] ?? '';
    if (code === 'invalid_grant') throw new GoogleSignInExpiredError(description || code);
    throw new BadGatewayError(`Google sign-in failed: ${code}${description ? ` (${description.slice(0, 200)})` : ''}`);
  }
  return {
    accessToken: String(json.access_token),
    ...(json.refresh_token ? { refreshToken: String(json.refresh_token) } : {}),
    expiresAt: Date.now() + Math.max(60, Number(json.expires_in ?? 3600) - 120) * 1000,
  };
}

/** The whole email as Gmail wants it (RFC 822, base64url), with romva's Message-ID and reply headers (PLAN.md §6). */
async function rawEmail(mail: GmailOutgoing): Promise<string> {
  const { mimeOf } = await import('../upwork/upwork-mailboxes.js');
  return (await mimeOf(mail)).toString('base64url');
}

export type GmailOutgoing = import('../upwork/upwork-mailboxes.js').OutgoingMail;

/** Google's endpoints; tests swap these, so they never reach Google. */
export const googleCalls = {
  tokensFromCode: (app: GoogleApp, code: string) => tokenRequest(app, { grant_type: 'authorization_code', code, redirect_uri: app.redirectUri }),
  tokensFromRefresh: (app: GoogleApp, refreshToken: string) => tokenRequest(app, { grant_type: 'refresh_token', refresh_token: refreshToken }),
  /** Who signed in. */
  me: async (accessToken: string): Promise<{ address: string; displayName: string | null }> => {
    const response = await fetch(USERINFO, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20_000) });
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) throw new BadGatewayError(`Google did not say who signed in (${response.status}).`);
    return { address: String(json.email ?? ''), displayName: typeof json.name === 'string' && json.name.trim() ? json.name.trim() : null };
  },
  /** Sends the email from the signed-in Gmail. */
  /** `messageId`: romva's own (Gmail keeps it); `threadId`: Gmail's thread, which a follow-up goes into. */
  send: async (accessToken: string, mail: GmailOutgoing): Promise<{ messageId: string | null; threadId: string | null }> => {
    const response = await fetch(SEND, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: await rawEmail(mail), ...(mail.threadId ? { threadId: mail.threadId } : {}) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401) throw new GoogleSignInExpiredError('Google refused the access token.');
    const json = (await response.json().catch(() => ({}))) as { id?: string; threadId?: string; error?: { message?: string; status?: string } };
    if (!response.ok) {
      const why = json.error?.message ?? json.error?.status ?? '';
      throw new BadGatewayError(`Gmail answered ${response.status}${why ? `: ${why.slice(0, 250)}` : ''}`);
    }
    return { messageId: mail.messageId ?? json.id ?? null, threadId: json.threadId ?? null };
  },
};
