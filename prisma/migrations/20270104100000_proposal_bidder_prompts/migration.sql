-- The Proposal tab, phase 1 (PLAN.md §1, 2026-12-17):
-- the bidder (name and country) per job and the user's list of them, this job's own system prompts,
-- the title (email subject) of steps 2–4, and the default system prompts an Upwork Admin saves.
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalBidderName" TEXT;
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalBidderCountry" TEXT;
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalPrompts" JSONB;
ALTER TABLE "upwork_proposal_steps" ADD COLUMN "subject" TEXT;
ALTER TABLE "upwork_user_settings" ADD COLUMN "proposalBidders" JSONB;
ALTER TABLE "server_settings" ADD COLUMN "upworkPromptDefaults" JSONB;
