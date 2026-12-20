/**
 * A reference work's picture (PLAN.md §4 part E, 2026-12-19): the site's own share image (og:image), else a
 * screenshot of the page in the headless Chrome romva already runs for the Resume PDFs. Kept as a mail picture and
 * reused for 30 days. Free: no AI, no service.
 *
 * Every fetch is a public http(s) address only (the job-page fetch's SSRF checks); the screenshot's browser refuses
 * requests to local addresses.
 */
import { isIP } from 'node:net';
import * as cheerio from 'cheerio';
import { assertFetchable, fetchJobPage, isPublicAddress } from '../jobs/fetch-page.js';
import { logger } from '../logger.js';
import { imageFrom, saveImage, type MailImageView } from './mail-images.js';

const IMAGE_MAX = 5_000_000;
const TIMEOUT_MS = 15_000;
/** A page that gave no picture is not tried again for an hour. */
const MISS_MS = 60 * 60_000;

const running = new Map<string, Promise<MailImageView | null>>();
const missed = new Map<string, number>();

/** How the picture is taken (tests swap these). */
export const pictureTakers = {
  /** The page's share image link, else null. */
  shareImage: async (pageUrl: string): Promise<string | null> => {
    const page = await fetchJobPage(pageUrl);
    const $ = cheerio.load(page.html);
    const link =
      $('meta[property="og:image:secure_url"]').attr('content') ??
      $('meta[property="og:image"]').attr('content') ??
      $('meta[name="og:image"]').attr('content') ??
      $('meta[name="twitter:image"]').attr('content') ??
      $('meta[property="twitter:image"]').attr('content') ??
      $('link[rel="image_src"]').attr('href') ??
      null;
    if (!link?.trim()) return null;
    try {
      return new URL(link.trim(), page.finalUrl).toString();
    } catch {
      return null;
    }
  },
  /** The picture's bytes (redirects checked one by one). */
  download: async (imageUrl: string): Promise<Buffer> => {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let target = imageUrl;
    for (let hop = 0; hop <= 5; hop += 1) {
      const url = await assertFetchable(target);
      const response = await fetch(url, { redirect: 'manual', signal, headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) romva', accept: 'image/*' } });
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => undefined);
        target = new URL(location, url).toString();
        continue;
      }
      if (!response.ok) throw new Error(`the picture answered ${response.status}`);
      if (!/^image\//i.test(response.headers.get('content-type') ?? '')) throw new Error('not a picture');
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > IMAGE_MAX) throw new Error('the picture is too big');
      return bytes;
    }
    throw new Error('too many redirects');
  },
  /** A 1200×800 screenshot of the page's top. */
  screenshot: async (pageUrl: string): Promise<Buffer> => {
    await assertFetchable(pageUrl);
    const { withPage } = await import('../resume/template/pdf.js');
    return withPage(async (page) => {
      await page.setViewport({ width: 1200, height: 800 });
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        let host = '';
        try {
          host = new URL(request.url()).hostname.replace(/^\[|\]$/g, '');
        } catch {
          void request.abort();
          return;
        }
        const local = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || (isIP(host) !== 0 && !isPublicAddress(host));
        const scheme = /^(https?|data|blob):/i.test(request.url());
        if (local || !scheme) void request.abort();
        else void request.continue();
      });
      await page.goto(pageUrl, { waitUntil: 'networkidle2', timeout: TIMEOUT_MS }).catch(async (error: unknown) => {
        // A page that never goes quiet (chat widgets, trackers) is still shown as it is.
        if (!(error instanceof Error) || !/timeout/i.test(error.message)) throw error;
      });
      const shot = await page.screenshot({ type: 'jpeg', quality: 80, clip: { x: 0, y: 0, width: 1200, height: 800 } });
      return Buffer.from(shot);
    });
  },
};

/** The picture kept for this page (null: none yet). */
export async function keptPicture(userId: string, pageUrl: string): Promise<MailImageView | null> {
  return imageFrom(userId, pageUrl);
}

/** Takes (or reuses) the page's picture; null: the site gave none, or blocked it. Never throws. */
export async function pictureOf(userId: string, pageUrl: string): Promise<MailImageView | null> {
  const kept = await imageFrom(userId, pageUrl);
  if (kept) return kept;
  const key = `${userId} ${pageUrl}`;
  if ((missed.get(key) ?? 0) > Date.now() - MISS_MS) return null;
  const now = running.get(key);
  if (now) return now;
  const work = (async () => {
    try {
      const share = await pictureTakers.shareImage(pageUrl).catch(() => null);
      if (share) {
        const bytes = await pictureTakers.download(share).catch(() => null);
        if (bytes) {
          const saved = await saveImage(userId, bytes, pageUrl).catch(() => null);
          if (saved) return saved;
        }
      }
      const shot = await pictureTakers.screenshot(pageUrl);
      return await saveImage(userId, shot, pageUrl);
    } catch (error) {
      logger.info({ err: error instanceof Error ? error.message : error, pageUrl }, 'No picture for a reference work');
      missed.set(key, Date.now());
      return null;
    } finally {
      running.delete(key);
    }
  })();
  running.set(key, work);
  return work;
}

/** Whether a picture is being taken for this page now (the page shows "getting pictures…"). */
export const pictureRunning = (userId: string, pageUrl: string) => running.has(`${userId} ${pageUrl}`);

/** Whether this page gave no picture lately. */
export const pictureMissed = (userId: string, pageUrl: string) => (missed.get(`${userId} ${pageUrl}`) ?? 0) > Date.now() - MISS_MS;
