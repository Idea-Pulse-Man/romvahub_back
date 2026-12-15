import { isAdmin, type Actor } from '../auth/actor.js';
import { decryptSecret, encryptSecret } from '../crypto/secret-box.js';
import { Prisma } from '../generated/prisma/client.js';
import { AppError, BadRequestError, ForbiddenError, NotFoundError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { assertProfileAccess } from './profile-prompts.service.js';
import { publish } from './question-live.js';
import {
  MAX_DEFAULTS_BYTES,
  type ApplyDefaultsDoc,
  type SaveApplyDefaultsInput,
  type SavedAnswerInput,
} from './apply-defaults.schemas.js';

/**
 * A Profile's shared answer defaults for application forms — what betaR's
 * Defaults page edits and every betaR on the Profile loads:
 *
 *   - the defaults document (one JSON per Profile, see apply-defaults.schemas.ts),
 *     versioned: a save names the version it started from, and a save made on
 *     an older version is refused with the newer one (409), so two bidders
 *     never overwrite each other unseen;
 *   - every saved version (History; an admin restores one as a new version);
 *   - saved answers (the Autofill window's "Save to profile"), kept apart so
 *     adding one never clashes with someone's save;
 *   - the password for job-site accounts (Workday, iCIMS…), encrypted, kept
 *     apart from the document and never in it.
 *
 * Readable and editable by the same people as the Profile's prompts and Avoid
 * lists: an admin, a User the Profile is shared with, and the Profile's token.
 */

/** A save refused because the Profile's defaults changed since `baseVersion`; `data` is the newer version. */
export class DefaultsConflictError extends AppError {
  constructor(message: string, data: unknown) {
    super(409, 'CONFLICT', message, undefined, data);
  }
}

/** Most saved answers kept per Profile, and History versions listed. */
export const MAX_SAVED_ANSWERS = 500;
export const HISTORY_LIMIT = 100;

/** A question in lower case, without punctuation or repeated spaces: one saved answer per question. */
export function questionKey(question: string): string {
  return question
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);
}

/** Who saved, as History shows it: "maria · chrome · 0fde9aef" ("token · …" for a Profile token). */
async function whoSaved(actor: Actor, computer: string): Promise<string> {
  let who = 'token';
  if (!actor.profileId) {
    const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { email: true } });
    who = (user?.email ?? '').split('@')[0] || 'user';
  }
  return [who, computer.trim()].filter(Boolean).join(' · ').slice(0, 120);
}

/** The Profile's own job-form answers, for a first document (betaR maps them onto its fields). */
async function seedFromProfile(profileId: string): Promise<Record<string, string | string[]>> {
  const row = await prisma.profile.findUniqueOrThrow({
    where: { id: profileId },
    select: {
      gender: true,
      ethnicity: true,
      veteranStatus: true,
      disabilityStatus: true,
      lgbtqIdentity: true,
      securityClearance: true,
      noticePeriod: true,
      openToRelocation: true,
      timezone: true,
      authorizedCountries: true,
      drugTestWillingness: true,
    },
  });
  return Object.fromEntries(Object.entries(row).filter(([, value]) => (Array.isArray(value) ? value.length > 0 : String(value ?? '').trim() !== '')));
}

export interface SavedAnswerView {
  id: string;
  question: string;
  answer: unknown;
  site: string;
  savedBy: string;
  at: string;
}

function savedView(row: { id: string; question: string; answer: unknown; site: string; savedBy: string; updatedAt: Date }): SavedAnswerView {
  return { id: row.id, question: row.question, answer: row.answer, site: row.site, savedBy: row.savedBy, at: row.updatedAt.toISOString() };
}

export interface ApplyDefaultsView {
  /** 0: nothing saved yet (`defaults` is null and `seed` holds the Profile's own answers). */
  version: number;
  savedAt: string | null;
  savedBy: string;
  defaults: ApplyDefaultsDoc | null;
  saved: SavedAnswerView[];
  seed: Record<string, string | string[]>;
  hasJobSitePassword: boolean;
}

