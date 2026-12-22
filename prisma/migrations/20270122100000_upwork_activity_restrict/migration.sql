-- 2026-12-21: the admin's Upwork Activity page, restricted users (they see only their own finds).
ALTER TABLE "users" ADD COLUMN "upworkRestricted" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "upwork_activity" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "services" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "jobId" UUID,
    "personId" TEXT,
    "cardId" UUID,
    "status" TEXT,
    "people" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "emails" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "phones" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "linkedins" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "credits" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "upwork_activity_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "upwork_activity_userId_createdAt_idx" ON "upwork_activity"("userId", "createdAt");
CREATE INDEX "upwork_activity_userId_jobId_idx" ON "upwork_activity"("userId", "jobId");
CREATE INDEX "upwork_activity_createdAt_idx" ON "upwork_activity"("createdAt");

ALTER TABLE "upwork_activity" ADD CONSTRAINT "upwork_activity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
