/**
 * Brand styles (PLAN.md §4 parts A and E, 2026-12-19): the logo, colors, font, button shape, header, website and
 * booking link every email style and the AI follow. romva has ready color sets ("themes"); a user makes their own by
 * hand, with the AI from a description, or from their website. One of theirs is ★: new jobs use it; none: Classic.
 */
import * as cheerio from 'cheerio';
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { fetchJobPage } from '../jobs/fetch-page.js';
import { prisma } from '../prisma.js';
import { colorsIn, contrast, normalColor } from './mail-colors.js';
import { imageIdOf } from './mail-images.js';
import { pictureTakers } from './site-picture.js';
import { saveImage } from './mail-images.js';

export interface BrandColors {
  /** Buttons, links, the header bar. */
  main: string;
  /** Headings, a second color. */
  accent: string;
  /** Around the email. */
  bg: string;
  /** The words. */
  text: string;
  /** Soft boxes (cards, quotes). */
  soft: string;
}

export const BUTTON_SHAPES = ['round', 'square', 'pill'] as const;
export const HEADERS = ['left', 'center', 'banner'] as const;
export type ButtonShape = (typeof BUTTON_SHAPES)[number];
export type HeaderKind = (typeof HEADERS)[number];

/** Fonts every mail app has (a stack each). */
export const FONTS = [
  'Arial, Helvetica, sans-serif',
  "'Segoe UI', Tahoma, Arial, sans-serif",
  'Verdana, Geneva, sans-serif',
  "'Trebuchet MS', Arial, sans-serif",
  "Helvetica, 'Helvetica Neue', Arial, sans-serif",
  "Georgia, 'Times New Roman', serif",
  "'Courier New', Courier, monospace",
] as const;

export interface Brand {
  /** "theme:classic", or the user's brand style id. */
  key: string;
  name: string;
  colors: BrandColors;
  font: string;
  buttonShape: ButtonShape;
  header: HeaderKind;
  logoUrl: string | null;
  website: string | null;
  bookingUrl: string | null;
  theme: boolean;
  isDefault: boolean;
}

const theme = (key: string, name: string, colors: BrandColors, font: string, buttonShape: ButtonShape = 'round', header: HeaderKind = 'left'): Brand => ({
  key: `theme:${key}`,
  name,
  colors,
  font,
  buttonShape,
  header,
  logoUrl: null,
  website: null,
  bookingUrl: null,
  theme: true,
  isDefault: false,
});

export const THEMES: Brand[] = [
  theme('classic', 'Classic blue', { main: '#2563eb', accent: '#1e3a8a', bg: '#f3f4f6', text: '#1f2937', soft: '#eff6ff' }, FONTS[0]),
  theme('fintech', 'Fintech blue', { main: '#1e40af', accent: '#0369a1', bg: '#f1f5f9', text: '#0f172a', soft: '#e0f2fe' }, FONTS[1], 'round', 'banner'),
  theme('forest', 'Forest', { main: '#15803d', accent: '#14532d', bg: '#f0fdf4', text: '#1c2b22', soft: '#dcfce7' }, FONTS[2]),
  theme('sunset', 'Sunset', { main: '#ea580c', accent: '#9f1239', bg: '#fff7ed', text: '#292524', soft: '#ffedd5' }, FONTS[3], 'pill', 'banner'),
  theme('violet', 'Violet', { main: '#7c3aed', accent: '#5b21b6', bg: '#faf5ff', text: '#1f1633', soft: '#ede9fe' }, FONTS[1], 'pill', 'center'),
  theme('mono', 'Mono', { main: '#111827', accent: '#374151', bg: '#f9fafb', text: '#111827', soft: '#f3f4f6' }, FONTS[4], 'square'),
  theme('dark', 'Dark', { main: '#6366f1', accent: '#22d3ee', bg: '#0b1120', text: '#e5e7eb', soft: '#1e293b' }, FONTS[0], 'round', 'banner'),
];

export const DEFAULT_THEME = THEMES[0]!;

type Row = NonNullable<Awaited<ReturnType<typeof prisma.upworkBrandStyle.findUnique>>>;

function colorsOf(value: unknown, base: BrandColors = DEFAULT_THEME.colors): BrandColors {
  const saved = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const pick = (key: keyof BrandColors) => (typeof saved[key] === 'string' ? normalColor(saved[key]) : null) ?? base[key];
  return { main: pick('main'), accent: pick('accent'), bg: pick('bg'), text: pick('text'), soft: pick('soft') };
}

