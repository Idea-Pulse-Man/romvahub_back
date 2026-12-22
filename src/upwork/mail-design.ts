/**
 * The email's design (PLAN.md §4, 2026-12-19): the brand's look for the style's places, the work cards (reference
 * works with pictures, and the user's portfolio), and the AI's questions — website design (from romva's email in the
 * style), free design (several designs, no style), one block of the edit tools, and Compose's words.
 */
import type { Brand } from './mail-brand.js';
import type { BrandLook, WorkCard } from './mail-styles.js';
import { heroUrl } from './mail-website.js';
import { pictureMissed, pictureOf, pictureRunning, keptPicture } from './site-picture.js';
import { ANSWER_FORMAT, type PortfolioItem, type ReferenceItem } from './proposal-text.js';

export const lookOf = (brand: Brand): BrandLook => ({
  name: brand.theme ? '' : brand.name,
  color: brand.colors.main,
  accent: brand.colors.accent,
  bg: brand.colors.bg,
  text: brand.colors.text,
  soft: brand.colors.soft,
  font: brand.font,
  buttonShape: brand.buttonShape,
  logoUrl: brand.logoUrl,
  website: brand.website,
  bookingUrl: brand.bookingUrl,
});

/** Which pictures the email shows (left out: both). */
export interface PictureChoice {
  refs: boolean;
  portfolio: boolean;
}

export function pictureChoice(value: unknown): PictureChoice {
  const saved = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return { refs: saved['refs'] !== false, portfolio: saved['portfolio'] !== false };
}

const hostOf = (url: string | null | undefined) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./i, '').toLowerCase() : null;
  } catch {
    return null;
  }
};

/** The captions (PLAN.md §4 question 7): a link in My portfolio is "My work"; any other "Similar to what you need". */
export const MY_WORK = 'My work';
export const SIMILAR = 'Similar to what you need';

/** A reference work's one line: its text without the title and the links. */
function lineOf(item: ReferenceItem): string | null {
  const line = item.text
    .split('\n')
    .slice(1)
    .map((one) => one.replace(/https?:\/\/\S+/gi, '').replace(/^[\s\-*•:—–]+|[\s\-*•:—–]+$/g, '').replace(/^(website|link|url)\s*:?\s*/i, '').trim())
    .find((one) => one.length > 12);
  return line ? line.slice(0, 140) : null;
}

/**
 * The work cards (4 at most): the ticked reference works first (their pictures are taken in the background; until
 * then a card has none and `pending` is true), then the user's portfolio projects with a picture or a link.
 */
export async function workCards(
  userId: string,
  input: { refs: ReferenceItem[]; portfolio: PortfolioItem[]; choice: PictureChoice },
): Promise<{ cards: WorkCard[]; pending: boolean }> {
  const mine = new Set(input.portfolio.map((item) => hostOf(item.link)).filter(Boolean));
  const cards: WorkCard[] = [];
  const used = new Set<string>();
  let pending = false;
  if (input.choice.refs) {
    for (const item of input.refs.slice(0, 2)) {
      const link = item.link;
      const host = hostOf(link);
      if (!link || !host || used.has(host)) continue;
      used.add(host);
      let picture = await keptPicture(userId, link);
      if (!picture && !pictureMissed(userId, link)) {
        void pictureOf(userId, link);
        pending = pending || pictureRunning(userId, link);
        picture = null;
      }
      const own = input.portfolio.find((p) => hostOf(p.link) === host);
      cards.push({
        title: item.title,
        caption: mine.has(host) ? MY_WORK : SIMILAR,
        link,
        image: own?.image ?? picture?.url ?? null,
        description: own?.description?.slice(0, 140) ?? lineOf(item),
      });
    }
  }
  if (input.choice.portfolio) {
    const withPictures = [...input.portfolio].sort((a, b) => Number(Boolean(b.image)) - Number(Boolean(a.image)));
    for (const item of withPictures) {
      if (cards.length >= 4) break;
      const host = hostOf(item.link);
      if (!item.image && !item.link) continue;
      if (host && used.has(host)) continue;
      if (host) used.add(host);
      cards.push({ title: item.title, caption: MY_WORK, link: item.link, image: item.image ?? null, description: item.description?.slice(0, 140) ?? null });
    }
  }
  return { cards: cards.slice(0, 4), pending };
}

// ------------------------------------------------------------------ the AI's questions

export interface DesignData {
  subject: string;
  letter: string;
  bidder: string | null;
  bidderCountry: string | null;
  client: string | null;
  clientLocation: string | null;
  brand: BrandLook;
  cards: WorkCard[];
}

const or = (value: string | null | undefined) => value?.trim() || 'not known';

