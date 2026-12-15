/**
 * One question to an AI with its web search on, with the user's own API key
 * (Upwork → My profile): Find LinkedIn, and Find contact info with an AI. One
 * file per AI, as each has its own search tool. The question and the answer are
 * JSON text (`upwork/questions.ts`); the answer is read and checked there.
 *
 * The keys are the user's, so a key that is refused, an account with no money
 * left, or a used-up quota is an `AiKeyError`: the page then offers a new tab
 * with that AI (betaU) instead. Anything else is an `AiError`. A key is never
 * in a message.
 */

export const AI_SITES = ['chatgpt', 'gemini', 'claude', 'deepseek', 'grok'] as const;
export type AiSite = (typeof AI_SITES)[number];

/** The key each AI's API takes (`user_service_keys.service`). */
export const AI_KEY_SERVICE = { chatgpt: 'openai', gemini: 'gemini', claude: 'anthropic', deepseek: 'deepseek', grok: 'xai' } as const;
export type AiKeyService = (typeof AI_KEY_SERVICE)[AiSite];

export const AI_NAMES: Record<AiSite, string> = { chatgpt: 'ChatGPT', gemini: 'Gemini', claude: 'Claude', deepseek: 'DeepSeek', grok: 'Grok' };

/**
 * How hard the AI works. `light`: the quick find run on every saved job (a fast,
 * cheap model, a normal search). `deep`: a search the user starts on romva (the
 * strongest model, high effort).
 */
export type SearchLevel = 'light' | 'deep';

/**
 * The model each AI is asked with, per level, from each one's docs (2026-12-03).
 * - ChatGPT: GPT-6 Luna (its cheapest, with web search) / GPT-6.2 Sol (the
 *   default for ChatGPT and an OpenAI key since 2026-12-05).
 * - Gemini: 3.5 Flash-Lite / 4 Carbon. Google Search grounding: 5,000 free
 *   searches a month across Gemini 3 and newer, then paid.
 * - Claude: Opus 5.5 for both; the level is its effort (low / high).
 * - DeepSeek: deepseek-flash for both (its web search tool is documented on it
 *   only); thinking off for light, on for deep ("deep thinking search").
 * - Grok: grok-4.3 / grok-4.7, with the Responses API's web search.
 */
export const WEB_SEARCH_MODELS: Record<AiSite, Record<SearchLevel, string>> = {
  chatgpt: { light: 'gpt-6-luna', deep: 'gpt-6.2-sol' },
  gemini: { light: 'gemini-3.5-flash-lite', deep: 'gemini-4-carbon' },
  claude: { light: 'claude-opus-5-5', deep: 'claude-opus-5-5' },
  deepseek: { light: 'deepseek-flash', deep: 'deepseek-flash' },
  grok: { light: 'grok-4.3', deep: 'grok-4.7' },
};

/** How long one answer may take: a search reads several pages. */
export const WEB_SEARCH_TIMEOUT_MS = 180_000;

/**
 * Why a key could not be used, for the user's Telegram (`telegram/upwork-alerts.ts`):
 * `refused` (wrong or revoked key: "key failed"), `credits` (no money left: "no
 * credits"), `limited` (a free quota or rate limit for now: "limited").
 */
export type KeyFailure = 'refused' | 'credits' | 'limited';

/** The key was refused, its account has no money left, or its quota is used up: a new tab can be used instead. */
export class AiKeyError extends Error {
  constructor(
    message: string,
    readonly kind: KeyFailure = 'refused',
  ) {
    super(message);
  }
}
/** The AI could not answer now (busy, down, declined). `limited`: too many requests now. */
export class AiError extends Error {
  constructor(
    message: string,
    readonly limited = false,
  ) {
    super(message);
  }
}

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
}

export interface KeyCheck {
  /** DeepSeek: the balance left on the account. The others do not tell. */
  balance?: { amount: number; currency: string } | null;
}

/**
 * The model and effort the user chose for this search (Upwork → My profile,
 * `upwork/ai-models.ts`). Left out: the level's own (`WEB_SEARCH_MODELS`).
 * `none`: thinking off (Gemini's minimal, DeepSeek's off).
 */
export interface ApiChoice {
  model?: string;
  effort?: 'none' | 'low' | 'medium' | 'high';
}

/** `webSearch: false`: a plain answer, without the AI's web search tool (a proposal step that only writes: cheaper and faster). */
export interface AskOptions {
  webSearch?: boolean;
}

export async function askWithWebSearch(
  site: AiSite,
  apiKey: string,
  turns: Turn[],
  level: SearchLevel = 'deep',
  choice?: ApiChoice,
  options: AskOptions = {},
): Promise<string> {
  const ai = await provider(site);
  const text = (await ai.ask(apiKey, turns, level, choice, options)).trim();
  if (!text) throw new AiError(`${AI_NAMES[site]} gave an empty answer.`);
  return text;
}

export async function checkAiKey(site: AiSite, apiKey: string): Promise<KeyCheck> {
  return (await provider(site)).check(apiKey);
}

export interface WebSearchAi {
  ask(apiKey: string, turns: Turn[], level: SearchLevel, choice?: ApiChoice, options?: AskOptions): Promise<string>;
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
          : site === 'grok'
            ? (await import('./grok.js')).grokSearch
            : (await import('./deepseek.js')).deepSeekSearch;
  providers[site] = made;
  return made;
}

/**
 * The JSON object in an answer: the whole answer, else inside a ``` block,
 * else from its first "{" to its last "}". Null when there is none.
 */
/**
 * Gemini often answers `{ "answer_format": { …the answer… } }`, taking the name of the question's
 * example for a wrapper (2026-12-14): the answer inside is the one asked for.
 */
function unwrapped(value: Record<string, unknown>): Record<string, unknown> {
  const inner = value['answer_format'];
  if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return value;
  const { answer_format: _wrapper, ...rest } = value;
  return { ...rest, ...(inner as Record<string, unknown>) };
}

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
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return unwrapped(parsed as Record<string, unknown>);
    } catch {
      // The next one.
    }
  }
  return null;
}
