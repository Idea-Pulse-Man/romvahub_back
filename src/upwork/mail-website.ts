/**
 * The website look made by romva itself (the user, 2026-12-20: "where is the background image, and why don't make
 * section… just make website for send the email"): no AI, free, the letter's words kept.
 *
 * - {{hero}} / {{heroBare}}: a big header with a background picture (the first work card's picture blurred and tinted
 *   with the brand's colors, else an abstract picture in the brand's colors), the title, the greeting and the first
 *   paragraph in white over it. {{heroBare}} leaves the logo out (the style shows it elsewhere).
 * - {{sections}} / {{sectionBoxes}}: the rest of the letter split into sections with short headings — the work done
 *   before (with the work cards), how it would be built (a card per topic, two a row), the plan (a card per milestone
 *   or step), the timeline, price and availability (cards with the figure big), and the next step (a colored band with
 *   the booking button) — then the sign-off and the sender's name. Only what the letter has is shown. {{sections}} are
 *   full width, white and soft by turns; {{sectionBoxes}} are white boxes on the page's background. Cards since
 *   2026-12-22 (the user: "very long part of How I'd build it… several cards I prefer"); mail-topics.ts reads them.
 *
 * The background pictures are made here (sharp) and served at a public link, like the other mail pictures.
 */
import { Router } from 'express';
import sharp from 'sharp';
import { prisma } from '../prisma.js';
import { imageIdOf, mailPublic } from './mail-images.js';
import { cardsHtml, escapeHtml, linkify, type BrandLook, type EmailParts, type WorkCard } from './mail-styles.js';
import { listed, orderedSteps, termsCard, topicCards, type TermsCard } from './mail-topics.js';
import { isSignOff, withoutSignerName } from './proposal-text.js';

// ------------------------------------------------------------------ the letter in sections

export type SectionKind = 'work' | 'approach' | 'plan' | 'terms' | 'next';

export interface LetterSections {
  greeting: string | null;
  /** The first paragraph (shown in the hero). */
  lead: string | null;
  sections: Array<{ kind: SectionKind; paragraphs: string[] }>;
  /** "Best Regards," (and anything after it but the sender's name). */
  signoff: string | null;
}

/** The headings romva adds (with the cards' titles, the only words that are not the letter's). */
export const SECTION_HEADINGS: Record<Exclude<SectionKind, 'terms'>, string> = {
  work: 'Relevant work',
  approach: "How I'd build it",
  plan: 'Plan and milestones',
  next: 'Next step',
};

const GREETING = /^(hi|hello|hey|dear|greetings|good (morning|afternoon|evening))\b[^\n]{0,70}$/i;
/** "Milestone 1 ($3,500, 2 weeks): …", "- Phase 2: …", "Week 1-2: …" */
const STEP_LINE =
  /^[ \t]*(?:[-•*][ \t]+)?[*_]*(milestone|phase|step|stage|week|sprint|month|day)\s*(\d+(?:\s*[-–]\s*\d+)?)[*_]*\s*(?:\(([^)\n]*)\))?[*_]*\s*[:.\-–—][*_]*\s*([\s\S]+)$/i;
