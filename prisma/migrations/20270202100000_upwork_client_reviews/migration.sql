-- 2026-12-24: every review of an Upwork client's past jobs, one row each, marked by who wrote it.
CREATE TABLE "upwork_client_reviews" (
    "id" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "side" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "dates" TEXT,
    "endedAt" TIMESTAMP(3),
    "freelancer" TEXT NOT NULL DEFAULT '',
    "rating" DOUBLE PRECISION,
    "text" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "upwork_client_reviews_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "upwork_client_reviews_clientId_key_key" ON "upwork_client_reviews"("clientId", "key");

ALTER TABLE "upwork_client_reviews" ADD CONSTRAINT "upwork_client_reviews_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "upwork_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
