-- Proposal emails, phase 3 (PLAN.md §1, 2026-12-18): betaU sends from the mail signed in in the user's browser
-- (Gmail or Outlook on the web). Mailboxes of kind "browser" need no new column (no secret: ""); each email it
-- sends is a task the romva page hands betaU by its id.
CREATE TABLE "upwork_mail_tasks" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "jobUserId" UUID,
    "mailboxId" UUID,
    "provider" TEXT NOT NULL,
    "fromAddress" TEXT NOT NULL,
    "toAddress" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "message" TEXT,
    "takenAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "upwork_mail_tasks_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "upwork_mail_tasks_userId_status_idx" ON "upwork_mail_tasks"("userId", "status");
CREATE INDEX "upwork_mail_tasks_jobUserId_createdAt_idx" ON "upwork_mail_tasks"("jobUserId", "createdAt" DESC);
ALTER TABLE "upwork_mail_tasks" ADD CONSTRAINT "upwork_mail_tasks_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "upwork_mail_tasks" ADD CONSTRAINT "upwork_mail_tasks_jobUserId_fkey" FOREIGN KEY ("jobUserId") REFERENCES "upwork_job_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "upwork_mail_tasks" ADD CONSTRAINT "upwork_mail_tasks_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "upwork_mailboxes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
