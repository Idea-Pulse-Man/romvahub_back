/**
 * Remote's AI on the user's own keys (Resumes, cover letters, questions, Make with an API key): when the key in
 * use fails for its own reasons (refused, no credit, too many requests), the owner's next key of that AI takes
 * over and is the default from then on, as on Upwork (`keys/key-access.ts`: `withFallback`; 2026-12-23).
 * The server's own key (AI Settings, the environment) has no other to change to.
 */
import { markUsed, withFallback } from '../keys/key-access.js';
import { prisma } from '../prisma.js';
import type { AiConfig, AiPlatform, AiProvider, ChatRequest } from '../resume/providers/index.js';

const NAME: Record<AiProvider, string> = { openai: 'OpenAI', anthropic: 'Claude', gemini: 'Gemini', deepseek: 'DeepSeek' };

const statusOf = (error: unknown) => (error as { status?: unknown } | null)?.status;
const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const NO_CREDIT = /no credit|no balance|credit balance|insufficient|quota|billing|usage limit/i;

/** A key that cannot be used now (refused, no credit): every call with it would fail the same way. */
export function keyUnusable(error: unknown): boolean {
  const status = statusOf(error);
  if (status === 401 || status === 402 || status === 403) return true;
  return NO_CREDIT.test(textOf(error)) || /refused the API key|api key not valid|invalid api key|may not use/i.test(textOf(error));
}

/** Why another key should be tried, in words for the key's page. Null: not the key's fault. */
export function configKeyProblem(error: unknown, provider: AiProvider): string | null {
  const limited = statusOf(error) === 429 || /too many requests/i.test(textOf(error));
  if (!limited && !keyUnusable(error)) return null;
  const name = NAME[provider];
  if (statusOf(error) === 402 || NO_CREDIT.test(textOf(error))) return `The ${name} API account has no credit left, or its limit is reached.`;
  if (limited) return `${name}: too many requests.`;
  return `${name} refused the API key, or it may not be used for this.`;
}

/** Runs `work` with the config's key and, while a key fails, with its owner's next ones. */
export async function onConfigKeys<T>(config: AiConfig, work: (config: AiConfig) => Promise<T>): Promise<T> {
  if (!config.keys?.list.length) return work(config);
  const { result, key, failed } = await withFallback(
    config.keys.list,
    (one) => work({ ...config, apiKey: one.key }),
    (error) => configKeyProblem(error, config.provider),
  );
  if (failed.length) await markUsed(key.id, config.keys.userId);
  // It works: an old problem said on it is over.
  await prisma.userServiceKey.updateMany({ where: { id: key.id, problem: { not: null } }, data: { problem: null } });
  return result;
}

/** A reply in pieces, as `platform.chat`. The key can change only before the first piece: nothing is said twice. */
export async function* chatOnKeys(platform: Pick<AiPlatform, 'chat'>, config: AiConfig, request: ChatRequest): AsyncGenerator<string> {
  const { pieces, first } = await onConfigKeys(config, async (one) => {
    const pieces = platform.chat(one, request)[Symbol.asyncIterator]();
    return { pieces, first: await pieces.next() };
  });
  try {
    for (let piece = first; !piece.done; piece = await pieces.next()) yield piece.value;
  } finally {
    await pieces.return?.();
  }
}
