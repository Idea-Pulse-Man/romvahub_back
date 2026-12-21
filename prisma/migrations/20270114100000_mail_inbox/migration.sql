-- 2026-12-20 (PLAN.md §6): emails reach the Inbox. Follow-ups thread to the first email, Inbox first, warm-up,
-- working hours.
ALTER TABLE "upwork_mailboxes" ADD COLUMN "warmupFrom" TIMESTAMP(3);
ALTER TABLE "upwork_mail_sent" ADD COLUMN "threadId" TEXT;
ALTER TABLE "upwork_mail_sent" ADD COLUMN "heldDesign" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "upwork_user_settings" ADD COLUMN "mailFirstPlain" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "upwork_user_settings" ADD COLUMN "mailWorkHours" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "upwork_mail_tasks" ADD COLUMN "heldDesign" BOOLEAN NOT NULL DEFAULT false;
