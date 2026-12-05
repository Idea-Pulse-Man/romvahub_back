-- Read marks: each user marks their own copy of a job read (the eye in the list, or opening the job).
ALTER TABLE "upwork_job_users" ADD COLUMN "readAt" TIMESTAMP(3);
