/**
 * The HTML styles of proposal emails (PLAN.md §1 part E, 2026-12-17) and the US cold-email footer.
 *
 * A style is an HTML file with places romva fills for free: {{title}}, {{body}} (the letter), {{bidder}},
 * {{bidderCountry}}, {{client}}, {{clientLocation}} and {{footer}}. No {{body}}: the letter goes at the end; no
 * {{footer}}: the footer goes after the letter. Four are built in (the US cold-email one is the default); a user
 * adds their own by uploading an .html file or by making one on a job's HTML Style tab.
 *
 * Every email carries romva's footer (the user's wish: "keep all mail USA cold email-style"; CAN-SPAM): who sends
 * it, their postal address and a "no more emails" line. romva adds it even when a style or the AI left it out.
 * With the unsubscribe link on (My profile → Mail, 2026-12-19) that last line is "If you're not interested, please
 * click here and I won't email you again.", "click here" a mailto link to the sending mailbox. A bidder with a
 * signature (2026-12-23, mail-signature.ts) has it in place of the name and address lines.
 */
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { signatureHtml, signatureText, whatsappHref, type MailSignature } from './mail-signature.js';
import { heroHtml, sectionsHtml } from './mail-website.js';
import { withoutSignerName } from './proposal-text.js';

/** The biggest style a user may save. */
export const STYLE_MAX = 200_000;

export const DEFAULT_STYLE = 'us-cold';

/** The "no more emails" line when the user wrote none. */
export const DEFAULT_OPT_OUT = 'Not interested? Reply "no" and I won\'t email you again.';

export interface BuiltinStyle {
  key: string;
  name: string;
  html: string;
  /** "letter" (a letter with a look) or "website" (PLAN.md §4: header, sections, work cards, a button). */
  group?: 'letter' | 'website';
}

// .rv-col: the cards' columns (mail-website.ts) take the phone's whole width; an app that drops it shows them 274px wide.
const HEAD = '<!doctype html>\n<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{{title}}</title><style>@media only screen and (max-width:600px){.rv-col{max-width:100% !important}}</style></head>';

