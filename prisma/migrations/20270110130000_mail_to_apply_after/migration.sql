-- Apply by email (2026-12-19): the emails picked on Apply's ▾ (several at once, "Hi Danny and Sophia,"), and the
-- mailbox "Run all + Apply by email" sends from when Run all ends.
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalMailTo" JSONB;
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalApplyAfter" TEXT;
