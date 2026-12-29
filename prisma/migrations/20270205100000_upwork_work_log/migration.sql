-- The users' work log (2026-12-29): the buttons clicked on Upwork pages and what each asked romva, in order, kept 90 days.
CREATE TABLE "upwork_work_log" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "what" TEXT NOT NULL,
    "jobUserId" UUID,
    "jobId" UUID,
    "personId" TEXT,
    "cardId" UUID,
    "detail" JSONB,
    "at" TIMESTAMP(3) NOT NULL,
    "downloadedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "upwork_work_log_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "upwork_work_log_userId_at_idx" ON "upwork_work_log"("userId", "at");
CREATE INDEX "upwork_work_log_jobUserId_idx" ON "upwork_work_log"("jobUserId");
CREATE INDEX "upwork_work_log_createdAt_idx" ON "upwork_work_log"("createdAt");

ALTER TABLE "upwork_work_log" ADD CONSTRAINT "upwork_work_log_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A search's own words, how it ran and when it started, for the work log; and whether the work log gave it already.
ALTER TABLE "upwork_activity" ADD COLUMN "via" TEXT;
ALTER TABLE "upwork_activity" ADD COLUMN "message" TEXT;
ALTER TABLE "upwork_activity" ADD COLUMN "startedAt" TIMESTAMP(3);
ALTER TABLE "upwork_activity" ADD COLUMN "downloadedAt" TIMESTAMP(3);
