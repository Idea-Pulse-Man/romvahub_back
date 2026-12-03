-- Upwork jobs: the client's industry and company size, when the job's page shows them.

-- AlterTable
ALTER TABLE "upwork_jobs" ADD COLUMN     "clientCompanySize" TEXT,
ADD COLUMN     "clientIndustry" TEXT;