const brandOfRow = (row: Row): Brand => ({
  key: row.id,
  name: row.name,
  colors: colorsOf(row.colors),
  font: row.font,
  buttonShape: (BUTTON_SHAPES as readonly string[]).includes(row.buttonShape) ? (row.buttonShape as ButtonShape) : 'round',
  header: (HEADERS as readonly string[]).includes(row.header) ? (row.header as HeaderKind) : 'left',
  logoUrl: row.logoUrl,
  website: row.website,
  bookingUrl: row.bookingUrl,
  theme: false,
  isDefault: row.isDefault,
});

export async function listBrands(userId: string): Promise<{ themes: Brand[]; mine: Brand[]; defaultKey: string }> {
  const rows = await prisma.upworkBrandStyle.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
  const mine = rows.map(brandOfRow);
  return { themes: THEMES, mine, defaultKey: mine.find((brand) => brand.isDefault)?.key ?? DEFAULT_THEME.key };
}

/** A brand by its key, for this user; null or unknown: their ★ one, else Classic blue. */
export async function brandOf(userId: string, key: string | null | undefined): Promise<Brand> {
  const found = THEMES.find((one) => one.key === key);
  if (found) return found;
  if (key && /^[0-9a-f-]{36}$/i.test(key)) {
    const row = await prisma.upworkBrandStyle.findFirst({ where: { id: key, userId } });
    if (row) return brandOfRow(row);
  }
  const star = await prisma.upworkBrandStyle.findFirst({ where: { userId, isDefault: true } });
  return star ? brandOfRow(star) : DEFAULT_THEME;
}

export interface BrandInput {
  name?: string;
  colors?: Partial<BrandColors>;
  font?: string;
  buttonShape?: string;
  header?: string;
  logoUrl?: string | null;
  website?: string | null;
  bookingUrl?: string | null;
}

function link(value: string | null | undefined, what: string, httpsOnly = false): string | null {
  const text = value?.trim();
  if (!text) return null;
  // romva's own picture links may be relative on a local server.
  if (imageIdOf(text) && text.startsWith('/')) return text;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new BadRequestError(`The ${what} is not a link.`);
  }
  if (httpsOnly && url.protocol !== 'https:') throw new BadRequestError(`The ${what} must be an https link (mail apps hide http pictures).`);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new BadRequestError(`The ${what} must be an http(s) link.`);
  return url.toString();
}

function dataOf(input: BrandInput, base: Brand) {
  const colors = colorsOf({ ...base.colors, ...input.colors }, base.colors);
  return {
    name: (input.name ?? base.name).trim().slice(0, 60) || 'My brand',
    colors: { ...colors },
    font: (input.font ?? base.font).trim().slice(0, 120) || DEFAULT_THEME.font,
    buttonShape: (BUTTON_SHAPES as readonly string[]).includes(input.buttonShape ?? '') ? input.buttonShape! : base.buttonShape,
    header: (HEADERS as readonly string[]).includes(input.header ?? '') ? input.header! : base.header,
    logoUrl: input.logoUrl !== undefined ? link(input.logoUrl, 'logo', true) : base.logoUrl,
    website: input.website !== undefined ? link(input.website, 'website') : base.website,
    bookingUrl: input.bookingUrl !== undefined ? link(input.bookingUrl, 'booking link') : base.bookingUrl,
  };
}

export async function addBrand(userId: string, input: BrandInput) {
  const count = await prisma.upworkBrandStyle.count({ where: { userId } });
  if (count >= 30) throw new BadRequestError('30 brand styles at most: delete one first.');
  await prisma.upworkBrandStyle.create({ data: { userId, ...dataOf(input, DEFAULT_THEME), isDefault: count === 0 } });
  return listBrands(userId);
}

async function ownRow(userId: string, id: string): Promise<Row> {
  const row = await prisma.upworkBrandStyle.findFirst({ where: { id, userId } });
  if (!row) throw new NotFoundError('No such brand style of yours.');
  return row;
}

export async function changeBrand(userId: string, id: string, input: BrandInput) {
  const row = await ownRow(userId, id);
  await prisma.upworkBrandStyle.update({ where: { id }, data: dataOf(input, brandOfRow(row)) });
  return listBrands(userId);
}

