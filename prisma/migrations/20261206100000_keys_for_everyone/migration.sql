-- API keys for every user (Remote and Upwork), shared by an admin with an area,
-- the key each user picks, and the Super Admin's "Can control users' API keys" switch.

-- AlterTable
ALTER TABLE "users" ADD COLUMN "canControlKeys" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "remoteAi" TEXT;

-- AlterTable
ALTER TABLE "user_service_keys" ADD COLUMN "shareWith" TEXT NOT NULL DEFAULT 'me',
ADD COLUMN "lastUsedById" UUID,
ADD COLUMN "lastUsedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "user_key_choices" (
    "userId" UUID NOT NULL,
    "service" TEXT NOT NULL,
    "keyId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_key_choices_pkey" PRIMARY KEY ("userId","service")
);

-- CreateIndex
CREATE INDEX "user_service_keys_shareWith_idx" ON "user_service_keys"("shareWith");

-- AddForeignKey
ALTER TABLE "user_key_choices" ADD CONSTRAINT "user_key_choices_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_key_choices" ADD CONSTRAINT "user_key_choices_keyId_fkey" FOREIGN KEY ("keyId") REFERENCES "user_service_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;
