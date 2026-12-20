/**
 * The website look made by romva itself (the user, 2026-12-20: "where is the background image, and why don't make
 * section… just make website for send the email"): no AI, free, the letter's words kept.
 *
 * - {{hero}} / {{heroBare}}: a big header with a background picture (the first work card's picture blurred and tinted
 *   with the brand's colors, else an abstract picture in the brand's colors), the title, the greeting and the first
 *   paragraph in white over it. {{heroBare}} leaves the logo out (the style shows it elsewhere).
 * - {{sections}} / {{sectionBoxes}}: the rest of the letter split into sections with short headings — the work done
 *   before (with the work cards), how it would be built, the plan and milestones (a numbered timeline), and the next
 *   step (a colored band with the booking button) — then the sign-off and the sender's name. {{sections}} are full
 *   width, white and soft by turns; {{sectionBoxes}} are white boxes on the page's background.
 *
 * The background pictures are made here (sharp) and served at a public link, like the other mail pictures.
 */
import { Router } from 'express';
import sharp from 'sharp';
import { prisma } from '../prisma.js';
import { imageIdOf, mailPublic } from './mail-images.js';
import { cardsHtml, escapeHtml, linkify, type BrandLook, type EmailParts, type WorkCard } from './mail-styles.js';
import { isSignOff, withoutSignerName } from './proposal-text.js';

// ------------------------------------------------------------------ the letter in sections

export type SectionKind = 'work' | 'approach' | 'plan' | 'next';

export interface LetterSections {
  greeting: string | null;
  /** The first paragraph (shown in the hero). */
  lead: string | null;
  sections: Array<{ kind: SectionKind; paragraphs: string[] }>;
  /** "Best Regards," (and anything after it but the sender's name). */
  signoff: string | null;
}

/** The headings romva adds (the only words that are not the letter's). */
export const SECTION_HEADINGS: Record<SectionKind, string> = {
  work: 'Relevant work',
  approach: "How I'd build it",
  plan: 'Plan and milestones',
  next: 'Next step',
};

