-- betaU download on romva (PLAN.md §3 C, 2026-12-18): the builds an Upwork Admin uploads, each user's download
-- (a copy with its own id), and the copy last used with each token.
CREATE TABLE "upwork_betau_builds" (
    "id" UUID NOT NULL,
    "version" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "zip" BYTEA NOT NULL,
    "uploadedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "upwork_betau_builds_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "upwork_betau_builds_createdAt_idx" ON "upwork_betau_builds"("createdAt");

CREATE TABLE "upwork_betau_copies" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "version" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "upwork_betau_copies_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "upwork_betau_copies_userId_idx" ON "upwork_betau_copies"("userId");

ALTER TABLE "upwork_tokens" ADD COLUMN "copyId" UUID;
