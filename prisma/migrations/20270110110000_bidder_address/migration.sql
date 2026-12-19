-- The bidder's postal address (2026-12-19): typed beside the bidder's name and country on the Proposal tab, it is
-- the address in the email footer (My profile → Mail no longer has one).
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalBidderAddress" TEXT;