export const BUILTIN_STYLES: BuiltinStyle[] = [
  {
    key: 'us-cold',
    name: 'US cold email',
    html: [
      HEAD,
      '<body style="margin:0;padding:0;background:#ffffff;">',
      '<div style="max-width:620px;padding:16px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937;">',
      '{{body}}',
      '<p style="margin:0;">{{bidder}}</p>',
      '{{footer}}',
      '</div>',
      '</body></html>',
    ].join('\n'),
  },
  {
    key: 'simple-card',
    name: 'Simple card',
    html: [
      HEAD,
      '<body style="margin:0;padding:24px 12px;background:#f3f4f6;">',
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center">',
      '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;">',
      '<tr><td style="padding:20px 24px 4px 24px;font-family:Arial,Helvetica,sans-serif;font-size:18px;font-weight:bold;color:#111827;">{{title}}</td></tr>',
      '<tr><td style="padding:12px 24px 20px 24px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937;">',
      '{{body}}',
      '<p style="margin:0;font-weight:bold;">{{bidder}}</p>',
      '{{footer}}',
      '</td></tr></table>',
      '</td></tr></table>',
      '</body></html>',
    ].join('\n'),
  },
  {
    key: 'plain-letter',
    name: 'Plain letter',
    html: [
      HEAD,
      '<body style="margin:0;padding:0;background:#ffffff;">',
      '<div style="max-width:640px;padding:24px;font-family:Georgia,\'Times New Roman\',serif;font-size:15px;line-height:1.7;color:#222222;">',
      '{{body}}',
      '<p style="margin:0;font-style:italic;">{{bidder}}</p>',
      '{{footer}}',
      '</div>',
      '</body></html>',
    ].join('\n'),
  },
  {
    key: 'signature-bar',
    name: 'Signature bar',
    html: [
      HEAD,
      '<body style="margin:0;padding:0;background:#ffffff;">',
      '<div style="max-width:620px;padding:16px;font-family:\'Segoe UI\',Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937;">',
      '{{body}}',
      '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px;"><tr>',
      '<td style="width:4px;background:#2563eb;"></td>',
      '<td style="padding:4px 12px;"><div style="font-size:14px;font-weight:bold;color:#111827;">{{bidder}}</div></td>',
      '</tr></table>',
      '{{footer}}',
      '</div>',
      '</body></html>',
    ].join('\n'),
  },
  // PLAN.md §4 (2026-12-19): website look. Tables, 600px, inline styles; the brand's places ({{color}}, {{font}}…).
  // 2026-12-20 (the user: "where is the background image, and why don't make section"): a hero with a background
  // picture and the letter in sections (mail-website.ts), made by romva for free.
  {
    key: 'web-landing',
    name: 'Website · Landing page',
    group: 'website',
    html: [
      HEAD,
      '<body style="margin:0;padding:0;background:{{bg}};">',
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:{{bg}};"><tr><td align="center" style="padding:24px 8px;">',
      '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:{{radius}};overflow:hidden;">',
      '<tr><td>{{hero}}</td></tr>',
      '<tr><td>{{sections}}</td></tr>',
      '<tr><td style="padding:4px 32px 24px 32px;background:#ffffff;font-family:{{font}};font-size:13px;line-height:1.5;color:#6b7280;">{{website}}',
      '{{footer}}',
      '</td></tr>',
      '</table>',
      '</td></tr></table>',
      '</body></html>',
    ].join('\n'),
  },
  {
    key: 'web-clean',
    name: 'Website · Clean',
    group: 'website',
    html: [
      HEAD,
      '<body style="margin:0;padding:0;background:#ffffff;">',
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff;"><tr><td align="center" style="padding:16px 8px;">',
      '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background:#ffffff;">',
      '<tr><td style="padding:12px 32px 16px 32px;border-bottom:3px solid {{color}};font-family:{{font}};">{{logo}}</td></tr>',
      '<tr><td>{{heroBare}}</td></tr>',
      '<tr><td>{{sections}}</td></tr>',
      '<tr><td style="padding:4px 32px 24px 32px;font-family:{{font}};font-size:13px;line-height:1.5;color:#6b7280;">{{website}}',
      '{{footer}}',
      '</td></tr>',
      '</table>',
      '</td></tr></table>',
      '</body></html>',
    ].join('\n'),
  },
  {
    key: 'web-banner',
    name: 'Website · Banner',
    group: 'website',
    html: [
      HEAD,
      '<body style="margin:0;padding:0;background:{{bg}};">',
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:{{bg}};"><tr><td align="center" style="padding:24px 8px;">',
      '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">',
      '<tr><td style="padding:0 0 14px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-radius:{{radius}};overflow:hidden;"><tr><td>{{hero}}</td></tr></table></td></tr>',
      '<tr><td>{{sectionBoxes}}</td></tr>',
      '<tr><td style="padding:4px 32px 24px 32px;font-family:{{font}};font-size:13px;line-height:1.5;color:#6b7280;">{{website}}',
      '{{footer}}',
      '</td></tr>',
      '</table>',
      '</td></tr></table>',
      '</body></html>',
    ].join('\n'),
  },
  {
    key: 'web-cards',
    name: 'Website · Portfolio cards',
    group: 'website',
    html: [
      HEAD,
      '<body style="margin:0;padding:0;background:{{bg}};">',
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:{{bg}};"><tr><td align="center" style="padding:24px 8px;">',
      '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">',
      '<tr><td align="center" style="padding:4px 0 16px 0;font-family:{{font}};">{{logo}}</td></tr>',
      '<tr><td style="padding:0 0 14px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-radius:{{radius}};overflow:hidden;"><tr><td>{{heroBare}}</td></tr></table></td></tr>',
      '<tr><td style="padding:6px 4px 6px 4px;font-family:{{font}};font-size:13px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:{{accent}};">{{portfolioTitle}}</td></tr>',
      '<tr><td style="padding:0 0 6px 0;">{{portfolio}}</td></tr>',
      '<tr><td>{{sectionBoxes}}</td></tr>',
      '<tr><td style="padding:4px 32px 24px 32px;font-family:{{font}};font-size:13px;line-height:1.5;color:#6b7280;">{{website}}',
      '{{footer}}',
      '</td></tr>',
      '</table>',
      '</td></tr></table>',
      '</body></html>',
    ].join('\n'),
  },
];

