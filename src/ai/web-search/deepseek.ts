/**
 * DeepSeek with its own web tools (deepseek_web_search, deepseek_read_url), on
 * deepseek-flash, with the user's own key. Its search runs on DeepSeek's side;
 * since 2026-11-18 only the tokens are paid. These tools are not in any SDK's
 * types, so this is plain HTTP. A JSON response format is refused with them:
 * the answer is asked for as JSON text in the question.
 */
import { AiError, AiKeyError, WEB_SEARCH_MODELS, WEB_SEARCH_TIMEOUT_MS, type ApiChoice, type AskOptions, type SearchLevel, type Turn, type WebSearchAi } from './index.js';

const API = 'https://api.deepseek.com';

async function call(apiKey: string, path: string, init: RequestInit = {}, timeoutMs = 20_000) {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new AiError(error instanceof Error && error.name === 'TimeoutError' ? 'DeepSeek did not answer in time.' : 'DeepSeek could not be reached.');
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (response.status === 401 || response.status === 403) throw new AiKeyError('DeepSeek refused the API key.');
  if (response.status === 402) throw new AiKeyError('The DeepSeek API account has no balance left.', 'credits');
  if (response.status === 429) throw new AiError('DeepSeek is busy now. Try again in a minute.', true);
  if (!response.ok || !body) throw new AiError(`DeepSeek could not answer (${response.status}).`);
  return body;
}

export const deepSeekSearch: WebSearchAi = {
  async ask(apiKey: string, turns: Turn[], level: SearchLevel, choice?: ApiChoice, options: AskOptions = {}): Promise<string> {
    const search = options.webSearch !== false;
    const thinking = choice?.effort ? choice.effort !== 'none' : level === 'deep';
    const body = await call(
      apiKey,
      '/chat/completions',
      {
        method: 'POST',
        body: JSON.stringify({
          model: choice?.model ?? WEB_SEARCH_MODELS.deepseek[level],
          // Thinking off: a plain web search. On: DeepSeek's "deep thinking search".
          thinking: { type: thinking ? 'enabled' : 'disabled' },
          ...(thinking ? { reasoning_effort: 'high' } : {}),
          ...(search ? { tools: [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }] } : {}),
          messages: turns.map((turn) => ({ role: turn.role, content: turn.text })),
          stream: false,
        }),
      },
      WEB_SEARCH_TIMEOUT_MS,
    );
    const choices = Array.isArray(body['choices']) ? (body['choices'] as Array<Record<string, unknown>>) : [];
    const message = (choices[0]?.['message'] ?? {}) as Record<string, unknown>;
    return typeof message['content'] === 'string' ? message['content'] : '';
  },

  async check(apiKey: string) {
    const body = await call(apiKey, '/user/balance');
    const infos = Array.isArray(body['balance_infos']) ? (body['balance_infos'] as Array<Record<string, unknown>>) : [];
    const info = infos.find((row) => row['currency'] === 'USD') ?? infos[0];
    const amount = Number(info?.['total_balance']);
    return { balance: info && Number.isFinite(amount) ? { amount, currency: String(info['currency'] ?? '') } : null };
  },
};
