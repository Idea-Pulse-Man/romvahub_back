-- The Upwork area: access per area (Remote: role + remoteAccess; Upwork:
-- upworkRole), the Upwork jobs the betaU extension scrapes, and whether the
-- weekly backup includes them (off by default).

-- CreateEnum
CREATE TYPE "area_role" AS ENUM ('none', 'user', 'admin');

-- CreateEnum
CREATE TYPE "upwork_job_status" AS ENUM ('new', 'saved', 'applied', 'skipped');

-- AlterTable: every account so far is a Remote account.
ALTER TABLE "users" ADD COLUMN     "remoteAccess" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "upworkRole" "area_role" NOT NULL DEFAULT 'none';

-- AlterTable
ALTER TABLE "server_settings" ADD COLUMN     "backupUpwork" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "upwork_jobs" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "upworkId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "category" TEXT,
    "skills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "experienceLevel" TEXT,
    "duration" TEXT,
    "workload" TEXT,
    "locationLimit" TEXT,
    "postedAt" TIMESTAMP(3),
    "payType" TEXT,
    "hourlyMin" DOUBLE PRECISION,
    "hourlyMax" DOUBLE PRECISION,
    "fixedBudget" DOUBLE PRECISION,
    "proposals" TEXT,
    "interviewing" INTEGER,
    "invitesSent" INTEGER,
    "connects" INTEGER,
    "clientCountry" TEXT,
    "clientCity" TEXT,
    "clientRating" DOUBLE PRECISION,
    "clientReviews" INTEGER,
    "clientSpent" DOUBLE PRECISION,
    "clientHires" INTEGER,
    "clientJobsPosted" INTEGER,
    "clientHireRate" INTEGER,
    "clientPaymentVerified" BOOLEAN,
    "clientMemberSince" TEXT,
    "status" "upwork_job_status" NOT NULL DEFAULT 'new',
    "notes" TEXT,
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upwork_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "upwork_jobs_userId_createdAt_idx" ON "upwork_jobs"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "upwork_jobs_createdAt_idx" ON "upwork_jobs"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "upwork_jobs_userId_upworkId_key" ON "upwork_jobs"("userId", "upworkId");

-- AddForeignKey
ALTER TABLE "upwork_jobs" ADD CONSTRAINT "upwork_jobs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
