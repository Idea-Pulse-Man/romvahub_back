-- What betaU read on the job page: the "About the client" box and the client's reviews (kept, not shown).
ALTER TABLE "upwork_jobs" ADD COLUMN "clientAbout" TEXT;
ALTER TABLE "upwork_jobs" ADD COLUMN "clientReviewText" TEXT;
