-- Upwork jobs: the client's first name, company, average hourly rate paid and hours paid for.

-- AlterTable
ALTER TABLE "upwork_jobs" ADD COLUMN     "clientAvgHourly" DOUBLE PRECISION,
ADD COLUMN     "clientCompany" TEXT,
ADD COLUMN     "clientHours" INTEGER,
ADD COLUMN     "clientName" TEXT;
