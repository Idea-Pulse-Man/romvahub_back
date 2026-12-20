/**
 * betaU from romva (PLAN.md §3 C, 2026-12-18): an Upwork Admin uploads a betaU zip (Upwork → Tokens), and
 * every Upwork user downloads the newest one from the Upwork Dashboard. Only the extension's own files are
 * kept on upload (no .git, tests, tools or notes, even when the zip has them). Each download is a copy with
 * its own id (romva-copy.json in the zip); betaU 2.7.0+ says it with every call, so the Tokens page shows when
 * a token is used with someone else's copy. betaU's token answer says the newest version, for its notice.
 */
import JSZip from 'jszip';
import { BadRequestError, NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';

/** The builds kept: the newest ones. */
const KEEP = 5;
/** What a betaU copy is made of; anything else in an uploaded zip is left out. */
const OWN_FILE = /^(?:manifest\.json|[\w.-]+\.(?:js|html|css)|lib\/[\w.-]+\.js|icons\/[\w.-]+\.png)$/;
const COPY_FILE = 'romva-copy.json';

export interface BetaUBuild {
  version: string;
  size: number;
  uploadedAt: string;
}

/** An uploaded zip → only betaU's own files (from a folder in it, too: "betaU/manifest.json"). */
async function cleanZip(buffer: Buffer): Promise<{ version: string; zip: Buffer }> {
  let input: JSZip;
  try {
    input = await JSZip.loadAsync(buffer);
  } catch {
    throw new BadRequestError('This is not a .zip file.');
  }
  const manifestPath = Object.keys(input.files)
    .filter((path) => /(^|\/)manifest\.json$/.test(path) && !/(^|\/)(?:\.git|node_modules|test|tools)\//.test(path))
    .sort((a, b) => a.length - b.length)[0];
  if (!manifestPath) throw new BadRequestError('The zip has no manifest.json: zip the betaU folder.');
  const prefix = manifestPath.slice(0, -'manifest.json'.length);
  let manifest: { name?: unknown; version?: unknown };
  try {
    manifest = JSON.parse(await input.file(manifestPath)!.async('string')) as typeof manifest;
  } catch {
    throw new BadRequestError('Its manifest.json cannot be read.');
  }
  if (manifest.name !== 'betaU' || typeof manifest.version !== 'string' || !/^\d+(\.\d+){1,3}$/.test(manifest.version)) {
    throw new BadRequestError('This is not betaU: its manifest.json names another extension, or no version.');
  }
  const out = new JSZip();
  for (const [path, entry] of Object.entries(input.files)) {
    if (entry.dir || !path.startsWith(prefix)) continue;
    const own = path.slice(prefix.length);
    if (OWN_FILE.test(own) && own !== COPY_FILE) out.file(own, await entry.async('nodebuffer'));
  }
  return { version: manifest.version, zip: await out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) };
}

/** An Upwork Admin's upload: kept as the newest betaU (the oldest beyond 5 removed). */
export async function uploadBuild(userId: string, buffer: Buffer): Promise<BetaUBuild> {
  const { version, zip } = await cleanZip(buffer);
  const row = await prisma.upworkBetauBuild.create({ data: { version, size: zip.length, zip: new Uint8Array(zip), uploadedById: userId }, select: { version: true, size: true, createdAt: true } });
  const old = await prisma.upworkBetauBuild.findMany({ orderBy: { createdAt: 'desc' }, skip: KEEP, select: { id: true } });
  if (old.length) await prisma.upworkBetauBuild.deleteMany({ where: { id: { in: old.map((b) => b.id) } } });
  return { version: row.version, size: row.size, uploadedAt: row.createdAt.toISOString() };
}

/** The newest betaU on romva, or null. */
export async function latestBuild(): Promise<BetaUBuild | null> {
  const row = await prisma.upworkBetauBuild.findFirst({ orderBy: { createdAt: 'desc' }, select: { version: true, size: true, createdAt: true } });
  return row ? { version: row.version, size: row.size, uploadedAt: row.createdAt.toISOString() } : null;
}

/** The newest betaU for this user: a copy of their own (romva-copy.json carries its id). */
export async function downloadBuild(userId: string): Promise<{ name: string; zip: Buffer }> {
  const row = await prisma.upworkBetauBuild.findFirst({ orderBy: { createdAt: 'desc' }, select: { version: true, zip: true } });
  if (!row) throw new NotFoundError('No betaU on romva yet: an Upwork Admin uploads it on Upwork → Tokens.');
  const copy = await prisma.upworkBetauCopy.create({ data: { userId, version: row.version }, select: { id: true } });
  const zip = await JSZip.loadAsync(row.zip);
  zip.file(COPY_FILE, JSON.stringify({ copy: copy.id, version: row.version }));
  return { name: `betaU-${row.version}.zip`, zip: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The copy each token was last seen with (written only when it changes). */
const seen = new Map<string, string>();

/** betaU said which copy it is (X-BetaU-Copy): kept on its token. */
export async function noteCopy(tokenId: string, copyId: string): Promise<void> {
  if (!UUID.test(copyId) || seen.get(tokenId) === copyId) return;
  seen.set(tokenId, copyId);
  await prisma.upworkToken.update({ where: { id: tokenId }, data: { copyId } }).catch(() => undefined);
}

/** For the Tokens page: whose copy each token is used with, when it is someone else's ({ tokenId: email }). */
export async function copiesOfOthers(tokens: Array<{ id: string; userId: string; copyId: string | null }>): Promise<Record<string, string>> {
  const ids = [...new Set(tokens.map((t) => t.copyId).filter((id): id is string => Boolean(id)))];
  if (!ids.length) return {};
  const copies = await prisma.upworkBetauCopy.findMany({ where: { id: { in: ids } }, select: { id: true, userId: true } });
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(copies.map((c) => c.userId))] } }, select: { id: true, email: true } });
  const out: Record<string, string> = {};
  for (const token of tokens) {
    const copy = copies.find((c) => c.id === token.copyId);
    if (copy && copy.userId !== token.userId) out[token.id] = users.find((u) => u.id === copy.userId)?.email ?? 'another user';
  }
  return out;
}