const GREETING = /^(hi|hello|hey|dear|greetings|good (morning|afternoon|evening))\b[^\n]{0,70}$/i;
const STEP_LINE = /^[ \t]*[*_]*(milestone|phase|step|stage|week|sprint|month)\s*(\d+)[*_]*\s*(?:\(([^)\n]*)\))?[*_]*\s*[:.\-–—]\s*([\s\S]+)$/i;
const PLAN = /\bmilestones?\b|^[ \t]*[*_]*(phase|step|stage|week|sprint|month)\s*\d|^[ \t]*(total|budget|timeline|estimate|cost|price)\b/im;
const WORK =
  /https?:\/\/|\b(previously|i(?:'ve| have)?\s+(?:also\s+)?(?:built|worked on|developed|delivered|launched|shipped|created|designed|led)|similar (?:to|project|platform|app|product)|is similar|portfolio|case study|recently (?:built|worked|delivered))\b/i;
const NEXT =
  /\b(call|chat|meet|available|availability|happy to|glad to|let me know|look(?:ing)? forward|reply|discuss|talk|schedule|questions?|start (?:right away|immediately|today|this week|tomorrow))\b|\?\s*$/i;

/** The letter split into the greeting, the hero's paragraph, sections and the sign-off. */
export function splitLetter(letter: string): LetterSections {
  const paragraphs = letter
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n{2,}/)
    .map((one) => one.trim())
    .filter(Boolean);
  let greeting: string | null = null;
  if (paragraphs.length) {
    const [line, ...rest] = paragraphs[0]!.split('\n');
    if (GREETING.test(line!.trim())) {
      greeting = line!.trim();
      if (rest.join('\n').trim()) paragraphs[0] = rest.join('\n').trim();
      else paragraphs.shift();
    }
  }
  let signoff: string | null = null;
  if (paragraphs.length && isSignOff(paragraphs[paragraphs.length - 1]!.split('\n')[0]!)) signoff = paragraphs.pop()!;

  let lead: string | null = null;
  if (paragraphs.length && !PLAN.test(paragraphs[0]!) && !STEP_LINE.test(paragraphs[0]!)) lead = paragraphs.shift()!;

  // The asks at the end: the next step.
  const next: string[] = [];
  while (paragraphs.length > 1 && next.length < 3 && NEXT.test(paragraphs[paragraphs.length - 1]!) && !STEP_LINE.test(paragraphs[paragraphs.length - 1]!)) {
    next.unshift(paragraphs.pop()!);
  }

  const sections: LetterSections['sections'] = [];
  for (const paragraph of paragraphs) {
    const kind: SectionKind = PLAN.test(paragraph) || STEP_LINE.test(paragraph) ? 'plan' : WORK.test(paragraph) ? 'work' : 'approach';
    const last = sections[sections.length - 1];
    // A short line between two of a kind ("The model is similar to yours.") stays with them.
    if (last && last.kind === kind) last.paragraphs.push(paragraph);
    else sections.push({ kind, paragraphs: [paragraph] });
  }
  if (next.length) sections.push({ kind: 'next', paragraphs: next });
  return { greeting, lead, sections, signoff };
}

// ------------------------------------------------------------------ HTML

const TABLE = 'role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';
const radiusOf = (shape: BrandLook['buttonShape']) => (shape === 'square' ? '2px' : shape === 'pill' ? '24px' : '8px');

/** A paragraph's text as HTML (links clickable in `link` color, line breaks kept). */
function textHtml(text: string, link: string): string {
  return linkify(escapeHtml(text))
    .replace(/style="color:#1a56db;"/g, `style="color:${escapeHtml(link)};"`)
    .replace(/\n/g, '<br>');
}

/** One paragraph: a link line as a link button, bullet lines as a list, milestone lines as a timeline, else a paragraph. */
function paragraphHtml(paragraph: string, brand: BrandLook, light: boolean): string {
  const color = light ? '#ffffff' : brand.color;
  const text = light ? '#ffffff' : brand.text;
  const linkLine = /^([^:\n]{1,40}):\s*(https?:\/\/\S+?)[.,;]?$/.exec(paragraph);
  if (linkLine) {
    const [, label, url] = linkLine;
    let host = url!;
    try {
      host = new URL(url!).hostname.replace(/^www\./i, '');
    } catch {
      /* the link as written */
    }
    return (
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px 0;"><tr>` +
      `<td style="border:2px solid ${escapeHtml(color)};border-radius:${radiusOf(brand.buttonShape)};">` +
      `<a href="${escapeHtml(url!)}" style="display:inline-block;padding:9px 16px;font-family:${escapeHtml(brand.font)};font-size:14px;font-weight:bold;color:${escapeHtml(color)};text-decoration:none;">` +
      `${escapeHtml(label!.trim())} · ${escapeHtml(host)} &#8599;</a></td></tr></table>`
    );
  }
  const lines = paragraph.split('\n');
  if (lines.every((line) => STEP_LINE.test(line))) return lines.map((line) => stepHtml(line, brand, light)).join('');
  const bullets = lines.filter((line) => /^[ \t]*([-•*]|\d+[.)])\s+/.test(line));
  if (lines.length > 1 && bullets.length >= lines.length - 1) {
    const intro = bullets.length < lines.length ? lines[0]! : null;
    const rows = lines
      .filter((line) => line !== intro)
      .map(
        (line) =>
          `<tr><td valign="top" style="width:22px;padding:2px 0 8px 0;font-weight:bold;color:${escapeHtml(color)};">&#10003;</td>` +
          `<td style="padding:0 0 8px 0;color:${escapeHtml(text)};">${textHtml(line.replace(/^[ \t]*([-•*]|\d+[.)])\s+/, ''), color)}</td></tr>`,
      )
      .join('');
    return `${intro ? `<p style="margin:0 0 10px 0;">${textHtml(intro, color)}</p>` : ''}<table ${TABLE} style="margin:0 0 10px 0;">${rows}</table>`;
  }
  return `<p style="margin:0 0 14px 0;">${textHtml(paragraph, color)}</p>`;
}

