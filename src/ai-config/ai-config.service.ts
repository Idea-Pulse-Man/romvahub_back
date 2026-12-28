/**
 * The deployment's AI settings, as an admin edits them.
 *
 * The environment is the fallback, not the alternative: every field falls back
 * independently, so an admin can override the model and leave the provider and
 * key exactly as the deployment configured them. A fresh install with no row
 * behaves precisely as it did before this feature existed.
 *
 * The API key is the one value that goes in and never comes out. `getSettings`
 * reports where the key comes from and nothing else; `resolveAiConfig` below is
 * the only reader that decrypts one, and it hands it straight to a provider.
 */
import { prisma } from '../prisma.js';
import { decryptSecret, encryptSecret } from '../crypto/secret-box.js';
import { env } from '../env.js';
import { logger } from '../logger.js';
import { DEFAULT_SYSTEM_PROMPT } from '../resume/prompt.js';
import { DEFAULT_COVER_LETTER_PROMPT } from '../cover-letter/prompt.js';
import {
  DEFAULT_MODEL,
  KEY_VARIABLE,
  type AiConfig,
  type AiProvider,
} from '../resume/providers/index.js';
import { overPick, profileChoiceOf, remotePickOf, type RemotePick } from './remote-models.js';
import { ServiceUnavailableError } from '../http/errors.js';
import { keysToTry, markUsed } from '../keys/key-access.js';
import { AI_PROVIDERS } from '../resume/providers/index.js';
import type { AiSettingsInput } from './ai-config.schemas.js';

/** Where the key in force comes from, which is all the UI needs to know. */
export type KeySource = 'database' | 'environment' | 'none';

export interface AiSettingsView {
  provider: AiProvider;
  model: string;
  systemPrompt: string;
  /**
   * The prompt the cover letter is written from. Its own field rather than a
   * section of the Resume's: the two documents are held to different rules, and
   * one prompt serving both would be edited for one and quietly change the
   * other.
   */
  coverLetterPrompt: string;
  /** True when this deployment has a usable key from either source. */
  hasApiKey: boolean;
  keySource: KeySource;
  /** Which of the editable fields are overridden here rather than by the env. */
  overrides: {
    provider: boolean;
    model: boolean;
    systemPrompt: boolean;
    coverLetterPrompt: boolean;
  };
  /** The environment's values, so the form can show what "clear" reverts to. */
  defaults: { provider: AiProvider; model: string; keyVariable: string };
  updatedAt: string | null;
}

const SINGLETON = { id: 1 } as const;

function envKeyFor(provider: AiProvider): string | undefined {
  return {
    openai: env.OPENAI_API_KEY,
    anthropic: env.ANTHROPIC_API_KEY,
    gemini: env.GEMINI_API_KEY,
    deepseek: env.DEEPSEEK_API_KEY,
  }[provider];
}

async function readRow() {
  return prisma.aiSettings.findUnique({ where: SINGLETON });
}

