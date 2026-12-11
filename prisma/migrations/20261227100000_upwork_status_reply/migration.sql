-- 2026-12-11: Upwork → a job's status "Reply" (the client replied to the proposal), after Applied.
ALTER TYPE "upwork_job_status" ADD VALUE IF NOT EXISTS 'reply' AFTER 'applied';
