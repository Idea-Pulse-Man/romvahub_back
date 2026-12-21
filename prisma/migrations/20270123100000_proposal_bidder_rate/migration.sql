-- The bidder's hourly rate on a job's proposal (2026-12-21): step 2 writes it in the proposal.
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalBidderRate" TEXT;