/** What an email is made of. */
export interface EmailParts {
  subject: string;
  /** The letter as plain text (no screening answers). */
  letter: string;
  bidder: string | null;
  bidderCountry: string | null;
  client: string | null;
  clientLocation: string | null;
  /** The sender's postal address (the footer). */
  address: string;
  /** The bidder's WhatsApp number on the job (the footer, 2026-12-29); it goes before the signature's own. */
  whatsapp?: string | null;
  /** The "no more emails" line (the footer). */
  optOut: string;
  /**
   * The mailbox the email goes out from, when the "click here" unsubscribe link is on (2026-12-19): the footer's
   * last line is then a mailto link to it instead of the "no more emails" line. Null: the line as written.
   */
  unsubscribeTo?: string | null;
  /** The bidder's signature (null: the short footer). */
  signature?: MailSignature | null;
  /** PLAN.md §4: the brand's look (the website styles' places; null: Classic blue). */
  brand?: BrandLook | null;
  /** The work cards ({{portfolio}}): reference works and the user's portfolio, with pictures. */
  cards?: WorkCard[];
}

/** The brand values a style's places take (mail-brand.ts makes them). */
export interface BrandLook {
  name: string;
  color: string;
  accent: string;
  bg: string;
  text: string;
  soft: string;
  font: string;
  buttonShape: 'round' | 'square' | 'pill';
  logoUrl: string | null;
  website: string | null;
  bookingUrl: string | null;
}

/** One work card: a reference work ("Similar to what you need") or the user's own ("My work"). */
export interface WorkCard {
  title: string;
  caption: string;
  link: string | null;
  image: string | null;
  description: string | null;
}

const CLASSIC: BrandLook = {
  name: '',
  color: '#2563eb',
  accent: '#1e3a8a',
  bg: '#f3f4f6',
  text: '#1f2937',
  soft: '#eff6ff',
  font: 'Arial, Helvetica, sans-serif',
  buttonShape: 'round',
  logoUrl: null,
  website: null,
  bookingUrl: null,
};

const radiusOf = (shape: BrandLook['buttonShape']) => (shape === 'square' ? '2px' : shape === 'pill' ? '24px' : '8px');

/** A button every mail app draws (a table cell with a link). */
export function buttonHtml(label: string, href: string, brand: BrandLook): string {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="display:inline-table;"><tr>` +
    `<td align="center" bgcolor="${escapeHtml(brand.color)}" style="border-radius:${radiusOf(brand.buttonShape)};background:${escapeHtml(brand.color)};">` +
    `<a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 22px;font-family:${escapeHtml(brand.font)};font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:${radiusOf(brand.buttonShape)};">${escapeHtml(label)}</a>` +
    `</td></tr></table>`
  );
}

/** The work cards, two a row (they go one under the other on a narrow phone). */
export function cardsHtml(cards: WorkCard[], brand: BrandLook): string {
  if (!cards.length) return '';
  const card = (one: WorkCard) => {
    const picture = one.image
      ? `<a href="${escapeHtml(one.link ?? one.image)}" style="text-decoration:none;"><img src="${escapeHtml(one.image)}" alt="${escapeHtml(one.title)}" width="262" style="display:block;width:100%;max-width:262px;height:auto;border:0;border-radius:6px 6px 0 0;"></a>`
      : '';
    const view = one.link ? `<a href="${escapeHtml(one.link)}" style="color:${escapeHtml(brand.color)};font-weight:bold;text-decoration:none;">View →</a>` : '';
    return (
      `<div style="display:inline-block;vertical-align:top;width:100%;max-width:270px;margin:0 4px 12px 4px;">` +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${escapeHtml(brand.soft)};border-radius:6px;">` +
      `<tr><td>${picture}</td></tr>` +
      `<tr><td style="padding:10px 12px 12px 12px;font-family:${escapeHtml(brand.font)};font-size:13px;line-height:1.5;color:${escapeHtml(brand.text)};">` +
      `<div style="font-size:11px;text-transform:uppercase;letter-spacing:1px;color:${escapeHtml(brand.accent)};">${escapeHtml(one.caption)}</div>` +
      `<div style="font-size:15px;font-weight:bold;margin:2px 0 4px 0;">${escapeHtml(one.title)}</div>` +
      (one.description ? `<div style="margin:0 0 6px 0;">${escapeHtml(one.description.slice(0, 140))}</div>` : '') +
      view +
      `</td></tr></table></div>`
    );
  };
  return `<div style="text-align:center;font-size:0;">${cards.slice(0, 4).map(card).join('')}</div>`;
}

