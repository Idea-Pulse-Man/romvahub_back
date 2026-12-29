/**
 * The signature in the email footer (2026-12-23, the user's example: a company email's footer): the bidder's full
 * name, job title, address, phones, WhatsApp, website, a closing line and a banner picture (the company and the
 * sending address were taken out the same day, as the user asked). One per bidder
 * name (My profile → Mail → Signature), so every job of that bidder carries it. A bidder without one keeps the
 * short footer ("Name, Country" and the address). The unsubscribe or "no more emails" line stays under both.
 *
 * Two looks (`layout`): "lines", one line under the other, and "logo" (the user's second example): the logo on the
 * left, a line, then the name and a row with an icon for each of phone, mobile, WhatsApp, address and website.
 */
import { BadRequestError } from '../http/errors.js';
import { contrast } from './mail-colors.js';
import { iconUrl, type MailIcon } from './mail-icons.js';
import { imageIdOf } from './mail-images.js';
import { escapeHtml, type EmailParts } from './mail-styles.js';

/** The most signatures a user keeps (as many as bidders). */
export const SIGNATURES_MAX = 100;

export const SIGNATURE_LAYOUTS = ['lines', 'logo'] as const;
export type SignatureLayout = (typeof SIGNATURE_LAYOUTS)[number];

export interface MailSignature {
  /** The bidder it belongs to: its name is the signature's first line. */
  bidder: string;
  layout: SignatureLayout;
  /** Left of the line in the "logo" look; null: the look without it. */
  logo: string | null;
  /** Null: the job title of the bidder's profile (`signatureFor`). */
  title: string | null;
  /** Line breaks kept; null: the bidder's address on the job. */
  address: string | null;
  phone: string | null;
  mobile: string | null;
  /** A line of its own; a full number (with the country code) opens a WhatsApp chat. The job's number goes before it. */
  whatsapp: string | null;
  website: string | null;
  /** The last line ("We pay our respects to…", a slogan). */
  closing: string | null;
  banner: string | null;
  bannerLink: string | null;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function signaturesOf(value: unknown): MailSignature[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw): MailSignature[] => {
    const row = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const text = (key: string) => (typeof row[key] === 'string' && row[key].trim() ? row[key].trim() : null);
    const bidder = text('bidder');
    if (!bidder) return [];
    return [
      {
        bidder,
        // One saved before there were two looks keeps its own.
        layout: row['layout'] === 'logo' ? 'logo' : 'lines',
        logo: text('logo'),
        title: text('title'),
        address: text('address'),
        phone: text('phone'),
        mobile: text('mobile'),
        whatsapp: text('whatsapp'),
        website: text('website'),
        closing: text('closing'),
        banner: text('banner'),
        bannerLink: text('bannerLink'),
      },
    ];
  });
}

/** The bidder's signature, with the job title of their profile when it has none; null: no signature. */
export function signatureFor(from: { signatures: MailSignature[]; bidders: Array<{ name: string; title: string | null }> }, bidder: string | null | undefined): MailSignature | null {
  const found = bidder?.trim() ? from.signatures.find((one) => sameName(one.bidder, bidder)) : null;
  return found ? { ...found, title: found.title ?? from.bidders.find((one) => sameName(one.name, found.bidder))?.title ?? null } : null;
}

