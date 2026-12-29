import { createHash } from 'node:crypto';
import type { Prisma } from '../generated/prisma/client.js';
import { formatDateOnly, formatInstant, formatNaiveDateTime } from '../domain/dates.js';
import { fromDbRateType, fromDbStatus } from '../domain/status.js';
import { platformByKey, type StoredJobCheck } from '../jobs/job-check.js';
import type {
  Bid,
  BidCandidate,
  BidJobCheck,
  InterviewRound,
  InterviewStep,
  ResumeFileFormat,
  ResumeFileInfo,
} from '../domain/types.js';

/**
 * The row shape every read path selects — a bid, its two child relations, and
 * enough of its owner / application Profile to name them.
 *
 * The application Profile is preferred for the candidate column when present:
 * that is the identity the admin logo switcher selects. The owning User is the
 * fallback for legacy rows filed before Profiles were first-class.
 */
/**
 * The big JSON columns a list never needs whole: the Resume and letter JSON and
 * the application chat. List queries leave them out, and `mapBids` reads only
 * small facts about them from the database (present? a digest; how many
 * messages), so a page of applications sends little out of the database.
 */
export const bidOmitHeavy = {
  resumeAnswer: true,
  resumeBuild: true,
  resumeDocument: true,
  coverLetterDocument: true,
  applicationChat: true,
} as const;

/** A brief list (`brief=true`) leaves the job description out too: 100 of them are most of a page's size. */
export const bidOmitBrief = { ...bidOmitHeavy, jobDescription: true } as const;

export const bidInclude = {
  interviews: { orderBy: { dateTime: 'asc' } },
  // The steps travel with every bid — the Pipeline card draws them — but a
  // file's bytes never do: only what names it.
  steps: {
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    include: { files: { select: { id: true, name: true, contentType: true, size: true }, orderBy: { createdAt: 'asc' } } },
  },
  commitment: true,
  // The synced Resume files travel as name and hash only — never their bytes.
  resumeFiles: {
    select: { format: true, name: true, size: true, sha256: true, updatedAt: true },
    orderBy: { format: 'asc' },
  },
  user: {
    select: {
      id: true,
      email: true,
      profile: {
        select: { firstName: true, lastName: true, photoKey: true, resumeTemplateId: true },
      },
    },
  },
  profile: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      photoKey: true,
      resumeTemplateId: true,
    },
  },
  // Only whether "Make" was clicked: the table shows "Up next" instead of Make.
  autoMakeClaim: { select: { requestedAt: true, remake: true } },
} as const satisfies Prisma.BidInclude;

export type BidRow = Prisma.BidGetPayload<{ include: typeof bidInclude }>;

/** `Decimal | null` -> `number | undefined`. */
function toNumber(value: Prisma.Decimal | null): number | undefined {
  return value === null ? undefined : Number(value);
}

/**
 * The owner of a row, as the table shows them.
 *
 * `photoUrl` is passed in rather than signed here: a list of fifty bids across
 * six profiles needs six signatures, not fifty, and only the caller holding the
 * whole list knows that.
 */
function toCandidate(row: BidRow, photoUrl: string | undefined): BidCandidate {
  if (row.profile) {
    const firstName = row.profile.firstName ?? '';
    const lastName = row.profile.lastName ?? '';
    return {
      userId: row.user.id,
      profileId: row.profile.id,
      firstName,
      lastName,
      displayName: `${firstName} ${lastName}`.trim() || row.profile.email || row.user.email,
      ...(photoUrl ? { photoUrl } : {}),
    };
  }

  const firstName = row.user.profile?.firstName ?? '';
  const lastName = row.user.profile?.lastName ?? '';

  return {
    userId: row.user.id,
    firstName,
    lastName,
    displayName: `${firstName} ${lastName}`.trim() || row.user.email,
    ...(photoUrl ? { photoUrl } : {}),
  };
}

/**
 * Bump when the rendered files change for reasons the fingerprint cannot see,
 * so synced folders fetch them again. 2: document properties scrubbed, and
 * PDFs laid out from the Word file where Word is not installed.
 */
const RESUME_RENDER_VERSION = '2';

/**
 * See `Bid.resumeFingerprint`. Uses the same profile the Resume download does:
 * the application Profile when the bid has one, the owner's otherwise.
 */
