/**
 * Pictures for emails (PLAN.md §4, 2026-12-19): a logo or a project picture the user uploads, and the reference
 * works' pictures romva takes itself (`site-picture.ts`). An email can only show a picture reliably from an https
 * link, so romva keeps them and serves them at a public link (no sign-in: the reader's mail app fetches it).
 *
 * Every picture is made at most 1200px wide (sharp: crisp at the 600px an email shows it), JPEG, or PNG when it is
 * see-through (a logo).
 */
import { Router } from 'express';
import sharp from 'sharp';
import { env } from '../env.js';
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';

/** The biggest upload. */
export const IMAGE_MAX_BYTES = 2_000_000;

/** Where an email's reader can reach romva: PUBLIC_URL, else the first https CORS origin; null on a local server. */
export const mailPublic = {
  base: (): string | null => {
    const url = env.PUBLIC_URL ?? env.corsOrigins.find((origin) => origin.startsWith('https://')) ?? null;
    return url ? url.replace(/\/+$/, '') : null;
  },
};

const PATH = '/api/upwork/mail-images/';

/** A picture's link (absolute when romva has a public address; on a local server, the page's own). */
export function imageUrl(id: string, contentType = 'image/jpeg'): string {
  const ext = contentType === 'image/png' ? 'png' : 'jpg';
  return `${mailPublic.base() ?? ''}${PATH}${id}.${ext}`;
}

/** The picture id in one of romva's picture links, else null. */
export function imageIdOf(url: string): string | null {
  const match = /\/api\/upwork\/mail-images\/([0-9a-f-]{36})(?:\.\w+)?/i.exec(url);
  return match ? match[1]!.toLowerCase() : null;
}

export interface MailImageView {
  id: string;
  url: string;
  width: number;
  height: number;
  sourceUrl: string | null;
  createdAt: string;
}

const viewOf = (row: { id: string; contentType: string; width: number; height: number; sourceUrl: string | null; createdAt: Date }): MailImageView => ({
  id: row.id,
  url: imageUrl(row.id, row.contentType),
  width: row.width,
  height: row.height,
  sourceUrl: row.sourceUrl,
  createdAt: row.createdAt.toISOString(),
});

/** Keeps a picture (made small); `sourceUrl`: the page it was taken from. */
export async function saveImage(userId: string, input: Buffer, sourceUrl: string | null = null): Promise<MailImageView> {
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    meta = await sharp(input).metadata();
  } catch {
    throw new BadRequestError('That is not a picture romva can read (png, jpg, gif or webp).');
  }
  if (!meta.width || !meta.height) throw new BadRequestError('That is not a picture romva can read (png, jpg, gif or webp).');
  const png = Boolean(meta.hasAlpha);
  const resized = sharp(input, { animated: false }).rotate().resize({ width: 1200, withoutEnlargement: true });
  const { data, info } = await (png ? resized.png({ compressionLevel: 9 }) : resized.flatten({ background: '#ffffff' }).jpeg({ quality: 82, mozjpeg: true })).toBuffer({
    resolveWithObject: true,
  });
  const row = await prisma.upworkMailImage.create({
    data: { userId, contentType: png ? 'image/png' : 'image/jpeg', data, width: info.width, height: info.height, sourceUrl },
  });
  return viewOf(row);
}

/** The user's uploaded pictures, newest first. */
export async function listImages(userId: string): Promise<MailImageView[]> {
  const rows = await prisma.upworkMailImage.findMany({
    where: { userId, sourceUrl: null },
    orderBy: { createdAt: 'desc' },
    take: 60,
    select: { id: true, contentType: true, width: true, height: true, sourceUrl: true, createdAt: true },
  });
  return rows.map(viewOf);
}

export async function removeImage(userId: string, id: string): Promise<MailImageView[]> {
  const { count } = await prisma.upworkMailImage.deleteMany({ where: { id, userId } });
  if (!count) throw new NotFoundError('No such picture of yours.');
  return listImages(userId);
}

/** A picture taken from `sourceUrl` in the last 30 days (null: none). */
export async function imageFrom(userId: string, sourceUrl: string): Promise<MailImageView | null> {
  const row = await prisma.upworkMailImage.findFirst({
    where: { userId, sourceUrl, createdAt: { gt: new Date(Date.now() - 30 * 86_400_000) } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, contentType: true, width: true, height: true, sourceUrl: true, createdAt: true },
  });
  return row ? viewOf(row) : null;
}

/** The public link: any mail app may fetch a picture by its (random) id. */
export const mailImagesRouter = Router();
mailImagesRouter.get('/:file', async (req, res) => {
  const id = /^([0-9a-f-]{36})(?:\.\w+)?$/i.exec(String(req.params['file'] ?? ''))?.[1];
  const row = id ? await prisma.upworkMailImage.findUnique({ where: { id }, select: { data: true, contentType: true } }) : null;
  if (!row) {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', row.contentType);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.end(Buffer.from(row.data));
});
