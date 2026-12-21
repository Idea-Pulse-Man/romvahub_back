-- PLAN.md §9 (2026-12-21): auto follow-up, and replies, unsubscribes and "address not found" read from the inbox.
ALTER TABLE "upwork_job_users" ADD COLUMN "autoFollowAt" TIMESTAMP(3),
ADD COLUMN "autoFollowState" TEXT,
ADD COLUMN "autoFollowNote" TEXT,
ADD COLUMN "autoFollowAiId" UUID;

ALTER TABLE "upwork_user_settings" ADD COLUMN "mailAutoFollow" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "mailAutoFollowDays" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "upwork_mailboxes" ADD COLUMN "inboxUid" INTEGER,
ADD COLUMN "inboxUidValidity" TEXT,
ADD COLUMN "inboxCheckedAt" TIMESTAMP(3),
ADD COLUMN "inboxError" TEXT;

CREATE TABLE "upwork_mail_marks" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT,
    "mailbox" TEXT NOT NULL,
    "jobUserId" UUID,
    "subject" TEXT NOT NULL DEFAULT '',
    "snippet" TEXT NOT NULL DEFAULT '',
    "via" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "upwork_mail_marks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "upwork_mail_marks_userId_key_email_key" ON "upwork_mail_marks"("userId", "key", "email");
CREATE INDEX "upwork_mail_marks_userId_email_idx" ON "upwork_mail_marks"("userId", "email");
ALTER TABLE "upwork_mail_marks" ADD CONSTRAINT "upwork_mail_marks_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