/** The logo (a picture), else the sender's name in the brand's color. `light`: on a colored banner. */
function logoHtml(brand: BrandLook, name: string, light = false): string {
  if (brand.logoUrl) return `<img src="${escapeHtml(brand.logoUrl)}" alt="${escapeHtml(brand.name || name || 'Logo')}" height="40" style="display:inline-block;height:40px;width:auto;border:0;">`;
  const color = light ? '#ffffff' : brand.color;
  return name ? `<span style="font-size:20px;font-weight:bold;color:${escapeHtml(color)};">${escapeHtml(name)}</span>` : '';
}

/** The unsubscribe link's words (the user's wish, 2026-12-19): "click here" is the link. */
export const UNSUBSCRIBE_BEFORE = "If you're not interested, please ";
export const UNSUBSCRIBE_LINK = 'click here';
export const UNSUBSCRIBE_AFTER = " and I won't email you again.";

/** A mailto link that opens a filled-in "Unsubscribe" email to the sender. */
export function unsubscribeHref(address: string): string {
  return `mailto:${address.trim()}?subject=Unsubscribe&body=${encodeURIComponent('Please remove me from your contact list.')}`;
}

export const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Links in escaped text made clickable (a full stop or bracket after a link stays text). */
export function linkify(escaped: string): string {
  return escaped.replace(/\bhttps?:\/\/[^\s<>"']+/g, (url) => {
    const clean = url.replace(/[.,;:!?)\]]+$/, '');
    return `<a href="${clean}" style="color:#1a56db;">${clean}</a>${url.slice(clean.length)}`;
  });
}

/** The letter as HTML: a paragraph at each blank line, its line breaks kept, links clickable. `signed`: the name follows. */
export function letterHtml(letter: string, signed = false): string {
  const paragraphs = letter.replace(/\r\n?/g, '\n').trim().split(/\n{2,}/);
  return paragraphs
    .map((paragraph, i) => {
      const gap = signed && i === paragraphs.length - 1 ? 2 : 14;
      return `<p style="margin:0 0 ${gap}px 0;">${linkify(escapeHtml(paragraph)).replace(/\n/g, '<br>')}</p>`;
    })
    .join('\n');
}

/**
 * The letter for a style's {{body}} (2026-12-18): romva signs the letter with the bidder's name, so a style that
 * shows {{bidder}} under the letter gets it without that name ("Best Regards," then the style's name).
 */
export function letterFor(styleHtml: string, parts: Pick<EmailParts, 'letter' | 'bidder'>): { letter: string; signed: boolean } {
  const body = styleHtml.search(/\{\{\s*body\s*\}\}/);
  const shown = body >= 0 && /\{\{\s*bidder\s*\}\}/.test(styleHtml.slice(body));
  const cut = shown ? withoutSignerName(parts.letter, parts.bidder) : null;
  return cut ? { letter: cut, signed: true } : { letter: parts.letter, signed: false };
}

const senderLine = (parts: EmailParts) => [parts.bidder, parts.bidderCountry].filter(Boolean).join(', ');

/** The footer every email carries: who sends it, their postal address, the "no more emails" line. */
export function footerHtml(parts: EmailParts): string {
  const to = parts.unsubscribeTo?.trim();
  const sig = parts.signature;
  const lines = [sig ? null : senderLine(parts), sig ? null : parts.address, to ? null : parts.optOut]
    .map((line) => line?.trim())
    .filter((line): line is string => Boolean(line))
    .map((line) => escapeHtml(line).replace(/\n/g, '<br>'));
  const whatsapp = sig ? null : parts.whatsapp?.trim();
  if (whatsapp) {
    const chat = whatsappHref(whatsapp);
    const number = chat ? `<a href="${chat}" style="color:#6b7280;text-decoration:underline;">${escapeHtml(whatsapp)}</a>` : escapeHtml(whatsapp);
    // Under the name and address, over the "no more emails" line.
    lines.splice([senderLine(parts), parts.address].filter((line) => line.trim()).length, 0, `WhatsApp ${number}`);
  }
  if (to) {
    const link = `<a href="${escapeHtml(unsubscribeHref(to))}" style="color:#6b7280;text-decoration:underline;">${UNSUBSCRIBE_LINK}</a>`;
    lines.push(`${escapeHtml(UNSUBSCRIBE_BEFORE)}${link}${escapeHtml(UNSUBSCRIBE_AFTER)}`);
  }
  return (
    '<div data-romva-footer="1" style="margin-top:24px;padding-top:12px;border-top:1px solid #e5e7eb;color:#6b7280;' +
    `font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;">${sig ? `${signatureHtml(sig, parts)}${lines.length ? `<div style="margin-top:16px;">${lines.join('<br>')}</div>` : ''}` : lines.join('<br>')}</div>`
  );
}