function resumeFingerprint(row: BidRow): string {
  const profile = row.profile ?? row.user.profile;
  return createHash('sha256')
    .update(JSON.stringify(row.resumeDocument))
    .update('\0')
    .update(profile?.resumeTemplateId ?? 'default.docx')
    .update('\0')
    .update(`${profile?.firstName ?? ''} ${profile?.lastName ?? ''}`)
    .update('\0')
    .update(RESUME_RENDER_VERSION)
    .digest('hex')
    .slice(0, 16);
}

/**
 * See `Bid.resumeFingerprint`, for an application whose Resume is a synced
 * file: the hashes of the files themselves, so it moves exactly when a file
 * does.
 */
function resumeFilesFingerprint(row: BidRow): string {
  const hash = createHash('sha256');
  row.resumeFiles.forEach((file) => hash.update(`${file.format}:${file.sha256}\0`));
  return hash.digest('hex').slice(0, 16);
}

/** The synced files by format, or `undefined` when there are none. */
function resumeFilesOf(row: BidRow): Bid['resumeFiles'] {
  if (row.resumeFiles.length === 0) return undefined;
  const files: Partial<Record<ResumeFileFormat, ResumeFileInfo>> = {};
  for (const file of row.resumeFiles) {
    files[file.format as ResumeFileFormat] = {
      name: file.name,
      size: file.size,
      sha256: file.sha256,
      updatedAt: formatInstant(file.updatedAt),
    };
  }
  return files;
}

/**
 * The stored job check as the API sends it, or `undefined` before the first
 * check. The column is JSON, so it is read defensively: a row written by an
 * older shape reads as "not checked" rather than breaking the list.
 */
function toApiJobCheck(row: Pick<BidRow, 'applyPlatform' | 'viaRecruiter' | 'jobCheck'>): BidJobCheck | undefined {
  const stored = row.jobCheck as Partial<StoredJobCheck> | null;
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return undefined;
  const check: BidJobCheck = {
    viaRecruiter: row.viaRecruiter,
    reasons: Array.isArray(stored.reasons) ? stored.reasons.filter((reason) => typeof reason === 'string') : [],
  };
  const platform = platformByKey(row.applyPlatform);
  if (platform) check.platform = platform;
  if (row.viaRecruiter && typeof stored.recruiterName === 'string') check.recruiterName = stored.recruiterName;
  if (row.viaRecruiter && typeof stored.clientName === 'string') check.clientName = stored.clientName;
  if (Array.isArray(stored.edited) && stored.edited.length) check.edited = stored.edited;
  return check;
}

/** The photo object key for a row's candidate, for the caller that signs them. */
export function candidatePhotoKey(row: BidRow): string | null {
  return row.profile?.photoKey ?? row.user.profile?.photoKey ?? null;
}

/**
 * Turns a database row into the exact JSON shape the frontend already consumes.
 * Optional fields are *omitted* rather than set to `null`, because the
 * frontend's types declare them as `field?: T` and its code tests them with
 * `??` and truthiness.
 *
 * Note the arity: this takes a second and third argument, so it cannot be
 * handed straight to `Array.prototype.map`, which would pass the index as the
 * photo URL. Use `mapBids` in the service, which signs the photos and the proof
 * screenshots and maps in one place.
 */
