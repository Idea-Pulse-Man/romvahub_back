-- Upwork jobs: a delete moves the job to the Trash; it is removed for good 5 days later.

-- AlterTable
ALTER TABLE "upwork_jobs" ADD COLUMN     "deletedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "upwork_jobs_deletedAt_idx" ON "upwork_jobs"("deletedAt");
