-- betaU 2.2.0: the client's own reviews of their freelancers, the only reviews "Copy reviews" gives.
ALTER TABLE "upwork_jobs" ADD COLUMN "clientOwnReviewText" TEXT;
