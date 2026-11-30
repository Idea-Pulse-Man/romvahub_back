import { prisma } from '../prisma.js';
import { logger } from '../logger.js';
import {
  JOB_CHECK_VERSION,
  jobCheckFor,
  parseOverride,
  toStored,
  type JobCheckInput,
  type StoredJobCheck,
} from '../jobs/job-check.js';

/**
 * The job check as an application stores it — the rules (`src/jobs/job-check.ts`)
 * run on what the application now says, with its hand edit on top.
 */

/** What a check needs to know of an application already saved. */
export interface CheckedRow {
  jobUrl: string | null;
  company: string;
  jobDescription: string | null;
  notes: string | null;
  backedUpAt: Date | null;
  viaRecruiter: boolean;
  jobCheck: unknown;
  jobCheckOverride: unknown;
}

export const CHECKED_ROW_SELECT = {
  jobUrl: true,
  company: true,
  jobDescription: true,
  notes: true,
  backedUpAt: true,
  viaRecruiter: true,
  jobCheck: true,
  jobCheckOverride: true,
} as const;

/**
 * The columns to write. `previous` is the row as it was: an application whose
 * description went to a backup file ("Backup and remove") cannot show its
 * description to the rules again, so a recruiter found in it is kept rather
 * than forgotten.
 */
export function jobCheckColumns(input: JobCheckInput, override: unknown, previous?: CheckedRow) {
  const outcome = jobCheckFor(input, override);
  const hand = parseOverride(override);
  const stored = previous?.jobCheck as Partial<StoredJobCheck> | null | undefined;
  if (
    previous?.backedUpAt &&
    !input.jobDescription &&
    previous.viaRecruiter &&
    !outcome.viaRecruiter &&
    hand?.viaRecruiter === undefined &&
    stored &&
    Array.isArray(stored.reasons)
  ) {
    outcome.viaRecruiter = true;
    outcome.recruiterName = typeof stored.recruiterName === 'string' ? stored.recruiterName : input.company ?? null;
    outcome.clientName = typeof stored.clientName === 'string' ? stored.clientName : null;
    outcome.reasons = stored.reasons.filter((reason): reason is string => typeof reason === 'string');
  }
  return toStored(outcome);
}

/** The check of a saved row, on its own fields. */
export function recheckRow(row: CheckedRow) {
  return jobCheckColumns(
    { jobUrl: row.jobUrl, company: row.company, jobDescription: row.jobDescription, notes: row.notes },
    row.jobCheckOverride,
    row,
  );
}

const BATCH = 200;

/**
 * Checks every application not yet checked by the current rules — all of
 * them, the first time; after a rules change (`JOB_CHECK_VERSION`), all again.
 * One UPDATE per batch, written with SQL rather than the client so `updatedAt`
 * stays as it was: a background check is not an edit, and the Pipeline board
 * orders by it. Returns how many were checked.
 */
export async function checkUncheckedBids(): Promise<number> {
  let checked = 0;
  let afterId = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const ids = await prisma.$queryRawUnsafe<{ id: string }[]>(
      `SELECT id::text AS id FROM "bids"
        WHERE id > $1::uuid
          AND ("jobCheck" IS NULL OR jsonb_typeof("jobCheck") <> 'object'
               OR CASE WHEN ("jobCheck"->>'v') ~ '^[0-9]+$' THEN ("jobCheck"->>'v')::int ELSE 0 END < $2::int)
        ORDER BY id LIMIT $3::int`,
      afterId,
      JOB_CHECK_VERSION,
      BATCH,
    );
    if (ids.length === 0) return checked;
    afterId = ids[ids.length - 1]!.id;

    const rows = await prisma.bid.findMany({
      where: { id: { in: ids.map((row) => row.id) } },
      select: { id: true, ...CHECKED_ROW_SELECT },
    });
    if (rows.length === 0) continue;

    const results = rows.map((row) => ({ id: row.id, ...recheckRow(row) }));
    // Every array as text — the shape the driver is known to pass (see
    // `heavyFacts`): no platform is '', a boolean is 't' / 'f'.
    await prisma.$executeRawUnsafe(
      `UPDATE "bids" AS b
          SET "applyPlatform" = NULLIF(v.platform, ''),
              "viaRecruiter" = (v.via = 't'),
              "jobCheck" = v.job_check::jsonb
         FROM (SELECT unnest($1::text[])::uuid AS id, unnest($2::text[]) AS platform,
                      unnest($3::text[]) AS via, unnest($4::text[]) AS job_check) AS v
        WHERE b.id = v.id`,
      results.map((result) => result.id),
      results.map((result) => result.applyPlatform ?? ''),
      results.map((result) => (result.viaRecruiter ? 't' : 'f')),
      results.map((result) => JSON.stringify(result.jobCheck)),
    );
    checked += results.length;
  }
}

/**
 * Once, shortly after the server starts: every application added before the
 * job check existed (or checked by older rules) is checked now. Quiet when
 * there is nothing to do, which is every start but the first after an update.
 */
export function startJobCheckBackfill(): void {
  const timer = setTimeout(() => {
    checkUncheckedBids()
      .then((count) => {
        if (count > 0) logger.info({ count, version: JOB_CHECK_VERSION }, 'Job check: checked applications');
      })
      .catch((err) => logger.error({ err }, 'Job check: could not check applications'));
  }, 5_000);
  timer.unref();
}