export function footerText(parts: EmailParts): string {
  const to = parts.unsubscribeTo?.trim();
  // Plain text has no "click here": the link itself is written out.
  const last = to ? `${UNSUBSCRIBE_BEFORE}click this link${UNSUBSCRIBE_AFTER.replace(/\.$/, '')}: ${unsubscribeHref(to)}` : parts.optOut.trim();
  const who = parts.signature ? [signatureText(parts.signature, parts), ''] : [senderLine(parts), parts.address.trim(), parts.whatsapp?.trim() ? `WhatsApp ${parts.whatsapp.trim()}` : ''].filter(Boolean);
  return ['--', ...who, last].filter(Boolean).join('\n');
}

/** The email as plain text (sent beside the HTML): the letter, the bidder (unless the letter is signed with it), the footer. */
export function emailText(parts: EmailParts): string {
  const signed = withoutSignerName(parts.letter, parts.bidder) !== null;
  return [parts.letter.trim(), signed ? null : parts.bidder?.trim() || null, footerText(parts)].filter(Boolean).join('\n\n');
}

const PLACES =
  /\{\{\s*(title|body|bidder|bidderCountry|client|clientLocation|footer|logo|logoLight|color|accent|bg|textColor|soft|font|radius|website|bookingUrl|button|portfolio|portfolioTitle|hero|heroBare|sections|sectionBoxes)\s*\}\}/g;

function beforeBodyEnd(html: string, piece: string): string {
  const at = html.search(/<\/body\s*>/i);
  return at >= 0 ? `${html.slice(0, at)}${piece}\n${html.slice(at)}` : `${html}\n${piece}`;
}

/** romva's own email (free): the style's places filled; the letter and the footer are always there. */
export function fillStyle(html: string, parts: EmailParts): string {
  const letter = letterFor(html, parts);
  const values: Record<string, string> = {
    title: escapeHtml(parts.subject),
    body: letterHtml(letter.letter, letter.signed),
    bidder: escapeHtml(parts.bidder ?? ''),
    bidderCountry: escapeHtml(parts.bidderCountry ?? ''),
    client: escapeHtml(parts.client ?? ''),
    clientLocation: escapeHtml(parts.clientLocation ?? ''),
    footer: footerHtml(parts),
    ...brandValues(parts),
    ...websiteValues(html, parts),
  };
  // The sections carry the letter (and the sign-off and the name) themselves.
  const hasBody = /\{\{\s*(body|sections|sectionBoxes)\s*\}\}/.test(html);
  const hasFooter = /\{\{\s*footer\s*\}\}/.test(html);
  let out = html.replace(PLACES, (_place, key: string) => values[key] ?? '');
  if (!hasBody) out = beforeBodyEnd(out, values['body']!);
  if (!hasFooter) out = beforeBodyEnd(out, values['footer']!);
  return out;
}

/** The website places (PLAN.md §4): the brand's look, the logo, the booking button and the work cards. */
function brandValues(parts: EmailParts): Record<string, string> {
  const brand = parts.brand ?? CLASSIC;
  const name = parts.bidder?.trim() || brand.name;
  const cards = parts.cards ?? [];
  const site = brand.website?.trim();
  return {
    logo: logoHtml(brand, name),
    logoLight: logoHtml(brand, name, true),
    color: escapeHtml(brand.color),
    accent: escapeHtml(brand.accent),
    bg: escapeHtml(brand.bg),
    textColor: escapeHtml(brand.text),
    soft: escapeHtml(brand.soft),
    font: escapeHtml(brand.font),
    radius: radiusOf(brand.buttonShape),
    website: site ? `<br><a href="${escapeHtml(site)}" style="color:${escapeHtml(brand.color)};">${escapeHtml(site.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''))}</a>` : '',
    bookingUrl: escapeHtml(brand.bookingUrl ?? ''),
    button: brand.bookingUrl ? buttonHtml('Book a 15-min call', brand.bookingUrl, brand) : '',
    portfolio: cardsHtml(cards, brand),
    portfolioTitle: cards.length ? 'Work' : '',
  };
}

