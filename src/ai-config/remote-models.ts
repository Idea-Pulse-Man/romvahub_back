/**
 * The model and effort a Remote user's own AI key makes their Resumes, cover
 * letters and answers with (Remote → Preferences → My API keys), one per AI so
 * switching AI keeps each one's choice (`users.remoteAiModels`). Nothing
 * chosen: what romva used before — the server's model when it is the same AI,
 * else that AI's default, and the AI's own effort (OpenAI's reasoning models
 * low). The server's own key (AI Settings) never takes these.
 */
import type { AiEffort, AiProvider } from '../resume/providers/index.js';

/** The efforts each AI's API takes (as on Upwork → My profile → AI models). */
export const REMOTE_EFFORT_CHOICES: Record<AiProvider, AiEffort[]> = {
  openai: ['low', 'medium', 'high'],
  anthropic: ['low', 'medium', 'high'],
  gemini: ['none', 'low', 'medium', 'high'],
  deepseek: ['none', 'high'],
};

export interface RemotePick {
  /** Null: romva's default model for this AI. */
  model: string | null;
  /** Null: the AI's own effort (OpenAI: low). */
  effort: AiEffort | null;
}

/** A model id as an AI's model list gives it: any of the key's models may be saved. */
export const isModelId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][\w.:/-]{0,99}$/.test(value);

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** One AI's saved choice; what is not allowed (any more) is the default. */
export function remotePickOf(saved: unknown, provider: AiProvider): RemotePick {
  const mine = obj(obj(saved)[provider]);
  const effort = mine['effort'];
  return {
    model: isModelId(mine['model']) ? mine['model'] : null,
    effort: typeof effort === 'string' && (REMOTE_EFFORT_CHOICES[provider] as string[]).includes(effort) ? (effort as AiEffort) : null,
  };
}

/** Every AI's choice, for the page. */
export function remotePicks(saved: unknown): Record<AiProvider, RemotePick> {
  return Object.fromEntries(
    (Object.keys(REMOTE_EFFORT_CHOICES) as AiProvider[]).map((provider) => [provider, remotePickOf(saved, provider)]),
  ) as Record<AiProvider, RemotePick>;
}

/** The saved choices with one AI's changed: a field left out stays, null goes back to the default. */
export function withRemotePick(saved: unknown, provider: AiProvider, change: Partial<RemotePick>): Record<string, RemotePick> {
  const all = { ...obj(saved) } as Record<string, RemotePick>;
  all[provider] = { ...remotePickOf(saved, provider), ...change };
  return all;
}

/**
 * A Profile's own choice (`profiles.aiChoice`, Prompts & Template): the AI
 * (null: the user's My API keys AI) and, per AI, a model and effort (null:
 * the user's My API keys choice for that AI).
 */
export interface ProfileAiChoice {
  ai: AiProvider | null;
  models: Record<AiProvider, RemotePick>;
  /**
   * Make (Applications → Make, a started computer) asks this AI with the key
   * of whoever started the computer, on the server, instead of the browser's
   * AI tabs (`maker/engine.ts`). Off: the AI tabs, as before.
   */
  make: boolean;
}

const AIS = Object.keys(REMOTE_EFFORT_CHOICES) as AiProvider[];

export function profileChoiceOf(saved: unknown): ProfileAiChoice {
  const ai = obj(saved)['ai'];
  return {
    ai: AIS.includes(ai as AiProvider) ? (ai as AiProvider) : null,
    models: remotePicks(obj(saved)['models']),
    make: obj(saved)['make'] === true,
  };
}

/** The Profile's choice over the user's, field by field. */
export const overPick = (profile: RemotePick, user: RemotePick): RemotePick => ({
  model: profile.model ?? user.model,
  effort: profile.effort ?? user.effort,
});