export function toApiBid(row: BidRow, photoUrl?: string, proofUrl?: string): Bid {
  const interviews: InterviewRound[] = row.interviews.map((round) => ({
    stage: fromDbStatus(round.stage),
    dateTime: formatNaiveDateTime(round.dateTime),
  }));

  const steps: InterviewStep[] = row.steps.map((step) => ({
    id: step.id,
    type: step.type,
    companyName: step.companyName,
    ...(step.scheduledAt ? { scheduledAt: formatNaiveDateTime(step.scheduledAt) } : {}),
    ...(step.timezone ? { timezone: step.timezone } : {}),
    ...(step.durationMinutes !== null ? { durationMinutes: step.durationMinutes } : {}),
    details: step.details,
    position: step.position,
    files: step.files,
    createdAt: formatInstant(step.createdAt),
  }));

  const bid: Bid = {
    id: row.id,
    number: row.number,
    company: row.company,
    role: row.role,
    location: row.location,
    bidDate: formatDateOnly(row.bidDate),
    status: fromDbStatus(row.status),
    createdAt: formatInstant(row.createdAt),
    updatedAt: formatInstant(row.updatedAt),
    interviews,
    steps,
    candidate: toCandidate(row, photoUrl),
  };
  const jobCheck = toApiJobCheck(row);
  if (jobCheck) bid.jobCheck = jobCheck;
  if (row.archivedAt) bid.archivedAt = formatInstant(row.archivedAt);
  if (row.appliedAt) bid.appliedAt = formatInstant(row.appliedAt);
  if (row.resumeMadeAt) bid.resumeMadeAt = formatInstant(row.resumeMadeAt);

  if (row.jobUrl !== null) bid.jobUrl = row.jobUrl;
  // Left out of a brief list (`brief=true`), where `hasJobDescription` stands for it.
  if (row.jobDescription != null) bid.jobDescription = row.jobDescription;
  if (row.postedAt) bid.postedAt = formatInstant(row.postedAt);
  if (row.rateType !== null) bid.rateType = fromDbRateType(row.rateType);

  const rateAmount = toNumber(row.rateAmount);
  if (rateAmount !== undefined) bid.rateAmount = rateAmount;

  if (row.followUpDate !== null) bid.followUpDate = formatDateOnly(row.followUpDate);
  if (row.resumeVersion !== null) bid.resumeVersion = row.resumeVersion;
  // A Resume is either the files synced up from the Resume Builder's folder or
  // the document generated here; the files win when both exist, so `hasResume`
  // and the fingerprint speak for whatever a download would actually serve.
  // The maker's Resume is its JSON (files are copies in the Resume folder), and
  // wins over anything older; then synced files, a kept old Resume, and the
  // document generated on the website.
  const resumeFiles = resumeFilesOf(row);
  if (row.resumeAnswer !== null) {
    bid.hasResume = true;
    bid.resumeFingerprint = createHash('sha256')
      .update(JSON.stringify(row.resumeAnswer))
      .update(JSON.stringify(row.resumeBuild))
      .digest('hex')
      .slice(0, 16);
  } else if (resumeFiles) {
    bid.hasResume = true;
    bid.resumeFiles = resumeFiles;
    bid.resumeFingerprint = resumeFilesFingerprint(row);
  } else if (row.resumeKept) {
    bid.hasResume = true;
    bid.resumeFingerprint = `kept-${row.id.slice(0, 8)}`;
  } else if (row.resumeDocument !== null) {
    bid.hasResume = true;
    bid.resumeFingerprint = resumeFingerprint(row);
  }
  // Job description, Resume, cover letter and chat saved to a backup file and removed.
  if (row.backedUpAt) bid.backedUpAt = formatInstant(row.backedUpAt);
  // The same flag-not-document trade, for the same reason: the list is loaded
  // by every screen, and a letter per row would be carried by all of them and
  // read by almost none.
  if (row.coverLetterDocument !== null) bid.hasCoverLetter = true;
  if (row.autoMakeClaim?.requestedAt) bid.autoMakeRequested = true;
  if (row.autoMakeClaim?.remake) bid.remakeRequested = true;
  if (row.resumeCheckStatus === 'ok' || row.resumeCheckStatus === 'flagged') {
    bid.resumeCheck = {
      status: row.resumeCheckStatus,
      reasons: row.resumeCheckReasons ?? [],
      checkedAt: row.resumeCheckedAt?.toISOString() ?? '',
    };
  }
  // Counted rather than sent. The column is JSON, so it is checked for being an
  // array rather than trusted: a row written by an older shape of this feature
  // should read as "no conversation", not crash a list of fifty.
  if (Array.isArray(row.applicationChat)) {
    bid.chatMessageCount = row.applicationChat.length;
  }
  if (row.notes !== null) bid.notes = row.notes;
  if (proofUrl) bid.proofUrl = proofUrl;

  if (row.commitment) {
    bid.commitmentDetails = {
      startDate: formatDateOnly(row.commitment.startDate),
      contractType: row.commitment.contractType,
      agreedRate: Number(row.commitment.agreedRate),
      ...(row.commitment.endDate ? { endDate: formatDateOnly(row.commitment.endDate) } : {}),
    };
  }

  return bid;
}
