/**
 * The small icons of the "Logo and icons" signature (2026-12-23, mail-signature.ts): phone, mobile, WhatsApp, place
 * and link. Mail apps show no SVG (Gmail, Outlook), so each is served as a PNG at a public link, three times the
 * size it is shown at. One mid gray: it can be read on white and in a mail app's dark mode, which leaves pictures as
 * they are.
 */
import { Router } from 'express';
import sharp from 'sharp';
import { mailPublic } from './mail-images.js';

const COLOR = '#5f6673';
const HANDSET =
  'M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z';

/** Drawn on 24 × 24. */
const ICONS = {
  phone: `<path d="${HANDSET}"/>`,
  mobile: '<path fill-rule="evenodd" d="M7 1h10a2 2 0 0 1 2 2v18a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2zm0 4v13h10V5z"/>',
  whatsapp:
    `<path fill="none" stroke="${COLOR}" stroke-width="2" stroke-linejoin="round" d="M2.3 21.7l1.4-5A9.6 9.6 0 1 1 7.4 20.3z"/>` +
    `<path transform="translate(5.9 5.7) scale(.52)" d="${HANDSET}"/>`,
  place: '<path fill-rule="evenodd" d="M12 1.5A7.5 7.5 0 0 0 4.5 9c0 5.6 7.5 13.5 7.5 13.5S19.5 14.6 19.5 9A7.5 7.5 0 0 0 12 1.5zM12 12a3 3 0 1 1 0-6 3 3 0 0 1 0 6z"/>',
  link: '<path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"/>',
} as const;

export type MailIcon = keyof typeof ICONS;

export const iconUrl = (icon: MailIcon): string => `${mailPublic.base() ?? ''}/api/upwork/mail-images/icon/${icon}.png`;

const made = new Map<string, Buffer>();

export async function iconPicture(file: string): Promise<Buffer | null> {
  const name = /^([a-z]+)\.png$/.exec(file)?.[1];
  if (!name || !Object.hasOwn(ICONS, name)) return null;
  const kept = made.get(name);
  if (kept) return kept;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="${COLOR}">${ICONS[name as MailIcon]}</svg>`;
  const out = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
  made.set(name, out);
  return out;
}

/** /api/upwork/mail-images/icon/<name>.png (public: mail apps fetch it). */
export const mailIconsRouter = Router();
mailIconsRouter.get('/:file', async (req, res) => {
  const picture = await iconPicture(String(req.params['file'] ?? ''));
  if (!picture) {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.end(picture);
});
