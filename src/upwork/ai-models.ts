/**
 * The model and effort each AI searches with for one Upwork user (Upwork → My
 * profile), apart for the two searches: `light` — the quick find after each
 * saved job — and `deep` — Find people and Find contact info clicked on romva.
 * Each AI has two sets: `window`, what betaU picks in the AI's own page
 * (chatgpt.com's model and thinking effort, claude.ai's model and Extended
 * thinking, DeepSeek's DeepThink and Search; Gemini and Grok keep their own
 * default), and `api`, the model and effort romva asks with the user's API key.
 * What the user never chose is the default below: the same as before there
 * was a choice.
 */
import { AI_SITES, WEB_SEARCH_MODELS, type AiSite, type SearchLevel } from '../ai/web-search/index.js';

export const SEARCH_LEVELS = ['light', 'deep'] as const satisfies readonly SearchLevel[];

/** How hard the API thinks: `none` is thinking off (Gemini's minimal, DeepSeek's off). */
export const API_EFFORTS = ['none', 'low', 'medium', 'high'] as const;
export type ApiEffort = (typeof API_EFFORTS)[number];

/**
 * The API models each AI's menu shows with no key: the ones romva's web search
 * was built and checked on (2026-12-03), GPT-6.2 Sol the default since
 * 2026-12-05. With a key, the menu shows what that key can use
 * (`ai/key-models.ts`), and any of those can be saved.
 */
export const API_MODELS: Record<AiSite, string[]> = {
  chatgpt: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-luna'],
  gemini: ['gemini-3.5-flash-lite', 'gemini-4-carbon'],
  claude: ['claude-opus-5-5'],
  deepseek: ['deepseek-flash'],
  grok: ['grok-4.3', 'grok-4.7'],
};

/** The efforts each AI's API takes (its docs): Claude's, OpenAI's and xAI's reasoning effort, Gemini's thinking level, DeepSeek's thinking on or off. */
export const API_EFFORT_CHOICES: Record<AiSite, ApiEffort[]> = {
  chatgpt: ['low', 'medium', 'high'],
  gemini: ['none', 'low', 'medium', 'high'],
  claude: ['low', 'medium', 'high'],
  deepseek: ['none', 'high'],
  grok: ['low', 'high'],
};

/** The names chatgpt.com's model menu shows in a temporary chat (no Chat / Work switch there); GPT-6.2 Sol the default since 2026-12-05. */
export const WINDOW_CHATGPT_MODELS = ['GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6.2', 'GPT-6', 'GPT-5.6 Sol'];
/** claude.ai's model menu (a newer version of the family is taken when one is gone). */
export const WINDOW_CLAUDE_MODELS = ['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5', 'Fable 5.2'];
export const WINDOW_EFFORTS = ['low', 'medium', 'high'] as const;

/** What betaU picks in the AI's page (`lib/ai-ask.js`): ChatGPT model + effort, Claude model + thinking, DeepSeek switches. */
export interface WindowPick {
  model?: string;
  effort?: (typeof WINDOW_EFFORTS)[number];
  thinking?: boolean;
  deepThink?: boolean;
  search?: boolean;
}
export interface ApiPick {
  model: string;
  effort: ApiEffort;
}
export interface SiteModels {
  window: WindowPick;
  api: ApiPick;
}
export type AiModels = Record<SearchLevel, Record<AiSite, SiteModels>>;

/** Before there was a choice: light fast and without deep thinking, deep the strongest at high effort. */
function defaults(site: AiSite, level: SearchLevel): SiteModels {
  const deep = level === 'deep';
  const window: Record<AiSite, WindowPick> = {
    chatgpt: { model: 'GPT-6.2 Sol', effort: deep ? 'high' : 'low' },
    claude: { thinking: deep },
    deepseek: { deepThink: deep, search: true },
    gemini: {},
    grok: {},
  };
  const effort: Record<AiSite, ApiEffort> = {
    chatgpt: deep ? 'high' : 'low',
    gemini: deep ? 'high' : 'none',
    claude: deep ? 'high' : 'low',
    deepseek: deep ? 'high' : 'none',
    grok: deep ? 'high' : 'low',
  };
  return { window: window[site], api: { model: WEB_SEARCH_MODELS[site][level], effort: effort[site] } };
}

/** A model id as an AI's model list gives it (`gpt-6.2-sol`, `models/…` dropped, `grok-4.7`): any of the key's models may be saved. */
const isModelId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][\w.:\/-]{0,99}$/.test(value);

export const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** One AI's saved window choice, only what that AI's page can take. */
export function windowOf(site: AiSite, saved: Record<string, unknown>, base: WindowPick): WindowPick {
  const bool = (name: string, fallback: boolean | undefined) => (typeof saved[name] === 'boolean' ? (saved[name] as boolean) : fallback);
  const pick = (name: string, list: readonly string[], fallback: string | undefined) =>
    typeof saved[name] === 'string' && list.includes(saved[name] as string) ? (saved[name] as string) : fallback;
  switch (site) {
    case 'chatgpt':
      return { model: pick('model', WINDOW_CHATGPT_MODELS, base.model), effort: pick('effort', WINDOW_EFFORTS, base.effort) as WindowPick['effort'] };
    case 'claude':
      return { ...(pick('model', WINDOW_CLAUDE_MODELS, undefined) ? { model: saved['model'] as string } : {}), thinking: bool('thinking', base.thinking) };
    case 'deepseek':
      return { deepThink: bool('deepThink', base.deepThink), search: bool('search', base.search) };
    default:
      return {};
  }
}

/** One AI's saved API choice: any model id the key lists, and an effort that AI takes; else `base`. */
export function apiOf(site: AiSite, saved: Record<string, unknown>, base: ApiPick): ApiPick {
  return {
    model: isModelId(saved['model']) ? saved['model'] : base.model,
    effort:
      typeof saved['effort'] === 'string' && (API_EFFORT_CHOICES[site] as string[]).includes(saved['effort'])
        ? (saved['effort'] as ApiEffort)
        : base.effort,
  };
}

/** The saved choices (`upwork_user_settings.aiModels`) over the defaults; what is not allowed (any more) is the default. */
export function resolveModels(saved: unknown): AiModels {
  const out = {} as AiModels;
  for (const level of SEARCH_LEVELS) {
    out[level] = {} as Record<AiSite, SiteModels>;
    for (const site of AI_SITES) {
      const base = defaults(site, level);
      const mine = obj(obj(obj(saved)[level])[site]);
      out[level][site] = {
        window: windowOf(site, obj(mine['window']), base.window),
        api: apiOf(site, obj(mine['api']), base.api),
      };
    }
  }
  return out;
}

/** The lists My profile offers, so the website and the server never disagree. */
export const MODEL_OPTIONS = {
  api: { models: API_MODELS, efforts: API_EFFORT_CHOICES },
  window: { chatgpt: { models: WINDOW_CHATGPT_MODELS, efforts: WINDOW_EFFORTS }, claude: { models: WINDOW_CLAUDE_MODELS } },
};
