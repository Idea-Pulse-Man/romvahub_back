-- "Copy reviews" gives the freelancers' reviews of the client (the user, 12-10; betaU 2.3.1 sends them).
-- The client's own reviews of their freelancers (betaU 2.2.0-2.3.0, the wrong way round) are not kept.
ALTER TABLE "upwork_jobs" DROP COLUMN "clientOwnReviewText";
ALTER TABLE "upwork_jobs" ADD COLUMN "freelancerReviewText" TEXT;