/** Deletes a brand style; jobs that used it go back to the ★ one (or Classic). */
export async function removeBrand(userId: string, id: string) {
  const row = await ownRow(userId, id);
  await prisma.upworkBrandStyle.delete({ where: { id } });
  if (row.isDefault) {
    const next = await prisma.upworkBrandStyle.findFirst({ where: { userId }, orderBy: { createdAt: 'asc' } });
    if (next) await prisma.upworkBrandStyle.update({ where: { id: next.id }, data: { isDefault: true } });
  }
  return listBrands(userId);
}

/** ★ one of the user's brand styles; a theme key: none (Classic blue, or that theme copied first by the page). */
export async function starBrand(userId: string, id: string | null) {
  if (id) await ownRow(userId, id);
  await prisma.$transaction([
    prisma.upworkBrandStyle.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } }),
    ...(id ? [prisma.upworkBrandStyle.update({ where: { id }, data: { isDefault: true } })] : []),
  ]);
  return listBrands(userId);
}

/** What is hard to read in a brand (white button words on its main color, words on its background). */
export function brandWarnings(brand: Pick<Brand, 'colors'>): string[] {
  const out: string[] = [];
  if (contrast(brand.colors.text, brand.colors.bg) < 4.5 && contrast(brand.colors.text, '#ffffff') < 4.5) out.push('The words are hard to read on this background.');
  if (contrast('#ffffff', brand.colors.main) < 3) out.push('White button words are hard to read on the main color.');
  return out;
}

// ------------------------------------------------------------------ from a website, and the AI's brand

export interface SiteLook {
  url: string;
  title: string | null;
  themeColor: string | null;
  colors: string[];
  /** The site's logo or share picture, kept as a mail picture (null: none). */
  logoUrl: string | null;
}

const greyish = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return Math.max(r!, g!, b!) - Math.min(r!, g!, b!) < 18;
};

/** Reads a website's look for free: its title, theme color, main colors and logo. */
export async function readSiteLook(userId: string, raw: string): Promise<SiteLook> {
  const url = link(raw, 'website')!;
  const page = await fetchJobPage(url);
  const $ = cheerio.load(page.html);
  const css = [$('style').text(), ...$('[style]').map((_, el) => $(el).attr('style') ?? '').get()].join('\n');
  const themeColor = normalColor($('meta[name="theme-color"]').attr('content') ?? '');
  const colors = colorsIn(css)
    .map((one) => one.color)
    .filter((color) => !greyish(color))
    .slice(0, 6);
  const logoHref =
    $('link[rel="apple-touch-icon"]').attr('href') ??
    $('meta[property="og:image"]').attr('content') ??
    $('img[class*="logo" i], img[alt*="logo" i], img[src*="logo" i]').first().attr('src') ??
    null;
  let logoUrl: string | null = null;
  if (logoHref) {
    try {
      const bytes = await pictureTakers.download(new URL(logoHref, page.finalUrl).toString());
      logoUrl = (await saveImage(userId, bytes)).url;
    } catch {
      logoUrl = null;
    }
  }
  return { url: page.finalUrl, title: $('title').first().text().trim().slice(0, 120) || null, themeColor, colors, logoUrl };
}

/** The question for "✨ Make with AI": a brand style as JSON, from a description and/or a website's look. */
export function brandQuestion(input: { describe: string | null; site: SiteLook | null }): string {
  return [
    'Make a brand style for HTML emails (cold emails to clients). Answer with ONLY one JSON object, no other text:',
    '{"name": "2-3 words", "colors": {"main": "#rrggbb (buttons, links)", "accent": "#rrggbb (headings)", "bg": "#rrggbb (around the email, light)", "text": "#rrggbb (words, dark)", "soft": "#rrggbb (soft boxes)"}, "font": "one of the fonts below", "buttonShape": "round|square|pill", "header": "left|center|banner", "why": "one line"}',
    'Rules: the words must be easy to read on bg (contrast 7:1 or more) and white button words on main (4.5:1 or more). Calm, professional colors that look trustworthy.',
    `Fonts: ${FONTS.join(' | ')}`,
    input.describe ? `What the user wants: ${input.describe.trim().slice(0, 600)}` : null,
    input.site
      ? `Their website ${input.site.url}${input.site.title ? ` ("${input.site.title}")` : ''}: theme color ${input.site.themeColor ?? 'none'}, colors used ${input.site.colors.join(', ') || 'none found'}. Follow the website's colors.`
      : null,
  ]
    .filter(Boolean)
    .join('\n\n');
}
