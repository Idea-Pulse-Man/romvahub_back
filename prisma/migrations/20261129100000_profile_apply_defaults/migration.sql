-- Shared answer defaults for application forms (betaR's Defaults page): one versioned
-- JSON document per Profile, its saved versions, and the Profile's saved answers.
-- CreateTable
CREATE TABLE "profile_apply_defaults" (
    "profileId" UUID NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 0,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "savedBy" TEXT NOT NULL DEFAULT '',
    "jobSitePassword" TEXT,

    CONSTRAINT "profile_apply_defaults_pkey" PRIMARY KEY ("profileId")
);

-- CreateTable
CREATE TABLE "profile_apply_defaults_versions" (
    "id" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "savedBy" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "profile_apply_defaults_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profile_saved_answers" (
    "id" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "question" TEXT NOT NULL,
    "questionKey" TEXT NOT NULL,
    "answer" JSONB NOT NULL,
    "site" TEXT NOT NULL DEFAULT '',
    "savedBy" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "profile_saved_answers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "profile_apply_defaults_versions_profileId_version_key" ON "profile_apply_defaults_versions"("profileId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "profile_saved_answers_profileId_questionKey_key" ON "profile_saved_answers"("profileId", "questionKey");

-- AddForeignKey
ALTER TABLE "profile_apply_defaults" ADD CONSTRAINT "profile_apply_defaults_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_apply_defaults_versions" ADD CONSTRAINT "profile_apply_defaults_versions_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_saved_answers" ADD CONSTRAINT "profile_saved_answers_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

