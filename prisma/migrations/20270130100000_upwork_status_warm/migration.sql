-- 2026-12-23: the Warm status of an Upwork job (after Reply).
ALTER TYPE "upwork_job_status" ADD VALUE IF NOT EXISTS 'warm' BEFORE 'flagged';