export async function getSettings(): Promise<AiSettingsView> {
  const row = await readRow();

  const provider = (row?.provider as AiProvider | null) ?? env.AI_PROVIDER;
  const storedKey = decryptSecret(row?.apiKeyEncrypted);

  // A stored key that will not decrypt is reported as absent rather than as
  // present-but-broken: the fix is to save a new one, and saying "a key is set"
  // about a value nothing can read would send an admin looking elsewhere.
  if (row?.apiKeyEncrypted && storedKey === null) {
    logger.warn(
      'The stored AI API key could not be decrypted — CONFIG_ENCRYPTION_KEY or ' +
        'JWT_ACCESS_SECRET has changed since it was saved. Falling back to the environment.',
    );
  }

  const envKey = envKeyFor(provider);
  const keySource: KeySource = storedKey ? 'database' : envKey ? 'environment' : 'none';

  return {
    provider,
    model: row?.model || env.AI_MODEL || DEFAULT_MODEL[provider],
    systemPrompt: row?.systemPrompt || DEFAULT_SYSTEM_PROMPT,
    coverLetterPrompt: row?.coverLetterPrompt || DEFAULT_COVER_LETTER_PROMPT,
    hasApiKey: keySource !== 'none',
    keySource,
    overrides: {
      provider: row?.provider != null,
      model: Boolean(row?.model),
      systemPrompt: Boolean(row?.systemPrompt),
      coverLetterPrompt: Boolean(row?.coverLetterPrompt),
    },
    defaults: {
      provider: env.AI_PROVIDER,
      model: env.AI_MODEL || DEFAULT_MODEL[env.AI_PROVIDER],
      keyVariable: KEY_VARIABLE[provider],
    },
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

/**
 * A partial update. An omitted field is left alone; an explicit `null` clears
 * the override and hands that field back to the environment.
 */
export async function updateSettings(input: AiSettingsInput): Promise<AiSettingsView> {
  const data: {
    provider?: string | null;
    model?: string | null;
    systemPrompt?: string | null;
    coverLetterPrompt?: string | null;
    apiKeyEncrypted?: string | null;
  } = {};

  if ('provider' in input) data.provider = input.provider ?? null;
  if ('model' in input) data.model = input.model || null;
  if ('systemPrompt' in input) data.systemPrompt = input.systemPrompt || null;
  if ('coverLetterPrompt' in input) {
    data.coverLetterPrompt = input.coverLetterPrompt || null;
  }
  if ('apiKey' in input) {
    data.apiKeyEncrypted = input.apiKey ? encryptSecret(input.apiKey) : null;
  }

  await prisma.aiSettings.upsert({
    where: SINGLETON,
    create: { id: 1, ...data },
    update: data,
  });

  return getSettings();
}

/**
 * The provider, model and key a generation should actually use.
 *
 * The async replacement for `resolveAiConfig()` in `providers/index.ts`, which
 * reads the environment alone and stays as the fallback this builds on. Field
 * by field: a stored override wins, then the environment, then the provider's
 * documented default.
 */
export async function resolveAiConfig(userId?: string, profileId?: string): Promise<AiConfig> {
  const row = await readRow();
  const own = userId ? await userAiConfig(userId, row, profileId) : null;
  if (own) return own;

  const provider = (row?.provider as AiProvider | null) ?? env.AI_PROVIDER;
  const apiKey = decryptSecret(row?.apiKeyEncrypted) ?? envKeyFor(provider);

  if (!apiKey) {
    throw new ServiceUnavailableError(
      `No API key for ${provider}. Set one on the AI Settings screen, or set ` +
        `${KEY_VARIABLE[provider]} in the environment.`,
    );
  }

  return {
    provider,
    apiKey,
    model: row?.model || env.AI_MODEL || DEFAULT_MODEL[provider],
    timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
  };
}

/**
 * One chosen platform's config (QUESTION-GROUPS-PLAN: the AI list next to Generate): the user's
 * own key for it first, then the key saved on the AI Settings screen (when it is that platform's),
 * then the environment's. Null: no key for it anywhere (betaR's browser tab is the way then).
 */
export async function resolveAiConfigFor(
  provider: AiProvider,
  userId?: string,
  options: { peek?: boolean; profileId?: string } = {},
): Promise<AiConfig | null> {
  const row = await readRow();
  const serverProvider = (row?.provider as AiProvider | null) ?? env.AI_PROVIDER;
  const model = defaultModelOf(provider, row);
  const list = userId ? await keysToTry(userId, 'remote', provider).catch(() => []) : [];
  const own = list[0];
  if (own) {
    // `peek`: only asking whether a key exists (the AI list's "key" / "tab"), not using it.
    if (!options.peek) await markUsed(own.id, userId!);
    const pick = (await ownChoice(userId!, options.profileId)).pick(provider);
    return { provider, apiKey: own.key, keys: { userId: userId!, list }, model: pick.model ?? model, ...(pick.effort ? { effort: pick.effort } : {}), timeoutMs: env.AI_REQUEST_TIMEOUT_MS };
  }
  const stored = provider === serverProvider ? decryptSecret(row?.apiKeyEncrypted) : undefined;
  const apiKey = stored ?? envKeyFor(provider);
  return apiKey ? { provider, apiKey, model, timeoutMs: env.AI_REQUEST_TIMEOUT_MS } : null;
}

/** The platform AI Settings uses (the default of the AI list next to Generate). */
export async function serverAiProvider(): Promise<AiProvider> {
  const row = await readRow();
  return (row?.provider as AiProvider | null) ?? env.AI_PROVIDER;
}

/**
 * The user's own AI for Remote (plan 1.5): the AI they picked (`users.remoteAi`,
 * else the server's), with the key they chose for it — their own, or one a
 * Remote Admin provides. Null: they have no key for it, and the server's AI
 * Settings are used as before.
 */
async function userAiConfig(userId: string, row: Awaited<ReturnType<typeof readRow>>, profileId?: string): Promise<AiConfig | null> {
  const choice = await ownChoice(userId, profileId);
  const serverProvider = (row?.provider as AiProvider | null) ?? env.AI_PROVIDER;
  // The Profile's AI, else the user's (My API keys), else the server's.
  const provider = choice.ai ?? serverProvider;
  const list = await keysToTry(userId, 'remote', provider).catch(() => []);
  const key = list[0];
  if (!key) return null;
  await markUsed(key.id, userId);
  const pick = choice.pick(provider);
  return {
    provider,
    apiKey: key.key,
    keys: { userId, list },
    // The user's choice for this AI; else the server's model when it is the same AI, else that AI's own default.
    model: pick.model ?? defaultModelOf(provider, row),
    ...(pick.effort ? { effort: pick.effort } : {}),
    timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
  };
}

/**
 * The user's own key (or one provided to them) with the AI, model and effort
 * set for `profileId` (else their My API keys choice); null when they have no
 * key for that AI. Never the server's key: Make with an API key
 * (`maker/engine.ts`) uses the browser's AI tabs then.
 */
export async function ownAiConfig(userId: string, profileId?: string): Promise<AiConfig | null> {
  return userAiConfig(userId, await readRow(), profileId);
}

/** The model a user's own key uses for `provider` when they chose none: the server's when it is the same AI, else that AI's default. */
function defaultModelOf(provider: AiProvider, row: Awaited<ReturnType<typeof readRow>>): string {
  const serverProvider = (row?.provider as AiProvider | null) ?? env.AI_PROVIDER;
  return provider === serverProvider ? row?.model || env.AI_MODEL || DEFAULT_MODEL[provider] : DEFAULT_MODEL[provider];
}

/** Each AI's default model for a user's own key (the page shows it when they chose none). */
export async function remoteDefaultModels(): Promise<Record<AiProvider, string>> {
  const row = await readRow();
  return Object.fromEntries(AI_PROVIDERS.map((provider) => [provider, defaultModelOf(provider, row)])) as Record<AiProvider, string>;
}

/**
 * What a user's own key is set to use: the AI (the Profile's, else the user's
 * My API keys one; null: the server's), and per AI the model and effort (the
 * Profile's over the user's; null: the default). `profileId` comes with the
 * request and only chooses among the user's own settings and key, so no
 * access check is needed for it.
 */
async function ownChoice(userId: string, profileId?: string): Promise<{ ai: AiProvider | null; pick: (provider: AiProvider) => RemotePick }> {
  const [user, profile] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { remoteAi: true, remoteAiModels: true } }),
    profileId ? prisma.profile.findUnique({ where: { id: profileId }, select: { aiChoice: true } }) : null,
  ]);
  const userAi = (AI_PROVIDERS as readonly string[]).includes(user?.remoteAi ?? '') ? (user!.remoteAi as AiProvider) : null;
  const own = profileChoiceOf(profile?.aiChoice);
  return {
    ai: own.ai ?? userAi,
    pick: (provider) => overPick(own.models[provider], remotePickOf(user?.remoteAiModels, provider)),
  };
}

