-- Proposal emails, phase 2 (PLAN.md §1, 2026-12-17): the user's mailboxes (app password / Outlook), their own HTML
-- styles, the emails Apply sent, each job's style and who makes its HTML, and the US cold-email footer settings.
CREATE TABLE "upwork_mailboxes" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "fromName" TEXT,
    "smtpHost" TEXT,
    "smtpPort" INTEGER,
    "smtpSecure" BOOLEAN,
    "secret" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "lastError" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "upwork_mailboxes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "upwork_mailboxes_userId_kind_address_key" ON "upwork_mailboxes"("userId", "kind", "address");
CREATE INDEX "upwork_mailboxes_userId_idx" ON "upwork_mailboxes"("userId");
ALTER TABLE "upwork_mailboxes" ADD CONSTRAINT "upwork_mailboxes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "upwork_mail_styles" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "upwork_mail_styles_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "upwork_mail_styles_userId_idx" ON "upwork_mail_styles"("userId");
ALTER TABLE "upwork_mail_styles" ADD CONSTRAINT "upwork_mail_styles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "upwork_mail_sent" (
    "id" UUID NOT NULL,
    "jobUserId" UUID NOT NULL,
    "mailboxId" UUID,
    "fromAddress" TEXT NOT NULL,
    "toAddress" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "messageId" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "upwork_mail_sent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "upwork_mail_sent_jobUserId_sentAt_idx" ON "upwork_mail_sent"("jobUserId", "sentAt" DESC);
ALTER TABLE "upwork_mail_sent" ADD CONSTRAINT "upwork_mail_sent_jobUserId_fkey" FOREIGN KEY ("jobUserId") REFERENCES "upwork_job_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "upwork_mail_sent" ADD CONSTRAINT "upwork_mail_sent_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "upwork_mailboxes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "upwork_job_users" ADD COLUMN "proposalStyle" TEXT;
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalHtmlBy" TEXT;

ALTER TABLE "upwork_user_settings" ADD COLUMN "mailAddress" TEXT;
ALTER TABLE "upwork_user_settings" ADD COLUMN "mailOptOut" TEXT;
ALTER TABLE "upwork_user_settings" ADD COLUMN "noMoreEmails" JSONB;
ALTER TABLE "upwork_user_settings" ADD COLUMN "mailStyleDefault" TEXT;
ALTER TABLE "upwork_user_settings" ADD COLUMN "lastMailboxId" UUID;