/** "Milestone 1 ($3,500, 2 weeks): …" as a numbered row of the timeline. */
function stepHtml(line: string, brand: BrandLook, light: boolean): string {
  const match = STEP_LINE.exec(line)!;
  const [, word, n, meta, rest] = match;
  const chips = (meta ?? '')
    .split(/;|,\s+/)
    .map((one) => one.trim())
    .filter(Boolean)
    .map(
      (one) =>
        `<span style="display:inline-block;margin:0 6px 4px 0;padding:2px 10px;border-radius:12px;background:${light ? '#ffffff' : escapeHtml(brand.soft)};color:${escapeHtml(brand.accent)};font-size:12px;font-weight:bold;">${escapeHtml(one)}</span>`,
    )
    .join('');
  const name = `${word!.charAt(0).toUpperCase()}${word!.slice(1).toLowerCase()} ${n}`;
  return (
    `<table ${TABLE} style="margin:0 0 12px 0;"><tr>` +
    `<td valign="top" width="44" style="width:44px;padding:0;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" width="34" height="34" bgcolor="${escapeHtml(brand.color)}" ` +
    `style="width:34px;height:34px;border-radius:17px;background:${escapeHtml(brand.color)};color:#ffffff;font-family:${escapeHtml(brand.font)};font-size:15px;font-weight:bold;">${escapeHtml(n!)}</td></tr></table></td>` +
    `<td valign="top" style="padding:0 0 0 4px;border-bottom:1px solid ${light ? '#ffffff' : '#e5e7eb'};padding-bottom:12px;">` +
    `<div style="font-size:16px;font-weight:bold;color:${light ? '#ffffff' : escapeHtml(brand.accent)};margin:4px 0 6px 0;">${escapeHtml(name)}</div>` +
    (chips ? `<div style="margin:0 0 4px 0;">${chips}</div>` : '') +
    `<div>${textHtml(rest!.trim(), light ? '#ffffff' : brand.color)}</div>` +
    `</td></tr></table>`
  );
}

/** A white button on the colored band. */
function lightButton(label: string, href: string, brand: BrandLook): string {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 16px 0;"><tr>` +
    `<td align="center" bgcolor="#ffffff" style="border-radius:${radiusOf(brand.buttonShape)};background:#ffffff;">` +
    `<a href="${escapeHtml(href)}" style="display:inline-block;padding:13px 24px;font-family:${escapeHtml(brand.font)};font-size:15px;font-weight:bold;color:${escapeHtml(brand.color)};text-decoration:none;border-radius:${radiusOf(brand.buttonShape)};">${escapeHtml(label)}</a>` +
    `</td></tr></table>`
  );
}

/** The sign-off and the sender (name in bold, country under it). */
function signatureHtml(signoff: string | null, parts: EmailParts, light: boolean): string {
  const muted = light ? '#ffffff' : '#6b7280';
  const name = parts.bidder?.trim();
  return (
    (signoff ? `<p style="margin:${name ? '8px 0 2px 0' : '8px 0 0 0'};">${escapeHtml(signoff).replace(/\n/g, '<br>')}</p>` : '') +
    (name ? `<p style="margin:0;font-weight:bold;">${escapeHtml(name)}</p>` : '') +
    (parts.bidderCountry?.trim() ? `<p style="margin:0;color:${muted};font-size:13px;">${escapeHtml(parts.bidderCountry.trim())}</p>` : '')
  );
}

/**
 * The letter after the hero as sections. `boxed`: white boxes with gaps on the page's background; else full width,
 * white and soft by turns. `withCards`: the work cards go in the work section (the style has no {{portfolio}}).
 */
