/**
 * English for what an AI wrote in another script (2026-12-07: Find people gave
 * Chinese names, titles and companies, and the user reads English only).
 * romva translates what it SHOWS — the AI is not asked to: the original stays
 * saved and is what the searches use (a Chinese name finds the Chinese pages).
 *
 * Google's free translate page does it (no key, no cost; the user's choice).
 * Each text is translated once and kept in `text_translations`, and in memory.
 * Latin-script text (English, Spanish, Vietnamese…) is never sent. When Google
 * does not answer, the original is shown, and that text is tried again later.
 */
import { createHash } from 'node:crypto';
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';

/** A letter of a script other than Latin: 王, П, ア, ع… */
const FOREIGN = /(?!\p{Script=Latin})\p{L}/u;
export const isForeign = (text: string | null | undefined): text is string => Boolean(text && FOREIGN.test(text));

/** What is sent at most: a name, a title, a company, a reason. */
const MAX_CHARS = 1000;
/** How long a page waits for new translations before it shows the originals. */
const WAIT_MS = 5000;
const TIMEOUT_MS = 8000;
/** A text Google did not translate is tried again after this. */
const RETRY_MS = 10 * 60_000;
const AT_ONCE = 4;
const MEMORY = 20_000;

/** Google's free translate page. An object so the tests can stand in for the network. */
export const translator = {
  async english(text: string): Promise<string | null> {
    // The tests never reach Google: they set their own `english`.
    if (process.env['VITEST']) return null;
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(text)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`Google Translate answered ${response.status}`);
    return englishOfAnswer(await response.json());
  },
};

/** [[["Wang Xinyi","王忻怡",…],…],null,"zh-CN"] → "Wang Xinyi". */
export function englishOfAnswer(body: unknown): string | null {
  const parts = Array.isArray(body) && Array.isArray(body[0]) ? (body[0] as unknown[]) : [];
  const text = parts
    .map((part) => (Array.isArray(part) && typeof part[0] === 'string' ? part[0] : ''))
    .join('')
    .trim();
  return text || null;
}

const known = new Map<string, string>();
const failed = new Map<string, number>();
const running = new Map<string, Promise<void>>();

const keyOf = (text: string) => createHash('sha256').update(text).digest('hex');
const clip = (text: string) => text.trim().slice(0, MAX_CHARS);

function remember(text: string, english: string) {
  if (known.size >= MEMORY) known.delete(known.keys().next().value!);
  known.set(text, english);
}

/** The English of `text` if it is known (else the text itself). */
export function english(text: string): string;
export function english(text: string | null): string | null;
export function english(text: string | null): string | null {
  if (!isForeign(text)) return text;
  return known.get(clip(text)) ?? text;
}

async function translateOne(text: string): Promise<void> {
  try {
    const out = await translator.english(text);
    if (!out || out === text) {
      failed.set(text, Date.now());
      return;
    }
    remember(text, out);
    const id = keyOf(text);
    await prisma.textTranslation.upsert({ where: { id }, create: { id, text, english: out }, update: { english: out } });
  } catch (error) {
    failed.set(text, Date.now());
    logger.warn({ why: error instanceof Error ? error.message : String(error) }, 'Google Translate: no English');
  }
}

/**
 * Makes the English of these texts known (from the table, else from Google),
 * waiting at most a few seconds: a translation still running then is kept for
 * the next time the page is read.
 *
 * `wait: false` (the Jobs list, 2026-12-29): only the saved ones are read, and the new ones are translated while
 * the page is already on its way. True: some are still being translated, so the page is worth reading again soon.
 */
export async function learnEnglish(texts: Iterable<string | null | undefined>, { wait = true }: { wait?: boolean } = {}): Promise<boolean> {
  const wanted = [...new Set([...texts].filter(isForeign).map(clip))].filter((text) => !known.has(text));
  if (wanted.length === 0) return false;
  try {
    const saved = await prisma.textTranslation.findMany({ where: { id: { in: wanted.map(keyOf) } }, select: { text: true, english: true } });
    for (const row of saved) remember(row.text, row.english);
  } catch (error) {
    logger.warn({ err: error }, 'Translations could not be read');
  }
  const now = Date.now();
  const missing = wanted.filter((text) => !known.has(text) && now - (failed.get(text) ?? 0) > RETRY_MS);
  if (missing.length === 0) return false;
  const work = (async () => {
    for (let i = 0; i < missing.length; i += AT_ONCE) {
      await Promise.all(
        missing.slice(i, i + AT_ONCE).map((text) => {
          let job = running.get(text);
          if (!job) {
            job = translateOne(text).finally(() => running.delete(text));
            running.set(text, job);
          }
          return job;
        }),
      );
    }
  })();
  if (!wait) return true;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise<void>((resolve) => (timer = setTimeout(resolve, WAIT_MS)))]);
  clearTimeout(timer);
  return missing.some((text) => running.has(text));
}

/** For the tests: forget what is known in memory. */
export function forgetEnglish(): void {
  known.clear();
  failed.clear();
}
