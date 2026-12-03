-- Upwork quick find (a light AI search after each saved job), the hidden study log of
-- what betaU's rules missed, Telegram's AI and key problems, and Grok.

-- AlterTable
ALTER TABLE "upwork_jobs" ADD COLUMN "betaUVersion" TEXT;

-- AlterTable
ALTER TABLE "upwork_user_settings" ADD COLUMN "quickFind" TEXT,
ADD COLUMN "problemsSent" JSONB;

-- AlterTable
ALTER TABLE "upwork_ai_tasks" ADD COLUMN "level" TEXT NOT NULL DEFAULT 'deep',
ADD COLUMN "auto" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "upwork_study_cases" (
    "id" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "upworkId" TEXT NOT NULL,
    "userId" UUID,
    "betaUVersion" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "rules" JSONB NOT NULL,
    "ai" JSONB NOT NULL,
    "missed" TEXT[],
    "foundBy" TEXT NOT NULL,
    "downloadedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "upwork_study_cases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "upwork_study_cases_jobId_key" ON "upwork_study_cases"("jobId");

-- CreateIndex
CREATE INDEX "upwork_study_cases_downloadedAt_idx" ON "upwork_study_cases"("downloadedAt");