export function webLink(value: string | null | undefined, what: string): string | null {
  const text = value?.trim();
  if (!text) return null;
  const url = /^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`;
  if (!/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(url) || !URL.canParse(url)) throw new BadRequestError(`${what}: that is not a web address.`);
  return url;
}

export type SignatureInput = { bidder: string } & { [K in keyof Omit<MailSignature, 'bidder'>]?: MailSignature[K] | null };

/** A picture's link: romva's own (they may be relative on a local server), or any https one. */
function pictureLink(value: string | null | undefined, what: string): string | null {
  const picture = value?.trim() || null;
  if (picture?.startsWith('/') && imageIdOf(picture)) return picture;
  const url = webLink(picture, what);
  if (url && !/^https:/i.test(url)) throw new BadRequestError(`${what} needs an https link (or upload it).`);
  return url;
}

/** A signature as typed, checked and trimmed. */
export function cleanSignature(input: SignatureInput): MailSignature {
  const line = (value: string | null | undefined, max: number) => value?.replace(/\s+/g, ' ').trim().slice(0, max) || null;
  const lines = (value: string | null | undefined, max: number) =>
    value?.replace(/\r\n?/g, '\n').split('\n').map((one) => one.trim()).filter(Boolean).join('\n').slice(0, max) || null;
  return {
    bidder: line(input.bidder, 80) ?? '',
    layout: input.layout ?? 'lines',
    logo: pictureLink(input.logo, 'The logo'),
    title: line(input.title, 120),
    address: lines(input.address, 300),
    phone: line(input.phone, 40),
    mobile: line(input.mobile, 40),
    whatsapp: line(input.whatsapp, 40),
    website: webLink(input.website, 'The website'),
    closing: lines(input.closing, 600),
    banner: pictureLink(input.banner, 'The banner picture'),
    bannerLink: webLink(input.bannerLink, 'The banner’s link'),
  };
}

/** The list with this bidder's signature put in, or (null) taken out. */
export function withSignature(list: MailSignature[], bidder: string, signature: MailSignature | null): MailSignature[] {
  const others = list.filter((one) => !sameName(one.bidder, bidder));
  return signature ? [signature, ...others].slice(0, SIGNATURES_MAX) : others;
}

/** "+61 (0) 45256 1726" → "tel:+61452561726": the "(0)" is only dialed inside the country. */
const telHref = (phone: string) => `tel:${phone.replace(/\(0\)/g, '').replace(/(?!^\+)[^\d]/g, '')}`;

/** "+63 900 000 0000" → its wa.me chat; null: a number without its country code ("0900…"), which wa.me cannot open. */
export function whatsappHref(phone: string): string | null {
  const digits = phone.replace(/\(0\)/g, '').replace(/\D/g, '').replace(/^00/, '');
  return /^[1-9]\d{7,14}$/.test(digits) ? `https://wa.me/${digits}` : null;
}

