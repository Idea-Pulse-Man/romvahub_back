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
 * click here and I won't email you again.", "click here" a mailto link to the sending mailbox.
 */
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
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
}

const HEAD = '<!doctype html>\n<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{{title}}</title></head>';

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
      '<p style="margin:0;color:#6b7280;">{{bidderCountry}}</p>',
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
      '<td style="padding:4px 12px;"><div style="font-size:14px;font-weight:bold;color:#111827;">{{bidder}}</div><div style="font-size:12px;color:#6b7280;">{{bidderCountry}}</div></td>',
      '</tr></table>',
      '{{footer}}',
      '</div>',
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
  /** The "no more emails" line (the footer). */
  optOut: string;
  /**
   * The mailbox the email goes out from, when the "click here" unsubscribe link is on (2026-12-19): the footer's
   * last line is then a mailto link to it instead of the "no more emails" line. Null: the line as written.
   */
  unsubscribeTo?: string | null;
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
function linkify(escaped: string): string {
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

/** The footer's sender: the bidder's name only, no country (the user's wish, 2026-12-19). */
const senderLine = (parts: EmailParts) => parts.bidder?.trim() || '';

/** The footer every email carries: who sends it, their postal address, the "no more emails" line. */
export function footerHtml(parts: EmailParts): string {
  const to = parts.unsubscribeTo?.trim();
  const lines = [senderLine(parts), parts.address, to ? null : parts.optOut]
    .map((line) => line?.trim())
    .filter((line): line is string => Boolean(line))
    .map((line) => escapeHtml(line).replace(/\n/g, '<br>'));
  if (to) {
    const link = `<a href="${escapeHtml(unsubscribeHref(to))}" style="color:#6b7280;text-decoration:underline;">${UNSUBSCRIBE_LINK}</a>`;
    lines.push(`${escapeHtml(UNSUBSCRIBE_BEFORE)}${link}${escapeHtml(UNSUBSCRIBE_AFTER)}`);
  }
  return (
    '<div data-romva-footer="1" style="margin-top:24px;padding-top:12px;border-top:1px solid #e5e7eb;color:#6b7280;' +
    `font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;">${lines.join('<br>')}</div>`
  );
}

export function footerText(parts: EmailParts): string {
  const to = parts.unsubscribeTo?.trim();
  // Plain text has no "click here": the link itself is written out.
  const last = to ? `${UNSUBSCRIBE_BEFORE}click this link${UNSUBSCRIBE_AFTER.replace(/\.$/, '')}: ${unsubscribeHref(to)}` : parts.optOut.trim();
  return ['--', senderLine(parts), parts.address.trim(), last].filter(Boolean).join('\n');
}

/** The email as plain text (sent beside the HTML): the letter, the bidder (unless the letter is signed with it), the footer. */
export function emailText(parts: EmailParts): string {
  const signed = withoutSignerName(parts.letter, parts.bidder) !== null;
  return [parts.letter.trim(), signed ? null : parts.bidder?.trim() || null, footerText(parts)].filter(Boolean).join('\n\n');
}

const PLACES = /\{\{\s*(title|body|bidder|bidderCountry|client|clientLocation|footer)\s*\}\}/g;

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
  };
  const hasBody = /\{\{\s*body\s*\}\}/.test(html);
  const hasFooter = /\{\{\s*footer\s*\}\}/.test(html);
  let out = html.replace(PLACES, (_place, key: string) => values[key] ?? '');
  if (!hasBody) out = beforeBodyEnd(out, values['body']!);
  if (!hasFooter) out = beforeBodyEnd(out, values['footer']!);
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
}

const builtinView = (style: BuiltinStyle): StyleView => ({ key: style.key, name: style.name, html: style.html, builtin: true });

export async function listStyles(userId: string): Promise<StyleView[]> {
  const own = await prisma.upworkMailStyle.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
  return [...BUILTIN_STYLES.map(builtinView), ...own.map((row) => ({ key: row.id, name: row.name, html: row.html, builtin: false }))];
}

/** A style by its key, for this user; unknown (deleted): the default. */
export async function styleOf(userId: string, key: string | null | undefined): Promise<StyleView> {
  const builtin = BUILTIN_STYLES.find((style) => style.key === key);
  if (builtin) return builtinView(builtin);
  if (key && /^[0-9a-f-]{36}$/i.test(key)) {
    const row = await prisma.upworkMailStyle.findFirst({ where: { id: key, userId } });
    if (row) return { key: row.id, name: row.name, html: row.html, builtin: false };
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