export function sectionsHtml(parts: EmailParts, brand: BrandLook, options: { boxed: boolean; withCards: boolean }): string {
  const letter = withoutSignerName(parts.letter, parts.bidder) ?? parts.letter;
  const split = splitLetter(letter);
  const sections = split.sections.map((one) => ({ ...one, paragraphs: [...one.paragraphs] }));
  const cards: WorkCard[] = options.withCards ? (parts.cards ?? []) : [];
  const work = sections.findIndex((one) => one.kind === 'work');
  if (cards.length && work < 0) {
    const at = sections.findIndex((one) => one.kind === 'next' || one.kind === 'plan');
    sections.splice(at < 0 ? sections.length : at, 0, { kind: 'work', paragraphs: [] });
  }
  if (!sections.some((one) => one.kind === 'next') && brand.bookingUrl) sections.push({ kind: 'next', paragraphs: [] });

  const font = escapeHtml(brand.font);
  const seen = new Set<SectionKind>();
  let soft = false;
  const blocks = sections.map((section, i) => {
    const last = i === sections.length - 1;
    const band = section.kind === 'next';
    const heading = seen.has(section.kind) ? null : section.kind === 'work' && !section.paragraphs.length ? 'Work' : SECTION_HEADINGS[section.kind];
    seen.add(section.kind);
    const background = band ? brand.color : options.boxed ? '#ffffff' : soft ? brand.soft : '#ffffff';
    if (!band) soft = !soft;
    const words = band ? '#ffffff' : brand.text;
    let inner =
      (heading
        ? `<div style="width:36px;height:4px;line-height:4px;font-size:0;background:${band ? '#ffffff' : escapeHtml(brand.color)};border-radius:2px;margin:0 0 12px 0;">&nbsp;</div>` +
          `<h2 style="margin:0 0 14px 0;font-family:${font};font-size:21px;line-height:1.3;font-weight:bold;color:${band ? '#ffffff' : escapeHtml(brand.accent)};">${escapeHtml(heading)}</h2>`
        : '') + section.paragraphs.map((one) => paragraphHtml(one, brand, band)).join('');
    if (section.kind === 'work' && i === sections.findIndex((one) => one.kind === 'work') && cards.length) inner += `<div style="margin:4px 0 0 0;">${cardsHtml(cards, brand)}</div>`;
    if (band && brand.bookingUrl) inner += lightButton('Book a 15-min call', brand.bookingUrl, brand);
    if (last) inner += signatureHtml(split.signoff, parts, band);
    const cell =
      `<td bgcolor="${escapeHtml(background)}" style="padding:30px 32px ${last ? 32 : 22}px 32px;background:${escapeHtml(background)};font-family:${font};font-size:15px;line-height:1.65;color:${escapeHtml(words)};` +
      `${options.boxed ? `border-radius:${radiusOf(brand.buttonShape)};` : ''}">${inner}</td>`;
    return options.boxed ? `<table ${TABLE} style="margin:0 0 14px 0;"><tr>${cell}</tr></table>` : `<table ${TABLE}><tr>${cell}</tr></table>`;
  });
  if (!sections.length) {
    const cell = `<td style="padding:24px 32px;font-family:${font};font-size:15px;line-height:1.65;color:${escapeHtml(brand.text)};${options.boxed ? 'background:#ffffff;' : ''}">${signatureHtml(split.signoff, parts, false)}</td>`;
    blocks.push(`<table ${TABLE}><tr>${cell}</tr></table>`);
  }
  return blocks.join('\n');
}

/** The hero: the background picture, the logo, the title, the greeting and the first paragraph. */
export function heroHtml(parts: EmailParts, brand: BrandLook, logo: string): string {
  const letter = withoutSignerName(parts.letter, parts.bidder) ?? parts.letter;
  const split = splitLetter(letter);
  const url = heroUrl(brand, parts.cards ?? []);
  const font = escapeHtml(brand.font);
  const dark = escapeHtml(brand.accent);
  return (
    `<table ${TABLE}><tr>` +
    `<td background="${escapeHtml(url)}" bgcolor="${dark}" valign="top" style="background-color:${dark};background-image:url('${escapeHtml(url)}');background-size:cover;background-position:center center;background-repeat:no-repeat;padding:30px 32px 40px 32px;font-family:${font};color:#ffffff;">` +
    (logo ? `<div style="margin:0 0 34px 0;">${logo}</div>` : '<div style="height:10px;line-height:10px;font-size:0;">&nbsp;</div>') +
    `<h1 style="margin:0 0 18px 0;font-family:${font};font-size:28px;line-height:1.25;font-weight:bold;color:#ffffff;">${escapeHtml(parts.subject)}</h1>` +
    `<div style="width:56px;height:4px;line-height:4px;font-size:0;background:#ffffff;border-radius:2px;margin:0 0 18px 0;">&nbsp;</div>` +
    (split.greeting ? `<p style="margin:0 0 8px 0;font-size:16px;line-height:1.6;font-weight:bold;color:#ffffff;">${escapeHtml(split.greeting)}</p>` : '') +
    (split.lead ? `<p style="margin:0;font-size:16px;line-height:1.65;color:#ffffff;">${textHtml(split.lead, '#ffffff')}</p>` : '') +
    `</td></tr></table>`
  );
}

// ------------------------------------------------------------------ the background pictures

