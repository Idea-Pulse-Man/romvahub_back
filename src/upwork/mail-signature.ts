/**
 * The signature in the email footer (2026-12-23, the user's example: a company email's footer): the bidder's full
 * name, job title, company, address, phones, email, website, a closing line and a banner picture. One per bidder
 * name (My profile → Mail → Signature), so every job of that bidder carries it. A bidder without one keeps the
 * short footer ("Name, Country" and the address). The unsubscribe or "no more emails" line stays under both.
 */
import { BadRequestError } from '../http/errors.js';
import { contrast } from './mail-colors.js';
import { imageIdOf } from './mail-images.js';
import { escapeHtml, type EmailParts } from './mail-styles.js';

/** The most signatures a user keeps (as many as bidders). */
export const SIGNATURES_MAX = 100;

export interface MailSignature {
  /** The bidder it belongs to: its name is the signature's first line. */
  bidder: string;
  title: string | null;
  company: string | null;
  /** Line breaks kept; null: the bidder's address on the job. */
  address: string | null;
  phone: string | null;
  mobile: string | null;
  /** A line of its own; a full number (with the country code) opens a WhatsApp chat. */
  whatsapp: string | null;
  /** The address the email is sent from, as a line. */
  showEmail: boolean;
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
        title: text('title'),
        company: text('company'),
        address: text('address'),
        phone: text('phone'),
        mobile: text('mobile'),
        whatsapp: text('whatsapp'),
        showEmail: row['showEmail'] !== false,
        website: text('website'),
        closing: text('closing'),
        banner: text('banner'),
        bannerLink: text('bannerLink'),
      },
    ];
  });
}

/** The bidder's signature; null: none. */
export function signatureFor(list: MailSignature[], bidder: string | null | undefined): MailSignature | null {
  return bidder?.trim() ? (list.find((one) => sameName(one.bidder, bidder)) ?? null) : null;
}

export function webLink(value: string | null | undefined, what: string): string | null {
  const text = value?.trim();
  if (!text) return null;
  const url = /^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`;
  if (!/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(url) || !URL.canParse(url)) throw new BadRequestError(`${what}: that is not a web address.`);
  return url;
}

export type SignatureInput = { bidder: string } & { [K in keyof Omit<MailSignature, 'bidder'>]?: MailSignature[K] | null };

/** A signature as typed, checked and trimmed. */
export function cleanSignature(input: SignatureInput): MailSignature {
  const line = (value: string | null | undefined, max: number) => value?.replace(/\s+/g, ' ').trim().slice(0, max) || null;
  const lines = (value: string | null | undefined, max: number) =>
    value?.replace(/\r\n?/g, '\n').split('\n').map((one) => one.trim()).filter(Boolean).join('\n').slice(0, max) || null;
  const picture = input.banner?.trim() || null;
  // romva's own picture links may be relative on a local server.
  const own = picture && picture.startsWith('/') && imageIdOf(picture);
  const banner = own ? picture : webLink(picture, 'The banner picture');
  if (banner && !own && !/^https:/i.test(banner)) throw new BadRequestError('The banner picture needs an https link (or upload it).');
  return {
    bidder: line(input.bidder, 80) ?? '',
    title: line(input.title, 120),
    company: line(input.company, 120),
    address: lines(input.address, 300),
    phone: line(input.phone, 40),
    mobile: line(input.mobile, 40),
    whatsapp: line(input.whatsapp, 40),
    showEmail: input.showEmail !== false,
    website: webLink(input.website, 'The website'),
    closing: lines(input.closing, 600),
    banner,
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
function whatsappHref(phone: string): string | null {
  const digits = phone.replace(/\(0\)/g, '').replace(/\D/g, '').replace(/^00/, '');
  return /^[1-9]\d{7,14}$/.test(digits) ? `https://wa.me/${digits}` : null;
}

const siteName = (url: string) => url.replace(/^https?:\/\//i, '').replace(/\/$/, '');

/** The lines both the HTML and the text show. */
function facts(sig: MailSignature, parts: EmailParts) {
  const address = sig.address ?? (parts.address.trim() || null);
  const country = parts.bidderCountry?.trim() || null;
  return {
    role: [sig.title, sig.company].filter(Boolean).join(', '),
    // The country goes under the address, unless the address has it.
    address: [address, country && !address?.toLowerCase().includes(country.toLowerCase()) ? country : null].filter(Boolean).join('\n'),
    phones: [sig.phone ? { label: 'T', number: sig.phone } : null, sig.mobile ? { label: 'M', number: sig.mobile } : null].filter((one) => one !== null),
    email: sig.showEmail ? parts.from?.trim() || null : null,
  };
}

const LINK = 'color:#1155cc;text-decoration:underline;';

/** The signature block. On a dark brand's background it sits on a white box, so its words can be read. */
export function signatureHtml(sig: MailSignature, parts: EmailParts): string {
  const { role, address, phones, email } = facts(sig, parts);
  const br = (text: string) => escapeHtml(text).replace(/\n/g, '<br>');
  const chat = sig.whatsapp ? whatsappHref(sig.whatsapp) : null;
  const contact = [
    address ? br(address) : null,
    phones.length ? phones.map((one) => `${one.label} <a href="${escapeHtml(telHref(one.number))}" style="${LINK}">${escapeHtml(one.number)}</a>`).join(' | ') : null,
    sig.whatsapp ? `WhatsApp ${chat ? `<a href="${chat}" style="${LINK}">${escapeHtml(sig.whatsapp)}</a>` : escapeHtml(sig.whatsapp)}` : null,
    email ? `<a href="mailto:${escapeHtml(email)}" style="${LINK}">${escapeHtml(email)}</a>` : null,
  ].filter(Boolean);
  const image = sig.banner
    ? `<img src="${escapeHtml(sig.banner)}" alt="${escapeHtml(sig.company ?? sig.bidder)}" width="450" style="display:block;width:100%;max-width:450px;height:auto;border:0;">`
    : '';
  const dark = parts.brand ? contrast('#1f2937', parts.brand.bg) < 4.5 : false;
  return (
    `<div style="color:#1f2937;font-size:12px;line-height:1.5;${dark ? 'background:#ffffff;padding:16px;border-radius:6px;' : ''}">` +
    `<div style="font-size:14px;font-weight:bold;color:#111827;">${escapeHtml(sig.bidder)}</div>` +
    (role ? `<div style="font-size:13px;">${escapeHtml(role)}</div>` : '') +
    (contact.length ? `<div style="margin-top:10px;">${contact.join('<br>')}</div>` : '') +
    (sig.website ? `<div style="margin-top:4px;font-size:13px;font-weight:bold;"><a href="${escapeHtml(sig.website)}" style="${LINK}">${escapeHtml(siteName(sig.website))}</a></div>` : '') +
    (sig.closing ? `<div style="margin-top:6px;">${br(sig.closing)}</div>` : '') +
    (image ? `<div style="margin-top:20px;">${sig.bannerLink ? `<a href="${escapeHtml(sig.bannerLink)}" style="text-decoration:none;">${image}</a>` : image}</div>` : '') +
    '</div>'
  );
}

export function signatureText(sig: MailSignature, parts: EmailParts): string {
  const { role, address, phones, email } = facts(sig, parts);
  return [sig.bidder, role, address, phones.map((one) => `${one.label} ${one.number}`).join(' | '), sig.whatsapp ? `WhatsApp ${sig.whatsapp}` : null, email, sig.website ? siteName(sig.website) : null, sig.closing].filter(Boolean).join('\n');
}
