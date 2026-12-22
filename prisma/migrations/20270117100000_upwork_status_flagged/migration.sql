-- 2026-12-21: the Flagged status of an Upwork job.
ALTER TYPE "upwork_job_status" ADD VALUE IF NOT EXISTS 'flagged' BEFORE 'skipped';
