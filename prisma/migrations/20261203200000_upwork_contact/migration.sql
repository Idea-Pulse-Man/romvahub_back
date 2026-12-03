-- Upwork jobs: the client's contact info (Find contact), and where that search stands.

-- AlterTable
ALTER TABLE "upwork_jobs" ADD COLUMN     "contact" JSONB,
ADD COLUMN     "contactAt" TIMESTAMP(3),
ADD COLUMN     "contactKey" TEXT,
ADD COLUMN     "contactMessage" TEXT,
ADD COLUMN     "contactStatus" TEXT;

-- CreateIndex
CREATE INDEX "upwork_jobs_contactKey_idx" ON "upwork_jobs"("contactKey");