const hex6 = (color: string, fallback: string): string => {
  const value = color.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(value)) return value;
  if (/^[0-9a-f]{3}$/.test(value)) return value.replace(/./g, (c) => c + c);
  return fallback;
};

/** The hero's background picture link: the first work card's picture (romva's) tinted, else an abstract one. */
export function heroUrl(brand: BrandLook, cards: WorkCard[]): string {
  const main = hex6(brand.color, '2563eb');
  const dark = hex6(brand.accent, '1e3a8a');
  const picture = cards.map((card) => (card.image ? imageIdOf(card.image) : null)).find(Boolean);
  return `${mailPublic.base() ?? ''}/api/upwork/mail-images/hero/${main}-${dark}${picture ? `-${picture}` : ''}.jpg`;
}

const W = 1200;
const H = 640;

/** The brand's shapes over the picture (or alone): gradient, circles, a dot grid, a wave. */
function overlaySvg(main: string, dark: string, overPicture: boolean): Buffer {
  const dots = Array.from({ length: 9 }, (_, row) =>
    Array.from({ length: 14 }, (_, col) => `<circle cx="${700 + col * 34}" cy="${40 + row * 34}" r="2.4" fill="#ffffff" fill-opacity="0.16"/>`).join(''),
  ).join('');
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
      `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#${dark}"/><stop offset="1" stop-color="#${main}"/></linearGradient>` +
      `<linearGradient id="s" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000000" stop-opacity="0.45"/><stop offset="1" stop-color="#000000" stop-opacity="0.05"/></linearGradient></defs>` +
      `<rect width="${W}" height="${H}" fill="url(#g)" fill-opacity="${overPicture ? 0.72 : 1}"/>` +
      `<rect width="${W}" height="${H}" fill="url(#s)"/>` +
      `<circle cx="1060" cy="70" r="280" fill="#ffffff" fill-opacity="0.07"/>` +
      `<circle cx="980" cy="600" r="200" fill="#${main}" fill-opacity="0.35"/>` +
      `<circle cx="90" cy="660" r="240" fill="#ffffff" fill-opacity="0.05"/>` +
      `<circle cx="1060" cy="70" r="180" fill="none" stroke="#ffffff" stroke-opacity="0.14" stroke-width="2"/>` +
      dots +
      `<path d="M0 520 C 300 440, 620 620, ${W} 470 L ${W} ${H} L 0 ${H} Z" fill="#ffffff" fill-opacity="0.07"/>` +
      `<path d="M0 575 C 360 500, 700 650, ${W} 545" fill="none" stroke="#ffffff" stroke-opacity="0.18" stroke-width="2"/>` +
      `</svg>`,
  );
}

/** Made pictures, kept a while (the same brand and picture make the same hero). */
const made = new Map<string, Buffer>();

export async function heroPicture(file: string): Promise<Buffer | null> {
  const match = /^([0-9a-f]{6})-([0-9a-f]{6})(?:-([0-9a-f-]{36}))?\.jpg$/i.exec(file);
  if (!match) return null;
  const [, main, dark, pictureId] = match;
  const key = file.toLowerCase();
  const kept = made.get(key);
  if (kept) return kept;
  let base: ReturnType<typeof sharp> | null = null;
  if (pictureId) {
    const row = await prisma.upworkMailImage.findUnique({ where: { id: pictureId.toLowerCase() }, select: { data: true } });
    if (row) base = sharp(Buffer.from(row.data)).resize(W, H, { fit: 'cover', position: 'attention' }).blur(12).modulate({ brightness: 0.75, saturation: 1.1 });
  }
  const overlay = overlaySvg(main!.toLowerCase(), dark!.toLowerCase(), Boolean(base));
  const image = base ? base.composite([{ input: overlay }]) : sharp(overlay);
  const out = await image.flatten({ background: `#${dark}` }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
  if (made.size >= 60) made.delete(made.keys().next().value!);
  made.set(key, out);
  return out;
}

/** /api/upwork/mail-images/hero/<main>-<accent>[-<picture id>].jpg (public: mail apps fetch it). */
export const heroRouter = Router();
heroRouter.get('/:file', async (req, res) => {
  const picture = await heroPicture(String(req.params['file'] ?? '')).catch(() => null);
  if (!picture) {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.end(picture);
});
