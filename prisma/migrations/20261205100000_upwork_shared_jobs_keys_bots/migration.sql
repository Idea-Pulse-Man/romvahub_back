-- Upwork jobs are shared: each job is saved once (upwork_jobs, Upwork's id unique) and every
-- user who saved it is connected to it (upwork_job_users: their own status, notes and Trash).
-- Users with the same job see the same contact info. Also: each user's own keys for the contact
-- services and AIs (user_service_keys), their Upwork settings and Telegram (upwork_user_settings),
-- questions for an AI in their own browser (upwork_ai_tasks), and Telegram bots of their own
-- (telegram_bots) for Profiles and Upwork users.

-- CreateTable
CREATE TABLE "upwork_job_users" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "status" "upwork_job_status" NOT NULL DEFAULT 'new',
    "notes" TEXT,
    "source" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upwork_job_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "upwork_ai_tasks" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "personId" TEXT,
    "site" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "message" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upwork_ai_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_service_keys" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "service" TEXT NOT NULL,
    "keyEncrypted" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "accountEmail" TEXT,
    "remaining" DOUBLE PRECISION,
    "limit" DOUBLE PRECISION,
    "unit" TEXT,
    "resetAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "problem" TEXT,
    "lowSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_service_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "upwork_user_settings" (
    "userId" UUID NOT NULL,
    "preferredAi" TEXT,
    "defaultService" TEXT,
    "telegramBotId" UUID,
    "telegramChatId" TEXT,
    "telegramName" TEXT,
    "telegramLinkCode" TEXT,
    "telegramLinkUntil" TIMESTAMP(3),
    "telegramAlerts" JSONB,
    "newJobsPending" INTEGER NOT NULL DEFAULT 0,
    "newJobsTitle" TEXT,
    "newJobsSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upwork_user_settings_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "telegram_bots" (
    "id" UUID NOT NULL,
    "botId" TEXT NOT NULL,
    "username" TEXT,
    "tokenEncrypted" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "problem" TEXT,
    "ownerUserId" UUID,
    "ownerProfileId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "telegram_bots_pkey" PRIMARY KEY ("id")
);

-- ---------------------------------------------------------------- one job from its copies
-- The copy kept for each Upwork job: the newest. The shared job gets a new id; each user's
-- copy becomes their link with its old id, so links to job pages keep working.
ALTER TABLE "upwork_jobs" ADD COLUMN "keepId" UUID, ADD COLUMN "newId" UUID;

UPDATE "upwork_jobs" j SET "keepId" = k."id"
FROM (
  SELECT DISTINCT ON ("upworkId") "upworkId", "id" FROM "upwork_jobs"
  ORDER BY "upworkId", "updatedAt" DESC, "createdAt" DESC, "id"
) k
WHERE k."upworkId" = j."upworkId";

UPDATE "upwork_jobs" SET "newId" = gen_random_uuid() WHERE "id" = "keepId";
UPDATE "upwork_jobs" j SET "newId" = k."newId" FROM "upwork_jobs" k WHERE k."id" = j."keepId" AND j."id" <> j."keepId";

INSERT INTO "upwork_job_users" ("id", "userId", "jobId", "status", "notes", "source", "deletedAt", "createdAt", "updatedAt")
SELECT "id", "userId", "newId", "status", "notes", "source", "deletedAt", "createdAt", "updatedAt" FROM "upwork_jobs";

