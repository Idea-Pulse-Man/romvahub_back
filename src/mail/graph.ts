/**
 * Outlook through Microsoft Graph: the sign-in (OAuth 2.0 authorization code,
 * as a web app with a client secret), reading new mail, and moving an email
 * into a folder. Plain `fetch`, no SDK: four endpoints are all this needs.
 *
 * Works for personal Microsoft accounts (outlook.com, hotmail.com, live.com)
 * and work or school accounts alike, through the `common` authority — the app
 * registration must allow both ("Accounts in any organizational directory and
 * personal Microsoft accounts").
 *
 * Message ids are asked for as immutable ids, so an email keeps its id when it
 * is moved to "Failed" or "Ongoing".
 */
import { BadGatewayError } from '../http/errors.js';

const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';

/** Read and move mail; `offline_access` is what gives a refresh token. */
export const MAIL_SCOPES = 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite';
/** Send mail (an Upwork user's mailbox for proposal emails, 2026-12-17): the app needs the Mail.Send permission. */
export const SEND_SCOPES = 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Send';

export interface MicrosoftApp {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface Tokens {
  accessToken: string;
  /** Microsoft may hand out a new refresh token with each use; keep the newest. */
  refreshToken?: string;
  expiresAt: number;
}

/** The refresh token no longer works (revoked, expired, password changed): sign in again. */
export class SignInExpiredError extends Error {}

export function authorizeUrl(app: MicrosoftApp, state: string, loginHint?: string, scopes = MAIL_SCOPES): string {
  const url = new URL(`${AUTHORITY}/authorize`);
  url.searchParams.set('client_id', app.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', app.redirectUri);
  url.searchParams.set('response_mode', 'query');
  url.searchParams.set('scope', scopes);
  url.searchParams.set('state', state);
  // Always the account picker: the person connecting is often signed in to their own Microsoft account.
  url.searchParams.set('prompt', 'select_account');
  if (loginHint) url.searchParams.set('login_hint', loginHint);
  return url.toString();
}

async function tokenRequest(app: MicrosoftApp, fields: Record<string, string>, scopes = MAIL_SCOPES): Promise<Tokens> {
  const response = await fetch(`${AUTHORITY}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: app.clientId,
      client_secret: app.clientSecret,
      scope: scopes,
      ...fields,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const code = String(json.error ?? response.status);
    const description = String(json.error_description ?? '').split(/\r?\n/)[0] ?? '';
    if (code === 'invalid_grant' || code === 'interaction_required') {
      throw new SignInExpiredError(description || code);
    }
    throw new BadGatewayError(`Microsoft sign-in failed: ${code}${description ? ` (${description.slice(0, 200)})` : ''}`);
  }
  return {
    accessToken: String(json.access_token),
    ...(json.refresh_token ? { refreshToken: String(json.refresh_token) } : {}),
    expiresAt: Date.now() + Math.max(60, Number(json.expires_in ?? 3600) - 120) * 1000,
  };
}

export function tokensFromCode(app: MicrosoftApp, code: string, scopes = MAIL_SCOPES): Promise<Tokens> {
  return tokenRequest(app, { grant_type: 'authorization_code', code, redirect_uri: app.redirectUri }, scopes);
}

export function tokensFromRefresh(app: MicrosoftApp, refreshToken: string, scopes = MAIL_SCOPES): Promise<Tokens> {
  return tokenRequest(app, { grant_type: 'refresh_token', refresh_token: refreshToken }, scopes);
}

async function graph<T>(accessToken: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(path.startsWith('https://') ? path : `${GRAPH}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"',
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 401) throw new SignInExpiredError('Microsoft refused the access token.');
  const json = (await response.json().catch(() => ({}))) as T & { error?: { code?: string; message?: string } };
  if (!response.ok) {
    throw new BadGatewayError(
      `Outlook answered ${response.status}: ${json.error?.code ?? ''} ${json.error?.message ?? ''}`.trim().slice(0, 300),
    );
  }
  return json;
}

export interface Me {
  address: string;
  displayName: string;
}

export async function me(accessToken: string): Promise<Me> {
  const row = await graph<{ mail?: string | null; userPrincipalName?: string; displayName?: string }>(
    accessToken,
    '/me?$select=mail,userPrincipalName,displayName',
  );
  return { address: row.mail || row.userPrincipalName || '', displayName: row.displayName ?? '' };
}

export interface GraphMessage {
  id: string;
  subject: string;
  fromName: string;
  fromAddress: string;
  receivedAt: Date;
  body: string;
}

interface RawMessage {
  id: string;
  subject?: string | null;
  receivedDateTime: string;
  from?: { emailAddress?: { name?: string; address?: string } } | null;
  body?: { content?: string } | null;
  bodyPreview?: string;
}

/** Emails received at or after `since` in a well-known folder ("inbox", "junkemail"), oldest first. */
export async function messagesSince(accessToken: string, folder: string, since: Date, maxPages = 5): Promise<GraphMessage[]> {
  const params = new URLSearchParams({
    $filter: `receivedDateTime ge ${since.toISOString()}`,
    $orderby: 'receivedDateTime asc',
    $top: '50',
    $select: 'id,subject,receivedDateTime,from,body,bodyPreview',
  });
  let next: string | undefined = `/me/mailFolders/${folder}/messages?${params}`;
  const out: GraphMessage[] = [];
  for (let page = 0; next && page < maxPages; page += 1) {
    const json: { value?: RawMessage[]; '@odata.nextLink'?: string } = await graph(accessToken, next);
    for (const row of json.value ?? []) {
      out.push({
        id: row.id,
        subject: row.subject ?? '',
        fromName: row.from?.emailAddress?.name ?? '',
        fromAddress: (row.from?.emailAddress?.address ?? '').toLowerCase(),
        receivedAt: new Date(row.receivedDateTime),
        body: row.body?.content ?? row.bodyPreview ?? '',
      });
    }
    next = json['@odata.nextLink'];
  }
  return out;
}

interface Folder {
  id: string;
  displayName: string;
}

/**
 * The id of the folder with this name (any case), looked for at the top level
 * and under the Inbox — where people usually make one — and made at the top
 * level when there is none.
 */
export async function folderId(accessToken: string, name: string): Promise<string> {
  const wanted = name.trim().toLowerCase();
  for (const path of ['/me/mailFolders?$top=200&$select=id,displayName', '/me/mailFolders/inbox/childFolders?$top=200&$select=id,displayName']) {
    const json = await graph<{ value?: Folder[] }>(accessToken, path);
    const found = json.value?.find((folder) => folder.displayName.trim().toLowerCase() === wanted);
    if (found) return found.id;
  }
  const made = await graph<Folder>(accessToken, '/me/mailFolders', { method: 'POST', body: { displayName: name } });
  return made.id;
}

/** Sends an HTML email from the signed-in mailbox (kept in its Sent Items). Graph sends it under the account's own name. */
export async function sendMail(accessToken: string, mail: { to: string; subject: string; html: string }): Promise<void> {
  await graph(accessToken, '/me/sendMail', {
    method: 'POST',
    body: {
      message: {
        subject: mail.subject,
        body: { contentType: 'HTML', content: mail.html },
        // "a@x.com, b@y.com": one email to several people (2026-12-19).
        toRecipients: mail.to
          .split(/[,;]/)
          .map((address) => address.trim())
          .filter(Boolean)
          .map((address) => ({ emailAddress: { address } })),
      },
      saveToSentItems: true,
    },
  });
}

/**
 * Sends a whole email (MIME, PLAN.md §6): its plain-text part, Message-ID and reply headers go as they are. Graph
 * takes it base64-encoded with Content-Type text/plain, and keeps it in Sent Items.
 */
export async function sendMime(accessToken: string, mime: Buffer): Promise<void> {
  const response = await fetch(`${GRAPH}/me/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'text/plain' },
    body: mime.toString('base64'),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 401) throw new SignInExpiredError('Microsoft refused the access token.');
  if (!response.ok) {
    const json = (await response.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    throw new BadGatewayError(`Outlook answered ${response.status}: ${json.error?.code ?? ''} ${json.error?.message ?? ''}`.trim().slice(0, 300));
  }
}

export async function moveMessage(accessToken: string, messageId: string, destinationId: string): Promise<void> {
  await graph(accessToken, `/me/messages/${encodeURIComponent(messageId)}/move`, {
    method: 'POST',
    body: { destinationId },
  });
}
