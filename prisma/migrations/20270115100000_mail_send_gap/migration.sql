-- 2026-12-20 (PLAN.md §7): the gap between two emails of a mailbox, and a job's emails waiting for it.
ALTER TABLE "upwork_mailboxes" ADD COLUMN "sendGapMinutes" INTEGER NOT NULL DEFAULT 5;
ALTER TABLE "upwork_mailboxes" ADD COLUMN "sendGapRandom" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "upwork_mail_queue" ALTER COLUMN "draftId" DROP NOT NULL;
ALTER TABLE "upwork_mail_queue" ADD COLUMN "jobUserId" UUID;
ALTER TABLE "upwork_mail_queue" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'compose';
ALTER TABLE "upwork_mail_queue" ADD COLUMN "fromName" TEXT;
ALTER TABLE "upwork_mail_queue" ADD COLUMN "heldDesign" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "upwork_mail_queue" ADD CONSTRAINT "upwork_mail_queue_jobUserId_fkey" FOREIGN KEY ("jobUserId") REFERENCES "upwork_job_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "upwork_mail_queue_jobUserId_idx" ON "upwork_mail_queue"("jobUserId");
CREATE INDEX "upwork_mail_queue_mailboxId_status_idx" ON "upwork_mail_queue"("mailboxId", "status");
