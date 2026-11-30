-- Study (betaR): the questions auto apply met on each job site's forms while Study was on for it,
-- one row per Profile, site and question: possible Q&A for the site's default form.

-- CreateTable
CREATE TABLE "profile_learned_fields" (
    "id" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "site" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "questionKey" TEXT NOT NULL,
    "element" TEXT NOT NULL DEFAULT '',
    "options" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "required" BOOLEAN NOT NULL DEFAULT false,
    "lastAnswer" JSONB,
    "lastSource" TEXT NOT NULL DEFAULT '',
    "lastJob" TEXT NOT NULL DEFAULT '',
    "seenCount" INTEGER NOT NULL DEFAULT 1,
    "dismissed" BOOLEAN NOT NULL DEFAULT false,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profile_learned_fields_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "profile_learned_fields_profileId_site_idx" ON "profile_learned_fields"("profileId", "site");

-- CreateIndex
CREATE UNIQUE INDEX "profile_learned_fields_profileId_site_questionKey_key" ON "profile_learned_fields"("profileId", "site", "questionKey");

-- AddForeignKey
ALTER TABLE "profile_learned_fields" ADD CONSTRAINT "profile_learned_fields_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

