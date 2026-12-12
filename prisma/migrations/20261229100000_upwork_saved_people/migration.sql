-- 2026-12-12: Person cards keep the people found on a user's Upwork jobs who have a LinkedIn, an email or
-- a phone, also after the job is deleted (upwork/person-cards.ts keepJobPeople). No relation to the job.
CREATE TABLE "upwork_saved_people" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "personId" TEXT NOT NULL,
    "jobTitle" TEXT NOT NULL DEFAULT '',
    "clientCompany" TEXT,
    "clientLocation" TEXT,
    "person" JSONB NOT NULL,
    "hiddenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upwork_saved_people_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "upwork_saved_people_userId_jobId_personId_key" ON "upwork_saved_people"("userId", "jobId", "personId");

CREATE INDEX "upwork_saved_people_userId_createdAt_idx" ON "upwork_saved_people"("userId", "createdAt" DESC);

ALTER TABLE "upwork_saved_people" ADD CONSTRAINT "upwork_saved_people_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
