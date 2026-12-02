-- Telegram alerts (src/telegram): each Profile's one Telegram person (Edit
-- Profile → Telegram), and the alerts sent for problems that are still on.

-- AlterTable
ALTER TABLE "profiles" ADD COLUMN     "telegramAlerts" JSONB,
ADD COLUMN     "telegramChatId" TEXT,
ADD COLUMN     "telegramLinkCode" TEXT,
ADD COLUMN     "telegramLinkUntil" TIMESTAMP(3),
ADD COLUMN     "telegramName" TEXT;

-- CreateTable
CREATE TABLE "telegram_alerts" (
    "key" TEXT NOT NULL,
    "profileId" UUID NOT NULL,
    "worker" TEXT NOT NULL,
    "site" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "telegram_alerts_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "telegram_alerts_worker_site_idx" ON "telegram_alerts"("worker", "site");

-- CreateIndex
CREATE INDEX "telegram_alerts_updatedAt_idx" ON "telegram_alerts"("updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "profiles_telegramLinkCode_key" ON "profiles"("telegramLinkCode");

-- AddForeignKey
ALTER TABLE "telegram_alerts" ADD CONSTRAINT "telegram_alerts_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