export async function getApplyDefaults(actor: Actor, profileId: string): Promise<ApplyDefaultsView> {
  await assertProfileAccess(actor, profileId);
  const [row, saved, seed] = await Promise.all([
    prisma.profileApplyDefaults.findUnique({ where: { profileId } }),
    prisma.profileSavedAnswer.findMany({ where: { profileId }, orderBy: { updatedAt: 'desc' }, take: MAX_SAVED_ANSWERS }),
    seedFromProfile(profileId),
  ]);
  const version = row?.version ?? 0;
  return {
    version,
    savedAt: version ? row!.savedAt.toISOString() : null,
    savedBy: version ? row!.savedBy : '',
    defaults: version ? (row!.data as ApplyDefaultsDoc) : null,
    saved: saved.map(savedView),
    seed,
    hasJobSitePassword: Boolean(row?.jobSitePassword),
  };
}

function conflict(row: { version: number; savedAt: Date; savedBy: string; data: unknown } | null): DefaultsConflictError {
  return new DefaultsConflictError('Someone saved these answers since you loaded them: review, then save again.', {
    version: row?.version ?? 0,
    savedAt: row?.savedAt.toISOString() ?? null,
    savedBy: row?.savedBy ?? '',
    defaults: row?.version ? row.data : null,
  });
}

/**
 * Saves a new version when `baseVersion` is still the current one; else 409
 * with the current version (`error.data`), for the client to review.
 */
export async function saveApplyDefaults(
  actor: Actor,
  profileId: string,
  input: SaveApplyDefaultsInput,
): Promise<{ version: number; savedAt: string; savedBy: string }> {
  const saved = await saveApplyDefaultsNow(actor, profileId, input);
  // Every betaR on the Profile loads the new version at once (the Job sites tab's switches).
  publish(profileId, 'defaults');
  return saved;
}

async function saveApplyDefaultsNow(
  actor: Actor,
  profileId: string,
  input: SaveApplyDefaultsInput,
): Promise<{ version: number; savedAt: string; savedBy: string }> {
  await assertProfileAccess(actor, profileId);
  const text = JSON.stringify(input.defaults);
  if (text.length > MAX_DEFAULTS_BYTES) throw new BadRequestError(`These answers are too large to save (${Math.round(text.length / 1024)} KB, ${MAX_DEFAULTS_BYTES / 1024} KB at most).`);
  const savedBy = await whoSaved(actor, input.computer);
  const data = input.defaults as unknown as Prisma.InputJsonValue;
  try {
    return await prisma.$transaction(async (tx) => {
      const current = await tx.profileApplyDefaults.findUnique({ where: { profileId } });
      const currentVersion = current?.version ?? 0;
      if (currentVersion !== input.baseVersion) throw conflict(current);
      const version = currentVersion + 1;
      const savedAt = new Date();
      if (current) {
        // Only if nobody saved in between (the version is still the one read).
        const updated = await tx.profileApplyDefaults.updateMany({
          where: { profileId, version: currentVersion },
          data: { data, version, savedAt, savedBy },
        });
        if (updated.count !== 1) throw conflict(await tx.profileApplyDefaults.findUnique({ where: { profileId } }));
      } else {
        await tx.profileApplyDefaults.create({ data: { profileId, data, version, savedAt, savedBy } });
      }
      await tx.profileApplyDefaultsVersion.create({
        data: { profileId, version, data, savedAt, savedBy, summary: input.summary.slice(0, 300) },
      });
      return { version, savedAt: savedAt.toISOString(), savedBy };
    });
  } catch (error) {
    // Two first saves at once: the second one's insert hits the first one's row.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw conflict(await prisma.profileApplyDefaults.findUnique({ where: { profileId } }));
    }
    throw error;
  }
}

