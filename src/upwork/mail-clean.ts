/**
 * Every AI-made or hand-edited email is cleaned before it is shown or sent (PLAN.md §4 part A, 2026-12-19): no
 * scripts, forms, frames, video or outside CSS; no event handlers or script links; https pictures; romva's footer
 * taken out (romva adds it again, always). Plus the checks the HTML Style tab shows (size, links, pictures) and the
 * words the AI added to the letter.
 */
import * as cheerio from 'cheerio';

const DROP = 'script, iframe, frame, frameset, object, embed, applet, form, input, select, textarea, video, audio, source, track, base, link[rel~="stylesheet" i], link[rel~="preload" i], link[rel~="import" i], meta[http-equiv="refresh" i]';

/** The email, safe to send (a whole document; a piece is put into one). */
export function cleanEmailHtml(html: string): string {
  const $ = cheerio.load(String(html ?? ''));
  $(DROP).remove();
  $('[data-romva-footer]').remove();
  $('*').each((_, node) => {
    if (node.type !== 'tag') return;
    for (const name of Object.keys(node.attribs ?? {})) {
      const value = node.attribs[name] ?? '';
      if (/^on/i.test(name) || name === 'srcdoc' || name === 'formaction') delete node.attribs[name];
      // The edit tools' CSS inliner writes background="none" (a mail app may try to load "none" as a picture).
      else if (name === 'background' && /^\s*none\s*$/i.test(value)) delete node.attribs[name];
      else if (/^(href|src|action|background|poster|xlink:href)$/i.test(name) && /^\s*(javascript|vbscript|data(?!:image\/(png|jpe?g|gif);))\s*:/i.test(value)) delete node.attribs[name];
      else if (name === 'src' && node.name === 'img' && /^http:\/\//i.test(value)) node.attribs[name] = value.replace(/^http:/i, 'https:');
      else if (name === 'style' && /expression\s*\(|url\s*\(\s*['"]?\s*javascript:/i.test(value)) delete node.attribs[name];
    }
  });
  // GrapesJS and the AI may leave these behind.
  $('[data-gjs-type], [data-gjs-highlightable]').each((_, node) => {
    if (node.type !== 'tag') return;
    for (const name of Object.keys(node.attribs ?? {})) if (name.startsWith('data-gjs')) delete node.attribs[name];
  });
  let out = $.html();
  if (!/^\s*<!doctype/i.test(out)) out = `<!doctype html>\n${out}`;
  return out;
}

/** romva's footer taken out (the edit tools and the AI work without it). */
export function withoutFooter(html: string): string {
  const $ = cheerio.load(String(html ?? ''));
  $('[data-romva-footer]').remove();
  return $.html();
}

export interface EmailChecks {
  /** The size in bytes (Gmail cuts an email after 102 KB). */
  bytes: number;
  /** Things to fix: shown in yellow, never blocking. */
  warnings: string[];
  /** Fine: shown with a tick. */
  fine: string[];
}

export const GMAIL_CLIP = 102 * 1024;

export function emailChecks(html: string): EmailChecks {
  const bytes = Buffer.byteLength(html, 'utf8');
  const $ = cheerio.load(html);
  const warnings: string[] = [];
  const fine: string[] = [];
  const kb = (n: number) => `${Math.round(n / 1024)} KB`;
  if (bytes > GMAIL_CLIP) warnings.push(`Gmail cuts emails over 102 KB: this one is ${kb(bytes)}.`);
  else fine.push(`${kb(bytes)} of Gmail's 102 KB`);
  const images = $('img').toArray();
  const noAlt = images.filter((img) => img.type === 'tag' && !img.attribs['alt']?.trim()).length;
  if (noAlt) warnings.push(`${noAlt} picture${noAlt > 1 ? 's have' : ' has'} no alt text (shown when pictures are off).`);
  if (images.length > 4) warnings.push(`${images.length} pictures: emails with many pictures land in Promotions more often.`);
  else if (images.length) fine.push(`${images.length} picture${images.length > 1 ? 's' : ''}`);
  const links = $('a[href]').toArray().map((a) => (a.type === 'tag' ? (a.attribs['href'] ?? '') : ''));
  const http = links.filter((href) => /^http:\/\//i.test(href)).length;
  if (http) warnings.push(`${http} link${http > 1 ? 's are' : ' is'} http, not https.`);
  else if (links.length) fine.push('links https');
  const web = links.filter((href) => /^https?:/i.test(href)).length;
  if (web > 8) warnings.push(`${web} links: fewer links look less like marketing.`);
  if (/<img[^>]+src=["']\s*(?!https:|\/api\/upwork\/mail-images)/i.test(html)) warnings.push('A picture is not an https link: most mail apps will not show it.');
  return { bytes, warnings, fine };
}

const norm = (text: string) =>
  text
    .toLowerCase()
    .replace(/&[a-z]+;|&#\d+;/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * The words in the AI's email that are not in the letter or the data it was given (headings, button labels): shown
 * under the preview, so the user can check them.
 */
export function addedWords(html: string, known: Array<string | null | undefined>): string[] {
  const $ = cheerio.load(html);
  $('style, script, head, [data-romva-footer]').remove();
  const knownText = ` ${known.filter(Boolean).map((text) => norm(String(text))).join(' ')} `;
  const pieces = new Set<string>();
  const texts: string[] = [];
  $('body *')
    .contents()
    .each((_, node) => {
      if (node.type === 'text') texts.push(node.data ?? '');
    });
  for (const piece of [...texts, ...$('img[alt]').map((_, img) => $(img).attr('alt') ?? '').get()]) {
    const text = piece.replace(/\s+/g, ' ').trim();
    const words = norm(text);
    if (!words || words.length < 2) continue;
    if (knownText.includes(` ${words} `)) continue;
    pieces.add(text.slice(0, 120));
    if (pieces.size >= 20) break;
  }
  return [...pieces];
}

/**
 * "Save as my default style" (user, 2026-12-20): an email made for one job turned back into a style: the letter's
 * blocks become one {{body}}, the title {{title}}, the sender's name {{bidder}}; romva's footer is left out (it is
 * added again). Null: the letter was not found in it.
 */
export function styleFromEmail(html: string, parts: { letter: string; subject: string | null; bidder: string | null }): string | null {
  const $ = cheerio.load(withoutFooter(cleanEmailHtml(html)));
  const letter = ` ${norm(parts.letter)} `;
  const inLetter = (text: string) => {
    const words = norm(text);
    return words.length >= 12 && letter.includes(` ${words} `);
  };
  // The biggest pieces of the page that are only letter text.
  const blocks = $('body *')
    .toArray()
    .filter((node) => node.type === 'tag' && !['style', 'script', 'head', 'title'].includes(node.name) && inLetter($(node).text()))
    .filter((node, _i, all) => !all.some((other) => other !== node && $(other).find(node as never).length > 0));
  const covered = blocks.reduce((sum, node) => sum + norm($(node).text()).length, 0);
  if (!blocks.length || covered < norm(parts.letter).length * 0.5) return null;

  const BODY = '{{body}}';
  const putBody = (node: (typeof blocks)[number]) => {
    if (node.type !== 'tag') return;
    if (['p', 'span', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'b', 'strong', 'em', 'i', 'font'].includes(node.name)) $(node).replaceWith(BODY);
    else $(node).html(BODY);
  };
  if (blocks.length === 1) putBody(blocks[0]!);
  else {
    // Their nearest common box: from the child holding the first block to the child holding the last, one {{body}}.
    const chain = (node: (typeof blocks)[number]) => [node, ...$(node).parents().toArray()];
    const first = chain(blocks[0]!);
    const common = first.find((box) => blocks.every((node) => node === box || $(box).find(node as never).length > 0))!;
    const kids = $(common).children().toArray();
    const holder = (node: (typeof blocks)[number]) => kids.findIndex((kid) => kid === node || $(kid).find(node as never).length > 0);
    const from = holder(blocks[0]!);
    const to = holder(blocks[blocks.length - 1]!);
    putBody(blocks[0]!);
    for (const kid of kids.slice(from + 1, to + 1)) $(kid).remove();
    for (const node of blocks.slice(1)) $(node).remove();
  }

  // The title and the sender's name where they stand alone.
  const swap = (value: string | null, place: string) => {
    const want = value?.replace(/\s+/g, ' ').trim();
    if (!want) return;
    $('title, body *')
      .contents()
      .each((_, node) => {
        if (node.type === 'text' && (node.data ?? '').replace(/\s+/g, ' ').trim() === want) node.data = place;
      });
  };
  swap(parts.subject, '{{title}}');
  swap(parts.bidder, '{{bidder}}');
  let out = $.html();
  if (!/^\s*<!doctype/i.test(out)) out = `<!doctype html>\n${out}`;
  return out;
}
