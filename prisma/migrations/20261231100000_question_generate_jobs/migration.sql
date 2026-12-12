-- Generate with no API key: parts of a Profile's questions wait for betaR's AI tab.
CREATE TABLE "question_generate_jobs" (
    "id" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "items" JSONB NOT NULL,
    "prompt" TEXT NOT NULL,
    "takenBy" TEXT NOT NULL DEFAULT '',
    "takenAt" TIMESTAMP(3),
    "answered" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "question_generate_jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "question_generate_jobs_profileId_status_idx" ON "question_generate_jobs"("profileId", "status");

ALTER TABLE "question_generate_jobs" ADD CONSTRAINT "question_generate_jobs_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
