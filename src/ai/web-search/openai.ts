/**
 * ChatGPT's models with their web search tool (the Responses API), through the
 * OpenAI SDK and the user's own key. The answer is asked for as JSON text in the
 * question; `output_text` is all of the answer's text. Light: GPT-6 Luna at low
 * effort; deep: GPT-6.2 Sol at high effort (the default since 2026-12-05).
 */
import OpenAI from 'openai';
import { AiError, AiKeyError, WEB_SEARCH_MODELS, WEB_SEARCH_TIMEOUT_MS, type ApiChoice, type AskOptions, type SearchLevel, type Turn, type WebSearchAi } from './index.js';

function translate(error: unknown, model: string): Error {
  if (error instanceof OpenAI.AuthenticationError) return new AiKeyError('OpenAI refused the API key.');
  if (error instanceof OpenAI.PermissionDeniedError) return new AiKeyError('This OpenAI API key may not be used for this.');
  if (error instanceof OpenAI.NotFoundError) return new AiKeyError(`This OpenAI API key cannot use ${model}.`);
  if (error instanceof OpenAI.BadRequestError && /billing.{0,20}limit/i.test(`${error.code ?? ''} ${error.message}`)) {
    return new AiKeyError('The OpenAI API account has reached its billing limit.', 'credits');
  }
  if (error instanceof OpenAI.RateLimitError) {
    return /quota|billing|insufficient/i.test(`${error.code ?? ''} ${error.message}`)
      ? new AiKeyError('The OpenAI API account has no credit left.', 'credits')
      : new AiError('OpenAI: too many requests now. Try again in a minute.', true);
  }
  if (error instanceof OpenAI.APIConnectionTimeoutError) return new AiError('OpenAI did not answer in time.');
  if (error instanceof OpenAI.APIError) return new AiError(`OpenAI could not answer (${error.status ?? 'no answer'}).`);
  return new AiError('OpenAI could not be reached.');
}

const client = (apiKey: string) => new OpenAI({ apiKey, timeout: WEB_SEARCH_TIMEOUT_MS, maxRetries: 1 });

export const openAiSearch: WebSearchAi = {
  async ask(apiKey: string, turns: Turn[], level: SearchLevel, choice?: ApiChoice, options: AskOptions = {}): Promise<string> {
    const search = options.webSearch !== false;
    const model = choice?.model ?? WEB_SEARCH_MODELS.chatgpt[level];
    const effort = choice?.effort && choice.effort !== 'none' ? choice.effort : level === 'light' ? 'low' : 'high';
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
      throw translate(error, WEB_SEARCH_MODELS.chatgpt.deep);
    }
  },
};
