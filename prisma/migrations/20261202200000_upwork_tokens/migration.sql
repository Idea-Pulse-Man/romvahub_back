-- Upwork tokens: how the betaU extension signs in (made by an Upwork Admin, for one Upwork user).
CREATE TABLE "upwork_tokens" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "tokenHash" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "upwork_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "upwork_tokens_tokenHash_key" ON "upwork_tokens"("tokenHash");
CREATE INDEX "upwork_tokens_userId_idx" ON "upwork_tokens"("userId");

ALTER TABLE "upwork_tokens" ADD CONSTRAINT "upwork_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "upwork_tokens" ADD CONSTRAINT "upwork_tokens_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
