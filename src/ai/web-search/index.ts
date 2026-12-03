/**
 * One question to an AI with its web search on, with the user's own API key
 * (Upwork → My profile): Find LinkedIn, and Find contact info with an AI. One
 * file per AI, as each has its own search tool. The question and the answer are
 * JSON text (`upwork/questions.ts`); the answer is read and checked there.
 *
 * The keys are the user's, so a key that is refused, or an account with no
 * money left, is an `AiKeyError`: the page then offers a new tab with that AI
 * (betaU) instead. Anything else is an `AiError`. A key is never in a message.
 */

export const AI_SITES = ['chatgpt', 'gemini', 'claude', 'deepseek'] as const;
export type AiSite = (typeof AI_SITES)[number];

/** The key each AI's API takes (`user_service_keys.service`). */
export const AI_KEY_SERVICE = { chatgpt: 'openai', gemini: 'gemini', claude: 'anthropic', deepseek: 'deepseek' } as const;
export type AiKeyService = (typeof AI_KEY_SERVICE)[AiSite];

export const AI_NAMES: Record<AiSite, string> = { chatgpt: 'ChatGPT', gemini: 'Gemini', claude: 'Claude', deepseek: 'DeepSeek' };

/**
 * The model each AI is asked with, from each one's web search docs (2026-12).
 * Gemini: 2.5 Flash-Lite, the one model whose Google Search works on a free key
 * (500 searches a day); Google may use free-tier content to improve its products.
 */
export const WEB_SEARCH_MODELS: Record<AiSite, string> = {
  chatgpt: 'gpt-6.2-astra',
  gemini: 'gemini-2.5-flash-lite',
  claude: 'claude-opus-5-5',
  deepseek: 'deepseek-flash',
};

/** How long one answer may take: a search reads several pages. */
export const WEB_SEARCH_TIMEOUT_MS = 180_000;

/** The key was refused, or its account has no money left: a new tab can be used instead. */
export class AiKeyError extends Error {}
/** The AI could not answer now (busy, down, declined). */
export class AiError extends Error {}

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
}

export interface KeyCheck {
  /** DeepSeek: the balance left on the account. The others do not tell. */
  balance?: { amount: number; currency: string } | null;
}

export async function askWithWebSearch(site: AiSite, apiKey: string, turns: Turn[]): Promise<string> {
  const ai = await provider(site);
  const text = (await ai.ask(apiKey, turns)).trim();
  if (!text) throw new AiError(`${AI_NAMES[site]} gave an empty answer.`);
  return text;
}

export async function checkAiKey(site: AiSite, apiKey: string): Promise<KeyCheck> {
  return (await provider(site)).check(apiKey);
}

export interface WebSearchAi {
  ask(apiKey: string, turns: Turn[]): Promise<string>;
  check(apiKey: string): Promise<KeyCheck>;
}

/** Loaded on use: a server that never asks Claude does not load its SDK. Replaceable in tests. */
export const providers: Partial<Record<AiSite, WebSearchAi>> = {};

async function provider(site: AiSite): Promise<WebSearchAi> {
  const loaded = providers[site];
  if (loaded) return loaded;
  const made =
    site === 'claude'
      ? (await import('./claude.js')).claudeSearch
      : site === 'chatgpt'
        ? (await import('./openai.js')).openAiSearch
        : site === 'gemini'
          ? (await import('./gemini.js')).geminiSearch
          : (await import('./deepseek.js')).deepSeekSearch;
  providers[site] = made;
  return made;
}

/**
 * The JSON object in an answer: the whole answer, else inside a ``` block,
 * else from its first "{" to its last "}". Null when there is none.
 */
export function jsonIn(answer: string): Record<string, unknown> | null {
  const text = String(answer ?? '').trim();
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1] ?? '');
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  const candidates = [text, ...fenced.reverse(), first >= 0 && last > first ? text.slice(first, last + 1) : ''];
  for (const candidate of candidates) {
    if (!candidate.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(candidate.trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // The next one.
    }
  }
  return null;
}
