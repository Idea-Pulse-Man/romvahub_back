-- PLAN.md §4 (2026-12-19): HTML emails with a website look, edit tools, AI design, brand styles, pictures, Compose.

-- A mail AI run that belongs to no job (brand style, one block, Compose) is a betaU task without a job.
ALTER TABLE "upwork_ai_tasks" ALTER COLUMN "jobId" DROP NOT NULL;

ALTER TABLE "upwork_job_users" ADD COLUMN "proposalBrand" TEXT;
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalHtmlEdit" TEXT;
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalHtmlEditHash" TEXT;
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalDesign" INTEGER;
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalMailPictures" JSONB;

ALTER TABLE "upwork_user_settings" ADD COLUMN "mailDailyLimit" INTEGER NOT NULL DEFAULT 50;

-- Compose: emails sent for no job.
ALTER TABLE "upwork_mail_sent" ALTER COLUMN "jobUserId" DROP NOT NULL;
ALTER TABLE "upwork_mail_sent" ADD COLUMN "draftId" UUID;
CREATE INDEX "upwork_mail_sent_mailboxId_sentAt_idx" ON "upwork_mail_sent"("mailboxId", "sentAt");

CREATE TABLE "upwork_brand_styles" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "colors" JSONB NOT NULL,
    "font" TEXT NOT NULL,
    "buttonShape" TEXT NOT NULL DEFAULT 'round',
    "header" TEXT NOT NULL DEFAULT 'left',
    "logoUrl" TEXT,
    "website" TEXT,
    "bookingUrl" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "upwork_brand_styles_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "upwork_brand_styles_userId_idx" ON "upwork_brand_styles"("userId");
ALTER TABLE "upwork_brand_styles" ADD CONSTRAINT "upwork_brand_styles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "upwork_mail_images" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "contentType" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "sourceUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "upwork_mail_images_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "upwork_mail_images_userId_sourceUrl_idx" ON "upwork_mail_images"("userId", "sourceUrl");
ALTER TABLE "upwork_mail_images" ADD CONSTRAINT "upwork_mail_images_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "upwork_mail_ai" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'working',
    "result" TEXT,
    "message" TEXT,
    "site" TEXT NOT NULL,
    "via" TEXT NOT NULL,
    "model" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "upwork_mail_ai_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "upwork_mail_ai_userId_createdAt_idx" ON "upwork_mail_ai"("userId", "createdAt");
ALTER TABLE "upwork_mail_ai" ADD CONSTRAINT "upwork_mail_ai_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "upwork_mail_drafts" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "to" JSONB NOT NULL,
    "purpose" TEXT NOT NULL DEFAULT 'intro',
    "brief" TEXT NOT NULL DEFAULT '',
    "subject" TEXT NOT NULL DEFAULT '',
    "text" TEXT NOT NULL DEFAULT '',
    "html" TEXT,
    "styleKey" TEXT,
    "brand" TEXT,
    "by" TEXT NOT NULL DEFAULT 'romva',
    "wordsAiId" UUID,
    "designAiId" UUID,
    "designs" JSONB,
    "jobUserId" UUID,
    "usePortfolio" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "upwork_mail_drafts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "upwork_mail_drafts_userId_updatedAt_idx" ON "upwork_mail_drafts"("userId", "updatedAt" DESC);
ALTER TABLE "upwork_mail_drafts" ADD CONSTRAINT "upwork_mail_drafts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "upwork_mail_queue" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "draftId" UUID NOT NULL,
    "mailboxId" UUID NOT NULL,
    "toEmail" TEXT NOT NULL,
    "toName" TEXT,
    "subject" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "message" TEXT,
    "sendAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "upwork_mail_queue_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "upwork_mail_queue_status_sendAfter_idx" ON "upwork_mail_queue"("status", "sendAfter");
CREATE INDEX "upwork_mail_queue_draftId_idx" ON "upwork_mail_queue"("draftId");
ALTER TABLE "upwork_mail_queue" ADD CONSTRAINT "upwork_mail_queue_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "upwork_mail_queue" ADD CONSTRAINT "upwork_mail_queue_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "upwork_mail_drafts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