-- What the kept copy lacks, from the other copies (the newest first). An empty value never
-- erases a known one. The job was first saved when its first copy was.
UPDATE "upwork_jobs" k SET
  "category" = COALESCE(k."category", (SELECT o."category" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."category" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "experienceLevel" = COALESCE(k."experienceLevel", (SELECT o."experienceLevel" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."experienceLevel" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "duration" = COALESCE(k."duration", (SELECT o."duration" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."duration" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "workload" = COALESCE(k."workload", (SELECT o."workload" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."workload" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "locationLimit" = COALESCE(k."locationLimit", (SELECT o."locationLimit" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."locationLimit" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "postedAt" = COALESCE(k."postedAt", (SELECT o."postedAt" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."postedAt" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "payType" = COALESCE(k."payType", (SELECT o."payType" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."payType" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "hourlyMin" = COALESCE(k."hourlyMin", (SELECT o."hourlyMin" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."hourlyMin" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "hourlyMax" = COALESCE(k."hourlyMax", (SELECT o."hourlyMax" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."hourlyMax" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "fixedBudget" = COALESCE(k."fixedBudget", (SELECT o."fixedBudget" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."fixedBudget" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "proposals" = COALESCE(k."proposals", (SELECT o."proposals" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."proposals" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "interviewing" = COALESCE(k."interviewing", (SELECT o."interviewing" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."interviewing" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "invitesSent" = COALESCE(k."invitesSent", (SELECT o."invitesSent" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."invitesSent" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "connects" = COALESCE(k."connects", (SELECT o."connects" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."connects" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientCountry" = COALESCE(k."clientCountry", (SELECT o."clientCountry" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientCountry" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientCity" = COALESCE(k."clientCity", (SELECT o."clientCity" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientCity" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientRating" = COALESCE(k."clientRating", (SELECT o."clientRating" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientRating" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientReviews" = COALESCE(k."clientReviews", (SELECT o."clientReviews" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientReviews" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientSpent" = COALESCE(k."clientSpent", (SELECT o."clientSpent" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientSpent" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientHires" = COALESCE(k."clientHires", (SELECT o."clientHires" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientHires" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientJobsPosted" = COALESCE(k."clientJobsPosted", (SELECT o."clientJobsPosted" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientJobsPosted" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientHireRate" = COALESCE(k."clientHireRate", (SELECT o."clientHireRate" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientHireRate" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientPaymentVerified" = COALESCE(k."clientPaymentVerified", (SELECT o."clientPaymentVerified" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientPaymentVerified" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientMemberSince" = COALESCE(k."clientMemberSince", (SELECT o."clientMemberSince" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientMemberSince" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientName" = COALESCE(k."clientName", (SELECT o."clientName" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientName" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientCompany" = COALESCE(k."clientCompany", (SELECT o."clientCompany" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientCompany" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientAvgHourly" = COALESCE(k."clientAvgHourly", (SELECT o."clientAvgHourly" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientAvgHourly" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientHours" = COALESCE(k."clientHours", (SELECT o."clientHours" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientHours" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientIndustry" = COALESCE(k."clientIndustry", (SELECT o."clientIndustry" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientIndustry" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "clientCompanySize" = COALESCE(k."clientCompanySize", (SELECT o."clientCompanySize" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."clientCompanySize" IS NOT NULL ORDER BY o."updatedAt" DESC LIMIT 1)),
  "description" = CASE WHEN k."description" = '' THEN COALESCE((SELECT o."description" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND o."description" <> '' ORDER BY o."updatedAt" DESC LIMIT 1), '') ELSE k."description" END,
  "skills" = CASE WHEN cardinality(k."skills") = 0 THEN COALESCE((SELECT o."skills" FROM "upwork_jobs" o WHERE o."keepId" = k."id" AND o."id" <> k."id" AND cardinality(o."skills") > 0 ORDER BY o."updatedAt" DESC LIMIT 1), k."skills") ELSE k."skills" END,
  "createdAt" = (SELECT min(o."createdAt") FROM "upwork_jobs" o WHERE o."keepId" = k."id")
WHERE k."id" = k."keepId";

-- The contact: one typed in by hand first, then the newest found, else the newest of any.
UPDATE "upwork_jobs" k SET
  "contact" = b."contact",
  "contactStatus" = b."contactStatus",
  "contactMessage" = b."contactMessage",
  "contactAt" = b."contactAt"
FROM (
  SELECT DISTINCT ON ("keepId") "keepId", "contact", "contactStatus", "contactMessage", "contactAt"
  FROM "upwork_jobs"
  WHERE "contact" IS NOT NULL OR "contactStatus" IS NOT NULL
  ORDER BY "keepId", ("contact"->>'mode' = 'manual') DESC NULLS LAST, ("contactStatus" = 'found') DESC NULLS LAST,
    "contactAt" DESC NULLS LAST
) b
WHERE k."id" = b."keepId" AND k."id" = k."keepId";

DELETE FROM "upwork_jobs" WHERE "id" <> "keepId";
UPDATE "upwork_jobs" SET "id" = "newId";
ALTER TABLE "upwork_jobs" DROP COLUMN "keepId", DROP COLUMN "newId";

-- ---------------------------------------------------------------- what moved to the links
-- DropForeignKey
ALTER TABLE "upwork_jobs" DROP CONSTRAINT "upwork_jobs_userId_fkey";

-- DropIndex
DROP INDEX "upwork_jobs_userId_createdAt_idx";

-- DropIndex
DROP INDEX "upwork_jobs_deletedAt_idx";

-- DropIndex
DROP INDEX "upwork_jobs_contactKey_idx";

-- DropIndex
DROP INDEX "upwork_jobs_userId_upworkId_key";

-- AlterTable
ALTER TABLE "upwork_jobs" DROP COLUMN "contactKey",
DROP COLUMN "deletedAt",
DROP COLUMN "notes",
DROP COLUMN "source",
DROP COLUMN "status",
DROP COLUMN "userId",
ADD COLUMN     "clientKey" TEXT,
ADD COLUMN     "contactBy" TEXT,
ADD COLUMN     "linkedinAt" TIMESTAMP(3),
ADD COLUMN     "linkedinBy" TEXT,
ADD COLUMN     "linkedinMessage" TEXT,
ADD COLUMN     "linkedinStatus" TEXT,
ADD COLUMN     "people" JSONB;

-- AlterTable
ALTER TABLE "upwork_tokens" ADD COLUMN     "signedOutAlertAt" TIMESTAMP(3),
ADD COLUMN     "watchAlertAt" TIMESTAMP(3),
ADD COLUMN     "watchSeenAt" TIMESTAMP(3),
ADD COLUMN     "watchingSince" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "profiles" ADD COLUMN     "telegramBotId" UUID;

-- AlterTable
ALTER TABLE "server_settings" ADD COLUMN     "telegramEnvImportedAt" TIMESTAMP(3),
ADD COLUMN     "telegramRemoteAlerts" JSONB,
ADD COLUMN     "telegramUpworkAlerts" JSONB;

-- CreateIndex
CREATE INDEX "upwork_job_users_userId_createdAt_idx" ON "upwork_job_users"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "upwork_job_users_createdAt_idx" ON "upwork_job_users"("createdAt");

-- CreateIndex
CREATE INDEX "upwork_job_users_deletedAt_idx" ON "upwork_job_users"("deletedAt");

-- CreateIndex
CREATE INDEX "upwork_job_users_jobId_idx" ON "upwork_job_users"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "upwork_job_users_userId_jobId_key" ON "upwork_job_users"("userId", "jobId");

-- CreateIndex
CREATE INDEX "upwork_ai_tasks_userId_status_idx" ON "upwork_ai_tasks"("userId", "status");

-- CreateIndex
CREATE INDEX "upwork_ai_tasks_jobId_idx" ON "upwork_ai_tasks"("jobId");

-- CreateIndex
CREATE INDEX "upwork_ai_tasks_createdAt_idx" ON "upwork_ai_tasks"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "user_service_keys_userId_service_key" ON "user_service_keys"("userId", "service");

-- CreateIndex
CREATE UNIQUE INDEX "upwork_user_settings_telegramLinkCode_key" ON "upwork_user_settings"("telegramLinkCode");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_bots_botId_key" ON "telegram_bots"("botId");

-- CreateIndex
CREATE UNIQUE INDEX "upwork_jobs_upworkId_key" ON "upwork_jobs"("upworkId");

-- CreateIndex
CREATE INDEX "upwork_jobs_clientKey_idx" ON "upwork_jobs"("clientKey");

-- AddForeignKey
ALTER TABLE "upwork_job_users" ADD CONSTRAINT "upwork_job_users_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upwork_job_users" ADD CONSTRAINT "upwork_job_users_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "upwork_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upwork_ai_tasks" ADD CONSTRAINT "upwork_ai_tasks_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upwork_ai_tasks" ADD CONSTRAINT "upwork_ai_tasks_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "upwork_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_service_keys" ADD CONSTRAINT "user_service_keys_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upwork_user_settings" ADD CONSTRAINT "upwork_user_settings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upwork_user_settings" ADD CONSTRAINT "upwork_user_settings_telegramBotId_fkey" FOREIGN KEY ("telegramBotId") REFERENCES "telegram_bots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_bots" ADD CONSTRAINT "telegram_bots_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_bots" ADD CONSTRAINT "telegram_bots_ownerProfileId_fkey" FOREIGN KEY ("ownerProfileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_telegramBotId_fkey" FOREIGN KEY ("telegramBotId") REFERENCES "telegram_bots"("id") ON DELETE SET NULL ON UPDATE CASCADE;
