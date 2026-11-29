-- Outlook mail (src/mail): each Profile's connected mailbox, the emails read
-- from it, and the Microsoft app registration saved on the website.

-- AlterTable
ALTER TABLE "server_settings" ADD COLUMN "microsoftClientId" TEXT,
ADD COLUMN "microsoftClientSecret" TEXT;

-- CreateTable
CREATE TABLE "mail_accounts" (
    "id" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'outlook',
    "address" TEXT NOT NULL,
    "displayName" TEXT NOT NULL DEFAULT '',
    "refreshToken" TEXT NOT NULL,
    "connectedById" UUID,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "syncedUntil" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mail_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mail_messages" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "messageId" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "fromAddress" TEXT NOT NULL DEFAULT '',
    "fromName" TEXT NOT NULL DEFAULT '',
    "subject" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "code" TEXT,
    "link" TEXT,
    "usedAt" TIMESTAMP(3),
    "bidId" UUID,
    "statusFrom" "bid_status",
    "statusTo" "bid_status",
    "movedTo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mail_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mail_accounts_profileId_key" ON "mail_accounts"("profileId");

-- CreateIndex
CREATE INDEX "mail_messages_accountId_receivedAt_idx" ON "mail_messages"("accountId", "receivedAt" DESC);

-- CreateIndex
CREATE INDEX "mail_messages_accountId_kind_receivedAt_idx" ON "mail_messages"("accountId", "kind", "receivedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "mail_messages_accountId_messageId_key" ON "mail_messages"("accountId", "messageId");

-- AddForeignKey
ALTER TABLE "mail_accounts" ADD CONSTRAINT "mail_accounts_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_messages" ADD CONSTRAINT "mail_messages_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "mail_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_messages" ADD CONSTRAINT "mail_messages_bidId_fkey" FOREIGN KEY ("bidId") REFERENCES "bids"("id") ON DELETE SET NULL ON UPDATE CASCADE;
