-- 2026-12-30: which of the short email's two files (resume, cover letter) go out with it; per job, at least one true.
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalSendResume" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalSendLetter" BOOLEAN NOT NULL DEFAULT true;
