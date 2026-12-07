/**
 * Grok (xAI) with its web search tool, through xAI's Responses API, which the
 * OpenAI SDK speaks (xAI's docs use it with baseURL https://api.x.ai/v1). The
 * user's own xAI key. Light: grok-4.3 at low effort; deep: grok-4.7 at high.
 * xAI's docs (2026-12-03) do not list its error codes, so they are read the way
 * the OpenAI SDK reports them, and the message decides "no credits".
 */
import OpenAI from 'openai';
import { AiError, AiKeyError, WEB_SEARCH_MODELS, WEB_SEARCH_TIMEOUT_MS, type ApiChoice, type AskOptions, type SearchLevel, type Turn, type WebSearchAi } from './index.js';

const BASE_URL = 'https://api.x.ai/v1';

function translate(error: unknown, model: string): Error {
  if (error instanceof OpenAI.AuthenticationError) return new AiKeyError('xAI refused the API key.');
  if (error instanceof OpenAI.APIError && /credit|billing|balance|spending limit|payment/i.test(error.message)) {
    return new AiKeyError('The xAI API account has no credit left.', 'credits');
  }
  if (error instanceof OpenAI.PermissionDeniedError) return new AiKeyError('This xAI API key may not be used for this.');
  if (error instanceof OpenAI.NotFoundError) return new AiKeyError(`This xAI API key cannot use ${model}.`);
  if (error instanceof OpenAI.RateLimitError) return new AiError('Grok: too many requests now. Try again in a minute.', true);
  if (error instanceof OpenAI.APIConnectionTimeoutError) return new AiError('Grok did not answer in time.');
  if (error instanceof OpenAI.APIError) return new AiError(`Grok could not answer (${error.status ?? 'no answer'}).`);
  return new AiError('Grok could not be reached.');
}

const client = (apiKey: string) => new OpenAI({ apiKey, baseURL: BASE_URL, timeout: WEB_SEARCH_TIMEOUT_MS, maxRetries: 1 });

export const grokSearch: WebSearchAi = {
  async ask(apiKey: string, turns: Turn[], level: SearchLevel, choice?: ApiChoice, options: AskOptions = {}): Promise<string> {
    const search = options.webSearch !== false;
    const model = choice?.model ?? WEB_SEARCH_MODELS.grok[level];
    // xAI takes low or high.
    const effort = choice?.effort ? (choice.effort === 'high' ? 'high' : 'low') : level === 'light' ? 'low' : 'high';
    try {
      const response = await client(apiKey).responses.create({
        model,
        reasoning: { effort },
        ...(search ? { tools: [{ type: 'web_search' as const }] } : {}),
        input: turns.map((turn) => ({ role: turn.role, content: turn.text })),
      });
      return response.output_text ?? '';
    } catch (error) {
      throw translate(error, model);
    }
  },

  async check(apiKey: string) {
    try {
      await client(apiKey).models.list();
      return {};
    } catch (error) {
      throw translate(error, WEB_SEARCH_MODELS.grok.deep);
    }
  },
};
