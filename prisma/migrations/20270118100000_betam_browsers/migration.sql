-- PLAN.md §8B (2026-12-21): the browsers betaM runs in, and the mail signed in in each (reported every 5 minutes).
CREATE TABLE "upwork_betam_browsers" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "betamId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mailboxes" JSONB NOT NULL DEFAULT '[]',
    "version" TEXT,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "upwork_betam_browsers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "upwork_betam_browsers_userId_betamId_key" ON "upwork_betam_browsers"("userId", "betamId");
ALTER TABLE "upwork_betam_browsers" ADD CONSTRAINT "upwork_betam_browsers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
