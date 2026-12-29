-- 2026-12-29 (PLAN.md §18): the short email with the CV made from the proposal.
-- A bidder's facts without a Word template.
ALTER TABLE "upwork_cv_templates" ALTER COLUMN "fileName" DROP NOT NULL;
ALTER TABLE "upwork_cv_templates" ALTER COLUMN "sha256" DROP NOT NULL;
-- What Apply sends for the job, and what an email was: null = the full proposal, 'short' = the short email with the CV.
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalMailKind" TEXT;
ALTER TABLE "upwork_mail_sent" ADD COLUMN "mailKind" TEXT;