/**
 * The key to list a platform's catalogue with, when the caller supplied none.
 *
 * The stored key first, then the environment's — the same order a generation
 * resolves in, so the picker lists what generation would actually be able to
 * use. Returns undefined rather than throwing: `resolveApiKey` is what turns
 * "no key anywhere" into a 503 naming the variable.
 */
export async function storedApiKeyFor(provider: AiProvider): Promise<string | undefined> {
  const row = await readRow();

  // Only when the stored key belongs to the provider being asked about: a key
  // saved for OpenAI is not an Anthropic key, and sending it would produce a
  // rejection that reads like the key is wrong rather than absent.
  const storedProvider = (row?.provider as AiProvider | null) ?? env.AI_PROVIDER;
  if (storedProvider !== provider) return undefined;

  return decryptSecret(row?.apiKeyEncrypted) ?? undefined;
}

/**
 * The account's own prompts, read here rather than through
 * `user-prompts.service.ts` — that module builds its view on `getSettings`
 * above, and the resolution chain must not import its way back around.
 */
async function ownPrompts(userId: string) {
  return prisma.userAiPrompts.findUnique({
    where: { userId },
    select: { systemPrompt: true, coverLetterPrompt: true },
  });
}

/**
 * The Resume's system prompt in force for one account: the account's own
 * (`user-prompts.service.ts`), then the deployment's, then the built-in
 * default. Without an account — nothing in the app generates without one, but
 * the reader stays callable — the deployment's is the top of the chain.
 */
export async function resolveSystemPrompt(userId?: string): Promise<string> {
  const own = userId ? (await ownPrompts(userId))?.systemPrompt : undefined;
  if (own) return own;
  const row = await readRow();
  return row?.systemPrompt || DEFAULT_SYSTEM_PROMPT;
}

/** The cover letter's system prompt in force, layered the same way. Its own column, its own default. */
export async function resolveCoverLetterPrompt(userId?: string): Promise<string> {
  const own = userId ? (await ownPrompts(userId))?.coverLetterPrompt : undefined;
  if (own) return own;
  const row = await readRow();
  return row?.coverLetterPrompt || DEFAULT_COVER_LETTER_PROMPT;
}
