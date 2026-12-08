-- Important marks: each user marks their own copy of a job important (the flag in the list); the list shows it amber.
ALTER TABLE "upwork_job_users" ADD COLUMN "importantAt" TIMESTAMP(3);
