-- The client's people named in the reviews, newest first (betaU 1.4.6+).
ALTER TABLE "upwork_jobs" ADD COLUMN "clientNames" TEXT[] DEFAULT ARRAY[]::TEXT[];