const siteName = (url: string) => url.replace(/^https?:\/\//i, '').replace(/\/$/, '');

/** The lines both the HTML and the text show. */
function facts(sig: MailSignature, parts: EmailParts) {
  const address = sig.address ?? (parts.address.trim() || null);
  const country = parts.bidderCountry?.trim() || null;
  return {
    // The country goes under the address, unless the address has it.
    address: [address, country && !address?.toLowerCase().includes(country.toLowerCase()) ? country : null].filter(Boolean).join('\n'),
    whatsapp: parts.whatsapp?.trim() || sig.whatsapp,
    phones: [sig.phone ? { label: 'T', number: sig.phone } : null, sig.mobile ? { label: 'M', number: sig.mobile } : null].filter((one) => one !== null),
  };
}

const LINK = 'color:#1155cc;text-decoration:underline;';

const br = (text: string) => escapeHtml(text).replace(/\n/g, '<br>');

/** The "logo" look: a table, as Outlook places nothing side by side without one. */
function logoLook(sig: MailSignature, parts: EmailParts): string {
  const { address, whatsapp } = facts(sig, parts);
  const link = (href: string | null, text: string) =>
    href ? `<a href="${escapeHtml(href)}" style="color:#111827;text-decoration:underline;">${escapeHtml(text)}</a>` : escapeHtml(text);
  const row = (icon: MailIcon, alt: string, html: string | null) =>
    html
      ? `<tr><td width="30" valign="top" style="width:30px;padding:5px 0 0 0;"><img src="${escapeHtml(iconUrl(icon))}" alt="${alt}" width="14" height="14" style="display:block;width:14px;height:14px;border:0;font-size:9px;"></td>` +
        `<td valign="top" style="padding:2px 0;font-size:13px;line-height:20px;color:#111827;word-break:break-word;">${html}</td></tr>`
      : '';
  const rows =
    row('phone', 'Tel', sig.phone && link(telHref(sig.phone), sig.phone)) +
    row('mobile', 'Mob', sig.mobile && link(telHref(sig.mobile), sig.mobile)) +
    row('whatsapp', 'WA', whatsapp && link(whatsappHref(whatsapp), whatsapp)) +
    row('place', 'Adr', address && br(address)) +
    row('link', 'Web', sig.website && link(sig.website, siteName(sig.website)));
  const logo = sig.logo ? `<img src="${escapeHtml(sig.logo)}" alt="${escapeHtml(sig.bidder)}" width="130" style="display:block;width:130px;height:auto;border:0;">` : '';
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;font-family:Tahoma,Verdana,'Segoe UI',Arial,sans-serif;"><tr>` +
    (logo ? `<td width="130" valign="middle" style="width:130px;padding:0 16px 0 0;">${sig.website ? `<a href="${escapeHtml(sig.website)}" style="text-decoration:none;">${logo}</a>` : logo}</td>` : '') +
    `<td valign="middle" style="${logo ? 'border-left:1px solid #111827;padding:2px 0 2px 16px;' : 'padding:0;'}">` +
    `<div style="font-size:17px;line-height:24px;font-weight:bold;color:#111827;">${escapeHtml(sig.bidder)}</div>` +
    (sig.title ? `<div style="font-size:13px;line-height:22px;color:#111827;">${escapeHtml(sig.title)}</div>` : '') +
    (rows ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin-top:14px;">${rows}</table>` : '') +
    '</td></tr></table>'
  );
}

/** The "lines" look. */
function linesLook(sig: MailSignature, parts: EmailParts): string {
  const { address, phones, whatsapp } = facts(sig, parts);
  const chat = whatsapp ? whatsappHref(whatsapp) : null;
  const contact = [
    address ? br(address) : null,
    phones.length ? phones.map((one) => `${one.label} <a href="${escapeHtml(telHref(one.number))}" style="${LINK}">${escapeHtml(one.number)}</a>`).join(' | ') : null,
    whatsapp ? `WhatsApp ${chat ? `<a href="${chat}" style="${LINK}">${escapeHtml(whatsapp)}</a>` : escapeHtml(whatsapp)}` : null,
  ].filter(Boolean);
  return (
    `<div style="font-size:14px;font-weight:bold;color:#111827;">${escapeHtml(sig.bidder)}</div>` +
    (sig.title ? `<div style="font-size:13px;">${escapeHtml(sig.title)}</div>` : '') +
    (contact.length ? `<div style="margin-top:10px;">${contact.join('<br>')}</div>` : '') +
    (sig.website ? `<div style="margin-top:4px;font-size:13px;font-weight:bold;"><a href="${escapeHtml(sig.website)}" style="${LINK}">${escapeHtml(siteName(sig.website))}</a></div>` : '')
  );
}

/** The signature block. On a dark brand's background it sits on a white box, so its words can be read. */
export function signatureHtml(sig: MailSignature, parts: EmailParts): string {
  const logo = sig.layout === 'logo';
  const image = sig.banner
    ? `<img src="${escapeHtml(sig.banner)}" alt="${escapeHtml(sig.bidder)}" width="450" style="display:block;width:100%;max-width:450px;height:auto;border:0;">`
    : '';
  const dark = parts.brand ? contrast('#1f2937', parts.brand.bg) < 4.5 : false;
  return (
    `<div style="color:#1f2937;font-size:12px;line-height:1.5;${dark ? 'background:#ffffff;padding:16px;border-radius:6px;' : ''}">` +
    (logo ? logoLook(sig, parts) : linesLook(sig, parts)) +
    (sig.closing ? `<div style="margin-top:${logo ? 14 : 6}px;">${br(sig.closing)}</div>` : '') +
    (image ? `<div style="margin-top:20px;">${sig.bannerLink ? `<a href="${escapeHtml(sig.bannerLink)}" style="text-decoration:none;">${image}</a>` : image}</div>` : '') +
    '</div>'
  );
}

export function signatureText(sig: MailSignature, parts: EmailParts): string {
  const { address, phones, whatsapp } = facts(sig, parts);
  return [sig.bidder, sig.title, address, phones.map((one) => `${one.label} ${one.number}`).join(' | '), whatsapp ? `WhatsApp ${whatsapp}` : null, sig.website ? siteName(sig.website) : null, sig.closing].filter(Boolean).join('\n');
}
