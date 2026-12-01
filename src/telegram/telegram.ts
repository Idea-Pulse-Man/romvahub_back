/**
 * Telegram's Bot API, as romva.space's alerts use it: a line to a chat, and the
 * bot's own messages (Start with a Profile's code, /stop) — see alerts.ts and
 * link.ts. The bot's token is TELEGRAM_BOT_TOKEN (from @BotFather); unset,
 * nothing here runs. The token is part of every URL, so a URL is never logged
 * or put in an error.
 */
import { env } from '../env.js';

const API = 'https://api.telegram.org';

export const botToken = (): string => (env.TELEGRAM_BOT_TOKEN ?? '').trim();

export class TelegramError extends Error {
  constructor(
    message: string,
    /** Telegram's HTTP status (0: Telegram could not be reached). */
    readonly status: number,
    /** 429: seconds to wait before the next call. */
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

interface Reply<T> {
  ok?: boolean;
  result?: T;
  description?: string;
  parameters?: { retry_after?: number };
}

async function call<T>(method: string, body: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
  const token = botToken();
  if (!token) throw new TelegramError('No Telegram bot: TELEGRAM_BOT_TOKEN is not set on the server.', 503);
  let response: Response;
  try {
    response = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new TelegramError(`Could not reach Telegram (${why.replaceAll(token, '…')}).`, 0);
  }
  const data = (await response.json().catch(() => null)) as Reply<T> | null;
  if (!response.ok || !data?.ok) {
    throw new TelegramError(
      data?.description || `Telegram answered ${response.status}.`,
      response.status,
      data?.parameters?.retry_after,
    );
  }
  return data.result as T;
}

/** A plain-text line to a chat (no formatting: company names are sent as they are). Waits out one "too many". */
export async function sendMessage(chatId: string, text: string): Promise<void> {
  const body = { chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true };
  try {
    await call('sendMessage', body);
  } catch (error) {
    if (!(error instanceof TelegramError) || error.status !== 429) throw error;
    await new Promise((resolve) => setTimeout(resolve, Math.min(error.retryAfter ?? 3, 30) * 1000));
    await call('sendMessage', body);
  }
}

let username: { token: string; name: string } | null = null;

/** The bot's @name, for the t.me link (asked once per token). */
export async function botUsername(): Promise<string> {
  const token = botToken();
  if (username?.token === token) return username.name;
  const me = await call<{ username?: string }>('getMe', {});
  if (!me.username) throw new TelegramError('Telegram did not say the bot\'s name.', 502);
  username = { token, name: me.username };
  return me.username;
}

export interface TelegramUpdate {
  update_id: number;
  message?: {
    text?: string;
    chat: { id: number | string; type: string };
    from?: { username?: string; first_name?: string; last_name?: string };
  };
}

/** The bot's new messages, waiting up to `waitSeconds` for one; `offset` confirms the ones before it. */
export function getUpdates(offset: number, waitSeconds: number): Promise<TelegramUpdate[]> {
  return call<TelegramUpdate[]>(
    'getUpdates',
    { offset, timeout: waitSeconds, allowed_updates: ['message'] },
    (waitSeconds + 15) * 1000,
  );
}

/** getUpdates does not work while a webhook is set (someone set one before): it is removed. */
export function deleteWebhook(): Promise<unknown> {
  return call('deleteWebhook', { drop_pending_updates: false });
}
