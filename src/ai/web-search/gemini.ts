/**
 * Gemini with Google Search grounding, through the Google Gen AI SDK and the
 * user's own key. 2.5 Flash-Lite searches on a free key (500 a day). The answer
 * is asked for as JSON text in the question.
 */
import { ApiError, GoogleGenAI } from '@google/genai';
import { AiError, AiKeyError, WEB_SEARCH_MODELS, WEB_SEARCH_TIMEOUT_MS, type Turn, type WebSearchAi } from './index.js';

function translate(error: unknown): Error {
  if (error instanceof ApiError) {
    if (error.status === 400 && /api key/i.test(error.message)) return new AiKeyError('Google refused the Gemini API key.');
    if (error.status === 401 || error.status === 403) return new AiKeyError('This Gemini API key may not be used for this.');
    if (error.status === 429) {
      return new AiKeyError('Gemini: the free searches for today are used up, or too many requests now.');
    }
    return new AiError(`Gemini could not answer (${error.status}).`);
  }
  if (error instanceof Error && /timeout|abort/i.test(`${error.name} ${error.message}`)) return new AiError('Gemini did not answer in time.');
  return new AiError('Gemini could not be reached.');
}

const client = (apiKey: string) => new GoogleGenAI({ apiKey, httpOptions: { timeout: WEB_SEARCH_TIMEOUT_MS } });

export const geminiSearch: WebSearchAi = {
  async ask(apiKey: string, turns: Turn[]): Promise<string> {
    try {
      const response = await client(apiKey).models.generateContent({
        model: WEB_SEARCH_MODELS.gemini,
        contents: turns.map((turn) => ({ role: turn.role === 'assistant' ? 'model' : 'user', parts: [{ text: turn.text }] })),
        config: { tools: [{ googleSearch: {} }] },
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