export async function listHistory(
  actor: Actor,
  profileId: string,
): Promise<Array<{ version: number; savedAt: string; savedBy: string; summary: string }>> {
  await assertProfileAccess(actor, profileId);
  const rows = await prisma.profileApplyDefaultsVersion.findMany({
    where: { profileId },
    orderBy: { version: 'desc' },
    take: HISTORY_LIMIT,
    select: { version: true, savedAt: true, savedBy: true, summary: true },
  });
  return rows.map((row) => ({ ...row, savedAt: row.savedAt.toISOString() }));
}

/** An admin puts an older version back, as a new version (History keeps both). */
export async function restoreVersion(
  actor: Actor,
  profileId: string,
  version: number,
): Promise<{ version: number; savedAt: string; savedBy: string }> {
  if (!isAdmin(actor) || actor.profileId) throw new ForbiddenError('Only an admin can restore an older version.');
  await assertProfileAccess(actor, profileId);
  const old = await prisma.profileApplyDefaultsVersion.findUnique({ where: { profileId_version: { profileId, version } } });
  if (!old) throw new NotFoundError('No such version.');
  const current = await prisma.profileApplyDefaults.findUnique({ where: { profileId }, select: { version: true } });
  return saveApplyDefaults(actor, profileId, {
    baseVersion: current?.version ?? 0,
    defaults: old.data as ApplyDefaultsDoc,
    summary: `Restored version ${version}`,
    computer: 'romva.space',
  });
}

export async function addSavedAnswer(actor: Actor, profileId: string, input: SavedAnswerInput): Promise<SavedAnswerView> {
  await assertProfileAccess(actor, profileId);
  const key = questionKey(input.question);
  if (!key) throw new BadRequestError('The question has no words.');
  const count = await prisma.profileSavedAnswer.count({ where: { profileId } });
  const exists = await prisma.profileSavedAnswer.findUnique({ where: { profileId_questionKey: { profileId, questionKey: key } }, select: { id: true } });
  if (!exists && count >= MAX_SAVED_ANSWERS) throw new BadRequestError(`This Profile has ${MAX_SAVED_ANSWERS} saved answers, the most kept. Delete some first.`);
  const savedBy = await whoSaved(actor, input.computer);
  const answer = input.answer as Prisma.InputJsonValue;
  const row = await prisma.profileSavedAnswer.upsert({
    where: { profileId_questionKey: { profileId, questionKey: key } },
    create: { profileId, question: input.question, questionKey: key, answer, site: input.site, savedBy },
    update: { question: input.question, answer, site: input.site, savedBy },
  });
  return savedView(row);
}

export async function deleteSavedAnswer(actor: Actor, profileId: string, savedId: string): Promise<void> {
  await assertProfileAccess(actor, profileId);
  const removed = await prisma.profileSavedAnswer.deleteMany({ where: { id: savedId, profileId } });
  if (!removed.count) throw new NotFoundError('No such saved answer.');
}

/** The job-site password, decrypted, for the people who apply with this Profile ("" when not set). */
export async function getJobSitePassword(actor: Actor, profileId: string): Promise<{ password: string }> {
  await assertProfileAccess(actor, profileId);
  const row = await prisma.profileApplyDefaults.findUnique({ where: { profileId }, select: { jobSitePassword: true } });
  return { password: decryptSecret(row?.jobSitePassword) ?? '' };
}

/** Sets ("" removes) the job-site password; the defaults document and its version are untouched. */
export async function setJobSitePassword(actor: Actor, profileId: string, password: string): Promise<{ set: boolean }> {
  await assertProfileAccess(actor, profileId);
  const stored = password ? encryptSecret(password) : null;
  await prisma.profileApplyDefaults.upsert({
    where: { profileId },
    create: { profileId, jobSitePassword: stored },
    update: { jobSitePassword: stored },
  });
  return { set: Boolean(stored) };
}
