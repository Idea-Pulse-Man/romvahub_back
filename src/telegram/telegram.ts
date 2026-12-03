/**
 * Telegram's Bot API, as romva.space's alerts use it: a line to a chat, and a
 * bot's own messages (Start with a code, /stop). Each call takes the bot's
 * token: every Profile (Remote) and every Upwork user has their own bot
 * (`bots.ts`). A token is part of every URL, so a URL is never logged or put
 * in an error.
 */
import { env } from '../env.js';

const API = 'https://api.telegram.org';

/** TELEGRAM_BOT_TOKEN: only read once, to move romva's bot into the database (`bots.ts`). */
export const envBotToken = (): string => (env.TELEGRAM_BOT_TOKEN ?? '').trim();

/** "123456789:AA…" → "123456789", Telegram's id for the bot; null when it is not a bot token. */
export function botIdOf(token: string): string | null {
  const m = /^(\d{5,15}):[A-Za-z0-9_-]{30,}$/.exec(token.trim());
  return m ? m[1]! : null;
}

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

async function call<T>(token: string, method: string, body: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
  if (!token) throw new TelegramError('No Telegram bot.', 503);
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
      (data?.description || `Telegram answered ${response.status}.`).replaceAll(token, '…'),
      response.status,
      data?.parameters?.retry_after,
    );
  }
  return data.result as T;
}

/** A plain-text line to a chat (no formatting: company names are sent as they are). Waits out one "too many". */
export async function sendMessage(token: string, chatId: string, text: string): Promise<void> {
  const body = { chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true };
  try {
    await call(token, 'sendMessage', body);
  } catch (error) {
    if (!(error instanceof TelegramError) || error.status !== 429) throw error;
    await new Promise((resolve) => setTimeout(resolve, Math.min(error.retryAfter ?? 3, 30) * 1000));
    await call(token, 'sendMessage', body);
  }
}

/** The bot itself: its id and @name. A wrong token is a 401. */
export function getMe(token: string): Promise<{ id: number; username?: string }> {
  return call(token, 'getMe', {});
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
export function getUpdates(token: string, offset: number, waitSeconds: number): Promise<TelegramUpdate[]> {
  return call<TelegramUpdate[]>(
    token,
    'getUpdates',
    { offset, timeout: waitSeconds, allowed_updates: ['message'] },
    (waitSeconds + 15) * 1000,
  );
}