function dataBlocks(data: DesignData): string[] {
  const brand = data.brand;
  return [
    `### The title\n${data.subject}`,
    `### The letter (keep every sentence)\n${data.letter.slice(0, 12_000)}`,
    `### The sender\n${or(data.bidder)} (sign with the name only: romva's footer adds the name and country)`,
    `### The client\n${or(data.client)}, ${or(data.clientLocation)}`,
    [
      '### The brand',
      `Main color (buttons, links): ${brand.color}; accent (headings): ${brand.accent}; background around the email: ${brand.bg}; words: ${brand.text}; soft boxes: ${brand.soft}.`,
      `Font: ${brand.font}. Buttons: ${brand.buttonShape} corners.`,
      `Logo: ${brand.logoUrl ?? 'none (use the sender\'s name in the main color)'}.`,
      `Hero background picture: ${heroUrl(brand, data.cards)} (dark: white words go over it).`,
      `Website: ${brand.website ?? 'none'}. Booking link (the call-to-action button): ${brand.bookingUrl ?? 'none (the button asks for a reply)'}.`,
    ].join('\n'),
    data.cards.length
      ? `### The works (cards; keep each caption exactly)\n${data.cards
          .map((card, i) => `${i + 1}. ${card.title} — caption "${card.caption}" — link ${card.link ?? 'none'} — picture ${card.image ?? 'none'}${card.description ? ` — ${card.description}` : ''}`)
          .join('\n')}`
      : '### The works\nNone: no work cards.',
  ];
}

/** Website design: romva's email in the style is the start; the AI makes it look like a small website. */
export function websiteQuestion(prompt: string, start: string, data: DesignData): string {
  return [
    prompt.trim(),
    ANSWER_FORMAT,
    `### Start from this email (romva made it from the style; keep its look and colors, make it better)\n${start.slice(0, 60_000)}`,
    ...dataBlocks(data),
  ].join('\n\n');
}

/** Free design: no style; `count` different designs, each after a line ===DESIGN n===. */
export function freeQuestion(prompt: string, data: DesignData, count: number): string {
  const kinds = ['a colored banner header with the title', 'the work cards high up, in a grid', 'minimal and calm, lots of white space'];
  const many = count > 1;
  return [
    prompt.trim(),
    many
      ? `Make ${count} DIFFERENT designs: ${kinds.slice(0, count).map((kind, i) => `design ${i + 1}: ${kind}`).join('; ')}. Put a line ===DESIGN 1=== before the first document, ===DESIGN 2=== before the second${count > 2 ? ', ===DESIGN 3=== before the third' : ''}. Each is a whole HTML document.`
      : 'Make one design.',
    ANSWER_FORMAT,
    ...dataBlocks(data),
  ].join('\n\n');
}

/** ✨ Ask AI on one block of the edit tools. */
export function blockQuestion(ask: string, html: string, brand: BrandLook | null): string {
  return [
    'Change this ONE block of an HTML email as asked. Keep it email-safe: inline styles, tables for layout, no scripts, no classes that need outside CSS. Keep its links and pictures. Keep the facts: never add experience, numbers, clients or links that are not in it.',
    `What to do: ${ask.trim().slice(0, 500)}`,
    brand ? `The brand: main ${brand.color}, accent ${brand.accent}, words ${brand.text}, soft ${brand.soft}, font ${brand.font}.` : null,
    'Answer with only the changed block\'s HTML (no <html> or <body>), between a line ===BEGIN=== and a line ===END===.',
    `### The block\n${html.slice(0, 20_000)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export const COMPOSE_PURPOSES = { intro: 'introduce my services', followup: 'a follow-up', thanks: 'a thank-you', other: 'what the notes say' } as const;
export type ComposePurpose = keyof typeof COMPOSE_PURPOSES;

/** Compose: the AI writes the email's words (a title line, then the letter). */
export function composeQuestion(input: {
  purpose: ComposePurpose;
  brief: string;
  names: string[];
  bidder: string | null;
  portfolio: PortfolioItem[];
  website: string | null;
  bookingUrl: string | null;
  job: { title: string; sent: string | null } | null;
}): string {
  return [
    `Write a short, friendly US-style email: ${COMPOSE_PURPOSES[input.purpose]}. Plain text, 80–160 words, short paragraphs, no bullet lists of skills, no buzzwords, one clear ask at the end. Never invent experience, numbers or clients: use only the notes and the works below.`,
    'The first line is "Title: " and the subject (under 60 characters, no clickbait). Then a blank line, then the email: start with exactly "Hi {{name}}," (romva puts each reader\'s first name there) and end with a sign-off and the sender\'s name.',
    ANSWER_FORMAT,
    `### What to say (the sender's notes)\n${input.brief.trim().slice(0, 3000) || 'none'}`,
    `### To\n${input.names.length ? `${input.names.length} people, for example ${input.names.slice(0, 3).join(', ')}` : 'not known'}`,
    `### The sender\n${or(input.bidder)}${input.website ? ` · ${input.website}` : ''}${input.bookingUrl ? ` · booking link ${input.bookingUrl}` : ''}`,
    input.portfolio.length
      ? `### The sender's works (mention one only if it fits)\n${input.portfolio
          .slice(0, 8)
          .map((item) => `- ${item.title}${item.link ? ` (${item.link})` : ''}${item.description ? `: ${item.description.slice(0, 160)}` : ''}`)
          .join('\n')}`
      : null,
    input.job ? `### It follows up on\nThe job "${input.job.title}"${input.job.sent ? `; the email sent then:\n${input.job.sent.slice(0, 3000)}` : ''}` : null,
  ]
    .filter(Boolean)
    .join('\n\n');
}
