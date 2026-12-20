-- betaU: romva keeps the logic (PLAN.md §3 B, 2026-12-18). The client's rules run on romva: each job keeps the
-- client's raw history for them, which rules version read the client and what it read (newer rules replace
-- only those values). Old jobs (rulesVersion NULL) are read again by romva itself, filling only what is empty.
ALTER TABLE "upwork_jobs" ADD COLUMN "clientHistory" TEXT;
ALTER TABLE "upwork_jobs" ADD COLUMN "rulesVersion" INTEGER;
ALTER TABLE "upwork_jobs" ADD COLUMN "rulesFacts" JSONB;
CREATE INDEX "upwork_jobs_rulesVersion_idx" ON "upwork_jobs"("rulesVersion");
ALTER TABLE "upwork_study_cases" ADD COLUMN "rulesVersion" INTEGER;