/** The hero and the sections (mail-website.ts), made only when the style has them. */
function websiteValues(html: string, parts: EmailParts): Record<string, string> {
  const has = (place: string) => new RegExp(`\\{\\{\\s*${place}\\s*\\}\\}`).test(html);
  const brand = parts.brand ?? CLASSIC;
  const name = parts.bidder?.trim() || brand.name;
  const withCards = !has('portfolio');
  const out: Record<string, string> = {};
  if (has('hero')) out['hero'] = heroHtml(parts, brand, logoHtml(brand, name, true));
  if (has('heroBare')) out['heroBare'] = heroHtml(parts, brand, '');
  if (has('sections')) out['sections'] = sectionsHtml(parts, brand, { boxed: false, withCards });
  if (has('sectionBoxes')) out['sectionBoxes'] = sectionsHtml(parts, brand, { boxed: true, withCards });
  return out;
}

/** The AI's email: romva's footer added (the AI was asked not to make one). */
export function withFooter(html: string, parts: EmailParts): string {
  return beforeBodyEnd(html, footerHtml(parts));
}

// ------------------------------------------------------------------ the user's own styles

export interface StyleView {
  /** A built-in key ("us-cold") or the user's style id. */
  key: string;
  name: string;
  html: string;
  builtin: boolean;
  /** letter | website | mine */
  group: 'letter' | 'website' | 'mine';
}

const builtinView = (style: BuiltinStyle): StyleView => ({ key: style.key, name: style.name, html: style.html, builtin: true, group: style.group ?? 'letter' });

export async function listStyles(userId: string): Promise<StyleView[]> {
  const own = await prisma.upworkMailStyle.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
  return [...BUILTIN_STYLES.map(builtinView), ...own.map((row) => ({ key: row.id, name: row.name, html: row.html, builtin: false, group: 'mine' as const }))];
}

/** A style by its key, for this user; unknown (deleted): the default. */
export async function styleOf(userId: string, key: string | null | undefined): Promise<StyleView> {
  const builtin = BUILTIN_STYLES.find((style) => style.key === key);
  if (builtin) return builtinView(builtin);
  if (key && /^[0-9a-f-]{36}$/i.test(key)) {
    const row = await prisma.upworkMailStyle.findFirst({ where: { id: key, userId } });
    if (row) return { key: row.id, name: row.name, html: row.html, builtin: false, group: 'mine' };
  }
  return builtinView(BUILTIN_STYLES[0]!);
}

function checkHtml(html: string): string {
  const value = html.replace(/\r\n?/g, '\n').trim();
  if (!value) throw new BadRequestError('The style is empty.');
  if (value.length > STYLE_MAX) throw new BadRequestError(`A style is ${STYLE_MAX.toLocaleString('en-US')} characters at most (images go in as https links).`);
  if (!/<[a-z!]/i.test(value)) throw new BadRequestError('That is not HTML.');
  return value;
}

export async function addStyle(userId: string, input: { name: string; html: string }): Promise<StyleView[]> {
  await prisma.upworkMailStyle.create({ data: { userId, name: input.name.trim().slice(0, 80) || 'My style', html: checkHtml(input.html) } });
  return listStyles(userId);
}

export async function changeStyle(userId: string, id: string, input: { name?: string; html?: string }): Promise<StyleView[]> {
  const row = await prisma.upworkMailStyle.findFirst({ where: { id, userId } });
  if (!row) throw new NotFoundError('No such style of yours.');
  await prisma.upworkMailStyle.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name.trim().slice(0, 80) || row.name } : {}),
      ...(input.html !== undefined ? { html: checkHtml(input.html) } : {}),
    },
  });
  return listStyles(userId);
}

/** Deletes one of the user's styles; jobs and the ★ that used it fall back to the default. */
export async function removeStyle(userId: string, id: string): Promise<StyleView[]> {
  const { count } = await prisma.upworkMailStyle.deleteMany({ where: { id, userId } });
  if (!count) throw new NotFoundError('No such style of yours.');
  return listStyles(userId);
}