const NUMBERED = /^[ \t]*(\d+)[.)]\s+(.+)$/;
const MILESTONE = /\bmilestones?\b/i;
const WORK =
  /https?:\/\/|\b(previously|i(?:'ve| have)?\s+(?:also\s+)?(?:built|worked on|developed|delivered|launched|shipped|created|designed|led)|similar (?:to|project|platform|app|product)|is similar|portfolio|case study|recently (?:built|worked|delivered))\b/i;
const NEXT =
  /\b(call|chat|meet|available|availability|happy to|glad to|let me know|look(?:ing)? forward|reply|discuss|talk|schedule|questions?|start (?:right away|immediately|today|this week|tomorrow))\b|\?\s*$/i;

/** What a paragraph is about. */
function kindOf(paragraph: string): SectionKind {
  if (paragraph.split('\n').some((line) => STEP_LINE.test(line))) return 'plan';
  if (WORK.test(paragraph.replace(/’/g, "'"))) return 'work';
  if (MILESTONE.test(paragraph) && paragraph.split('\n').some((line) => NUMBERED.test(line))) return 'plan';
  if (termsCard(paragraph)) return 'terms';
  return MILESTONE.test(paragraph) || orderedSteps(paragraph) ? 'plan' : 'approach';
}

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

  // A list or the steps under "I'd split it into three milestones:" stay with that line.
  for (let i = paragraphs.length - 2; i >= 0; i -= 1) {
    if (/:$/.test(paragraphs[i]!) && /^[ \t]*(?:[-•*]|\d+[.)])\s+/.test(paragraphs[i + 1]!)) paragraphs.splice(i, 2, `${paragraphs[i]}\n${paragraphs[i + 1]}`);
  }

  let lead: string | null = null;
  if (paragraphs.length && !['plan', 'terms'].includes(kindOf(paragraphs[0]!))) lead = paragraphs.shift()!;

  // The asks at the end: the next step ("I can start on Monday." among them is the availability).
  const next: string[] = [];
  const free: string[] = [];
  while (paragraphs.length > 1 && next.length < 3) {
    const last = paragraphs[paragraphs.length - 1]!;
    const kind = kindOf(last);
    if (kind === 'terms' && termsCard(last)?.about.join() === 'availability') free.unshift(last);
    else if (NEXT.test(last) && !last.split('\n').some((line) => STEP_LINE.test(line)) && (kind !== 'terms' || /\?$/.test(last)) && (!next.length || last.length <= 260)) next.unshift(last);
    else break;
    paragraphs.pop();
  }

  // One section of a kind: the work and the build in the letter's order, then the plan, the terms and the next step.
  const found = new Map<SectionKind, string[]>();
  const rest = [...paragraphs, ...free];
  for (const [i, paragraph] of rest.entries()) {
    // "I've looked at the references:" goes with what it opens.
    const kind = kindOf(/:$/.test(paragraph) && rest[i + 1] ? rest[i + 1]! : paragraph);
    found.set(kind, [...(found.get(kind) ?? []), paragraph]);
  }
  const rank = (kind: SectionKind) => (kind === 'plan' ? 1 : kind === 'terms' ? 2 : 0);
  const sections = [...found].map(([kind, own]) => ({ kind, paragraphs: own })).sort((a, b) => rank(a.kind) - rank(b.kind));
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

/** One paragraph: a link line as a link button, bullet lines as a list, else a paragraph. */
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

// ------------------------------------------------------------------ cards

/** The gap between two cards (the section's side padding is this much less, so everything lines up). */
const GAP = 6;
const inset = (html: string) => `<div style="padding:0 ${GAP}px;">${html}</div>`;

/** A card: a colored line on top, a title, the words. `back`: its background (soft on white, white on soft). */
function cardHtml(title: string | null, inner: string, brand: BrandLook, back: string): string {
  return (
    `<div style="padding:0 ${GAP}px 12px ${GAP}px;"><table ${TABLE} bgcolor="${escapeHtml(back)}" style="background:${escapeHtml(back)};border-top:3px solid ${escapeHtml(brand.color)};border-radius:8px;"><tr>` +
    `<td style="padding:14px 16px 4px 16px;font-family:${escapeHtml(brand.font)};font-size:14px;line-height:1.6;color:${escapeHtml(brand.text)};">` +
    (title ? `<h3 style="margin:0 0 6px 0;font-family:${escapeHtml(brand.font)};font-size:16px;line-height:1.35;font-weight:bold;color:${escapeHtml(brand.accent)};">${escapeHtml(title)}</h3>` : '') +
    `${inner}</td></tr></table></div>`
  );
}

/**
 * Cards in two columns, the first ones on the left (`size`: about how tall each is). The columns go one under the
 * other on a phone, still in the letter's order.
 */
function columnsHtml(cards: Array<{ html: string; size: number }>): string {
  if (cards.length < 2) return cards.map((one) => one.html).join('');
  const total = cards.reduce((sum, one) => sum + one.size, 0);
  let at = 1;
  let best = Infinity;
  let left = 0;
  for (let i = 1; i < cards.length; i += 1) {
    left += cards[i - 1]!.size;
    const off = Math.abs(total - 2 * left);
    if (off < best) [best, at] = [off, i];
  }
  const column = (some: typeof cards) => `<div class="rv-col" style="display:inline-block;vertical-align:top;width:100%;max-width:274px;font-size:14px;">${some.map((one) => one.html).join('')}</div>`;
  return `<div style="font-size:0;">${column(cards.slice(0, at))}${column(cards.slice(at))}</div>`;
}

const sizeOf = (title: string | null, text: string) => (title ? 60 : 34) + text.split('\n').reduce((sum, line) => sum + (line.trim() ? Math.ceil(line.length / 33) * 22 : 14), 0);

/** The words of a card (its paragraphs, lists and links). */
const wordsHtml = (text: string, brand: BrandLook) =>
  text
    .split(/\n{2,}/)
    .map((one) => paragraphHtml(one, brand, false).replace('margin:0 0 14px 0', 'margin:0 0 10px 0'))
    .join('');

/** "How I'd build it": a card per topic. One paragraph stays plain; what opens four or more cards goes over them. */
function approachHtml(paragraphs: string[], brand: BrandLook, back: string): string {
  const cards = topicCards(paragraphs);
  if (cards.length < 2) return inset(paragraphs.map((one) => paragraphHtml(one, brand, false)).join(''));
  const opens = cards.length > 3 && (!cards[0]!.title || cards[0]!.title === 'Structure') ? cards.shift()! : null;
  return (
    (opens ? inset(opens.text.split(/\n{2,}/).map((one) => paragraphHtml(one, brand, false)).join('')) : '') +
    columnsHtml(cards.map((one) => ({ html: cardHtml(one.title, wordsHtml(one.text, brand), brand, back), size: sizeOf(one.title, one.text) })))
  );
}

interface Step {
  mark: string;
  name: string | null;
  chips: string[];
  text: string;
}

/** The plan's paragraphs: the milestones (or the steps in order) and what stands around them. */
function stepsOf(paragraphs: string[]): Array<Step | string> {
  const out: Array<Step | string> = [];
  for (const paragraph of paragraphs) {
    const lines = paragraph.split('\n');
    const named = lines.some((line) => STEP_LINE.test(line));
    if (!named && !lines.some((line) => NUMBERED.test(line))) {
      const ordered = orderedSteps(paragraph);
      if (ordered) out.push(...ordered.map((text, i) => ({ mark: String(i + 1), name: null, chips: [], text })));
      else out.push(paragraph);
      continue;
    }
    let step: Step | null = null;
    for (const line of lines) {
      const match = named ? STEP_LINE.exec(line) : null;
      const numbered = named ? null : NUMBERED.exec(line);
      if (match) {
        const [, word, n, meta, rest] = match;
        const mark = n!.replace(/\s+/g, '').replace('-', '–');
        step = {
          mark,
          name: `${word!.charAt(0).toUpperCase()}${word!.slice(1).toLowerCase()} ${mark}`,
          chips: (meta ?? '').split(/;|,\s+/).map((one) => one.trim()).filter(Boolean),
          text: rest!.trim(),
        };
        out.push(step);
      } else if (numbered) {
        step = { mark: numbered[1]!, name: null, chips: [], text: numbered[2]!.trim() };
        out.push(step);
      } else if (step) step.text += `\n${line}`;
      else if (typeof out[out.length - 1] === 'string' && lines.indexOf(line) > 0) out[out.length - 1] += `\n${line}`;
      else out.push(line);
    }
  }
  return out;
}

/** The plan: a card per milestone or step, its number in a circle, its price and time as chips. */
function planHtml(steps: Array<Step | string>, brand: BrandLook, back: string): string {
  return steps
    .map((step) => {
      if (typeof step === 'string') return inset(paragraphHtml(step, brand, false));
      const chips = step.chips
        .map(
          (one) =>
            `<span style="display:inline-block;margin:0 6px 4px 0;padding:2px 10px;border-radius:12px;background:${escapeHtml(brand.color)};color:#ffffff;font-size:12px;font-weight:bold;">${escapeHtml(one)}</span>`,
        )
        .join('');
      const [first, ...more] = step.text.split('\n');
      const body = more.length ? `<p style="margin:0 0 6px 0;">${textHtml(first!, brand.color)}</p>${wordsHtml(more.join('\n'), brand)}` : wordsHtml(step.text, brand);
      return (
        `<div style="padding:0 ${GAP}px 12px ${GAP}px;"><table ${TABLE} bgcolor="${escapeHtml(back)}" style="background:${escapeHtml(back)};border-radius:8px;"><tr>` +
        `<td valign="top" width="50" style="width:50px;padding:14px 0 14px 16px;">` +
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" width="34" height="34" bgcolor="${escapeHtml(brand.color)}" ` +
        `style="width:34px;height:34px;border-radius:17px;background:${escapeHtml(brand.color)};color:#ffffff;font-family:${escapeHtml(brand.font)};font-size:${step.mark.length > 2 ? 12 : 15}px;font-weight:bold;">${escapeHtml(step.mark)}</td></tr></table></td>` +
        `<td valign="top" style="padding:17px 16px 6px 8px;font-family:${escapeHtml(brand.font)};font-size:14px;line-height:1.6;color:${escapeHtml(brand.text)};">` +
        (step.name ? `<h3 style="margin:0 0 6px 0;font-family:${escapeHtml(brand.font)};font-size:16px;line-height:1.35;font-weight:bold;color:${escapeHtml(brand.accent)};">${escapeHtml(step.name)}</h3>` : '') +
        (chips ? `<div style="margin:0 0 4px 0;">${chips}</div>` : '') +
        `${body}</td></tr></table></div>`
      );
    })
    .join('');
}

/** The timeline, the price and the availability: a card each, its figure big; several figures in one: a row each. */
function termsHtml(cards: TermsCard[], brand: BrandLook, back: string): string {
  const figure = (value: string, size: number) => `<div style="font-size:${size}px;line-height:1.3;font-weight:bold;color:${escapeHtml(brand.color)};">${escapeHtml(value)}</div>`;
  const out: string[] = [];
  let half: Array<{ html: string; size: number }> = [];
  const flush = () => {
    out.push(columnsHtml(half));
    half = [];
  };
  for (const card of cards) {
    if (card.rows.length === 1) {
      const row = card.rows[0]!;
      const values = row.values.map((one) => figure(one, 22)).join('');
      half.push({
        html: cardHtml(card.title, `${values ? `<div style="margin:0 0 6px 0;">${values}</div>` : ''}${wordsHtml(row.text, brand)}`, brand, back),
        size: sizeOf(card.title, row.text) + 30 * row.values.length,
      });
      continue;
    }
    flush();
    const rows = card.rows
      .map((row) => {
        const values = row.values.map((one) => figure(one, 16)).join('');
        return `<tr><td valign="top" width="150" style="width:150px;padding:0 12px 10px 0;">${values || '&nbsp;'}</td><td valign="top" style="padding:0 0 10px 0;">${textHtml(row.text, brand.color)}</td></tr>`;
      })
      .join('');
    out.push(cardHtml(card.title, `<table ${TABLE} style="font-size:14px;line-height:1.6;color:${escapeHtml(brand.text)};">${rows}</table>`, brand, back));
  }
  flush();
  return out.join('');
}

/** The terms' cards; two paragraphs about the same ("30 hours a week" and "I can start on Monday") are one card. */
function termsCards(paragraphs: string[]): TermsCard[] {
  const cards: TermsCard[] = [];
  for (const card of paragraphs.map((one) => termsCard(one)).filter((one): one is TermsCard => Boolean(one))) {
    const same = cards.find((one) => one.title === card.title);
    if (!same) cards.push(card);
    else if (same.rows.length === 1 && card.rows.length === 1 && !card.rows[0]!.values.length) same.rows[0]!.text += `\n\n${card.rows[0]!.text}`;
    else same.rows.push(...card.rows);
  }
  return cards;
}

/** "Timeline and price", "Price", "Rate and availability": what the cards are about. */
function termsHeading(cards: TermsCard[]): string {
  const about = new Set(cards.flatMap((card) => card.about));
  if (about.has('price')) about.delete('rate');
  return listed((['timeline', 'price', 'rate', 'availability'] as const).filter((one) => about.has(one)));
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

/** The sign-off and the sender's name in bold (no country: the footer has "Name, Country", user 2026-12-20). */
function signatureHtml(signoff: string | null, parts: EmailParts, _light: boolean): string {
  const name = parts.bidder?.trim();
  return (
    (signoff ? `<p style="margin:${name ? '8px 0 2px 0' : '8px 0 0 0'};">${escapeHtml(signoff).replace(/\n/g, '<br>')}</p>` : '') +
    (name ? `<p style="margin:0;font-weight:bold;">${escapeHtml(name)}</p>` : '')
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
    const at = sections.findIndex((one) => one.kind !== 'work' && one.kind !== 'approach');
    sections.splice(at < 0 ? sections.length : at, 0, { kind: 'work', paragraphs: [] });
  }
  if (!sections.some((one) => one.kind === 'next') && brand.bookingUrl) sections.push({ kind: 'next', paragraphs: [] });

  const font = escapeHtml(brand.font);
  let soft = false;
  const blocks = sections.map((section, i) => {
    const last = i === sections.length - 1;
    const band = section.kind === 'next';
    const steps = section.kind === 'plan' ? stepsOf(section.paragraphs) : [];
    const terms = section.kind === 'terms' ? termsCards(section.paragraphs) : [];
    const heading =
      section.kind === 'terms'
        ? termsHeading(terms)
        : section.kind === 'work' && !section.paragraphs.length
          ? 'Work'
          : section.kind === 'plan' && !section.paragraphs.some((one) => MILESTONE.test(one))
            ? 'Plan'
            : SECTION_HEADINGS[section.kind];
    const background = band ? brand.color : options.boxed ? '#ffffff' : soft ? brand.soft : '#ffffff';
    if (!band) soft = !soft;
    const words = band ? '#ffffff' : brand.text;
    // Cards stand out from the section: soft on white, white on soft.
    const back = background === '#ffffff' ? brand.soft : '#ffffff';
    let inner = inset(
      `<div style="width:36px;height:4px;line-height:4px;font-size:0;background:${band ? '#ffffff' : escapeHtml(brand.color)};border-radius:2px;margin:0 0 12px 0;">&nbsp;</div>` +
        `<h2 style="margin:0 0 14px 0;font-family:${font};font-size:21px;line-height:1.3;font-weight:bold;color:${band ? '#ffffff' : escapeHtml(brand.accent)};">${escapeHtml(heading)}</h2>`,
    );
    if (section.kind === 'approach') inner += approachHtml(section.paragraphs, brand, back);
    else if (section.kind === 'plan') inner += planHtml(steps, brand, back);
    else if (section.kind === 'terms') inner += termsHtml(terms, brand, back);
    else inner += inset(section.paragraphs.map((one) => paragraphHtml(one, brand, band)).join(''));
    if (section.kind === 'work' && cards.length) inner += `<div style="margin:4px 0 0 0;">${cardsHtml(cards, { ...brand, soft: back })}</div>`;
    if (band && brand.bookingUrl) inner += inset(lightButton('Book a 15-min call', brand.bookingUrl, brand));
    if (last) inner += inset(signatureHtml(split.signoff, parts, band));
    const cell =
      `<td bgcolor="${escapeHtml(background)}" style="padding:30px ${32 - GAP}px ${last ? 32 : 22}px ${32 - GAP}px;background:${escapeHtml(background)};font-family:${font};font-size:15px;line-height:1.65;color:${escapeHtml(words)};` +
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
