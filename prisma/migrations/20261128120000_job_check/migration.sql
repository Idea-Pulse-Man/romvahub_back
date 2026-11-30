-- The job check: apply platform (Greenhouse, LinkedIn, Indeed, the company's site…) and
-- whether a recruiter / staffing agency posted the job. Filled for existing applications
-- by the server in the background (src/bids/job-check-backfill.ts).
ALTER TABLE "bids" ADD COLUMN "applyPlatform" TEXT,
ADD COLUMN "viaRecruiter" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "jobCheck" JSONB,
ADD COLUMN "jobCheckOverride" JSONB;

CREATE INDEX "bids_profileId_applyPlatform_idx" ON "bids"("profileId", "applyPlatform");
