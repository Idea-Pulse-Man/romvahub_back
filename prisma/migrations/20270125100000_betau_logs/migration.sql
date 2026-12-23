-- 2026-12-22: betaU's own log lines, sent every minute and kept 30 days; the Super Admin downloads them.
CREATE TABLE "upwork_betau_logs" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenId" UUID,
    "install" UUID NOT NULL,
    "n" INTEGER NOT NULL,
    "version" TEXT,
    "at" TIMESTAMP(3) NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "url" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "upwork_betau_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "upwork_betau_logs_install_n_key" ON "upwork_betau_logs"("install", "n");
CREATE INDEX "upwork_betau_logs_userId_at_idx" ON "upwork_betau_logs"("userId", "at");
CREATE INDEX "upwork_betau_logs_createdAt_idx" ON "upwork_betau_logs"("createdAt");

ALTER TABLE "upwork_betau_logs" ADD CONSTRAINT "upwork_betau_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
