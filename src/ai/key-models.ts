/**
 * The models one API key can use, for a model menu (Upwork → My profile → AI
 * models). With a key the menu
 * shows what that key's account can really use, asked from the AI's own model
 * list; with no key (or when the AI cannot be asked) it shows the defaults, the
 * list romva had before. A key is never in an answer or a log.
 */
import OpenAI from 'openai';
import type { Area } from '../auth/access.js';
import { keyToUse } from '../keys/key-access.js';
import { loadProvider, type AiProvider } from '../resume/providers/index.js';

export type KeyModelService = AiProvider | 'xai';

export interface KeyModelList {
  /** `key`: listed with the user's key; `default`: no key, or it could not be asked. */
  source: 'key' | 'default';
  models: string[];
  /** Why the key's list could not be read (the defaults are shown instead). */
  error?: string;
}

/** Grok's list carries image and video models next to the chat ones. */
const XAI_NOT_CHAT = /image|imagine|video|embed|vision-only/i;

async function listXai(apiKey: string): Promise<string[]> {
  const client = new OpenAI({ apiKey, baseURL: 'https://api.x.ai/v1', timeout: 20_000, maxRetries: 1 });
  const models: { id: string; created: number }[] = [];
  for await (const model of client.models.list()) {
    if (!XAI_NOT_CHAT.test(model.id)) models.push({ id: model.id, created: model.created });
  }
  return models.sort((a, b) => b.created - a.created || a.id.localeCompare(b.id)).map(({ id }) => id);
}

/** The model ids `apiKey` can use on `service`, newest first where the AI says when. */
export async function listKeyModels(service: KeyModelService, apiKey: string): Promise<string[]> {
  if (service === 'xai') return listXai(apiKey);
  const provider = await loadProvider(service);
  return (await provider.listModels(apiKey)).map((model) => model.id);
}

/** The test seam: a fake list per service instead of asking the AI. */
export const keyModelLister: { list: (service: KeyModelService, apiKey: string) => Promise<string[]> } = { list: listKeyModels };

/** Each key's list for 10 minutes: the page asks on every visit, the AI's list changes rarely. */
const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { at: number; models: string[] }>();

export function clearKeyModelCache(): void {
  cache.clear();
}

/**
 * The models the key `userId` would use for `service` in `area` can use; with
 * no key, `defaults`. The defaults that the key can also use come first, so the
 * menu opens on romva's choice; the rest of the key's models follow.
 */
export async function modelsForUser(
  userId: string,
  area: Area,
  service: KeyModelService,
  defaults: readonly string[],
  /** The key a method is set to (Upwork → AI per method); left out: the user's own or chosen one. */
  keyId?: string | null,
): Promise<KeyModelList> {
  const key = await keyToUse(userId, area, service, keyId).catch(() => null);
  if (!key) return { source: 'default', models: [...defaults] };
  let models = cache.get(key.id);
  if (!models || Date.now() - models.at > CACHE_MS) {
    try {
      models = { at: Date.now(), models: await keyModelLister.list(service, key.key) };
      cache.set(key.id, models);
    } catch (error) {
      const status = (error as { status?: unknown })?.status;
      const why = status === 401 || status === 403 ? 'the AI refused the key' : 'the AI could not be asked for its models';
      return { source: 'default', models: [...defaults], error: `Could not list this key's models (${why}): romva's defaults are shown.` };
    }
  }
  if (!models.models.length) return { source: 'default', models: [...defaults], error: "This key lists no models: romva's defaults are shown." };
  const first = defaults.filter((id) => models.models.includes(id));
  return { source: 'key', models: [...first, ...models.models.filter((id) => !first.includes(id))] };
}
