-- 2026-12-20: Follow up after the proposal email; each sent email keeps who bid (name, country) and its kind.
ALTER TABLE "upwork_mail_sent" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'proposal';
ALTER TABLE "upwork_mail_sent" ADD COLUMN "bidderName" TEXT;
ALTER TABLE "upwork_mail_sent" ADD COLUMN "bidderCountry" TEXT;
ALTER TABLE "upwork_mail_tasks" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'proposal';
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalFollowUp" TEXT;

-- The emails sent before: the bidder the job has now.
UPDATE "upwork_mail_sent" s SET "bidderName" = j."proposalBidderName", "bidderCountry" = j."proposalBidderCountry"
FROM "upwork_job_users" j WHERE s."jobUserId" = j."id" AND s."draftId" IS NULL;
