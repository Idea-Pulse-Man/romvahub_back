/**
 * Gemini with Google Search grounding, through the Google Gen AI SDK and the
 * user's own key: Google's own search results. Light: 3.5 Flash-Lite at its
 * default (minimal) thinking; deep: 4 Carbon at high thinking. The answer is
 * asked for as JSON text in the question.
 */
import { ApiError, GoogleGenAI, ThinkingLevel } from '@google/genai';
import { AiError, AiKeyError, WEB_SEARCH_MODELS, WEB_SEARCH_TIMEOUT_MS, type ApiChoice, type AskOptions, type SearchLevel, type Turn, type WebSearchAi } from './index.js';

function translate(error: unknown): Error {
  if (error instanceof ApiError) {
    if (error.status === 400 && /api key/i.test(error.message)) return new AiKeyError('Google refused the Gemini API key.');
    if (error.status === 401 || error.status === 403) return new AiKeyError('This Gemini API key may not be used for this.');
    if (error.status === 429) {
      return new AiKeyError('Gemini: the free searches are used up, or too many requests now.', 'limited');
    }
    return new AiError(`Gemini could not answer (${error.status}).`);
  }
  if (error instanceof Error && /timeout|abort/i.test(`${error.name} ${error.message}`)) return new AiError('Gemini did not answer in time.');
  return new AiError('Gemini could not be reached.');
}

const client = (apiKey: string) => new GoogleGenAI({ apiKey, httpOptions: { timeout: WEB_SEARCH_TIMEOUT_MS } });

export const geminiSearch: WebSearchAi = {
  async ask(apiKey: string, turns: Turn[], level: SearchLevel, choice?: ApiChoice, options: AskOptions = {}): Promise<string> {
    const search = options.webSearch !== false;
    // `none`: the model's own (minimal) thinking, no thinking config sent.
    const effort = choice?.effort ?? (level === 'deep' ? 'high' : 'none');
    const thinkingLevel = { none: null, low: ThinkingLevel.LOW, medium: ThinkingLevel.MEDIUM, high: ThinkingLevel.HIGH }[effort];
    try {
      const response = await client(apiKey).models.generateContent({
        model: choice?.model ?? WEB_SEARCH_MODELS.gemini[level],
        contents: turns.map((turn) => ({ role: turn.role === 'assistant' ? 'model' : 'user', parts: [{ text: turn.text }] })),
        config: {
          ...(search ? { tools: [{ googleSearch: {} }] } : {}),
          ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
        },
      });
      return response.text ?? '';
    } catch (error) {
      throw translate(error);
    }
  },

  async check(apiKey: string) {
    try {
      await client(apiKey).models.list({ config: { pageSize: 1 } });
      return {};
    } catch (error) {
      throw translate(error);
    }
  },
};
