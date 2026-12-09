-- "Use value" on a proposal's step 1: step 2 gets the links of the works ticked there (only the links); off, nothing from step 1.
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalUseLinks" BOOLEAN NOT NULL DEFAULT false;
