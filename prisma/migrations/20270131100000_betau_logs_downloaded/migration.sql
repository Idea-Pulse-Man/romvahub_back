-- 2026-12-23: "Download new" gives only the betaU log lines not downloaded before; a download marks its lines.
ALTER TABLE "upwork_betau_logs" ADD COLUMN "downloadedAt" TIMESTAMP(3);

-- The Super Admin had just downloaded every user's lines (made 2026-12-23 23:29:12 UTC): those are not new.
UPDATE "upwork_betau_logs" SET "downloadedAt" = '2026-12-23 23:29:12'
WHERE "createdAt" <= '2026-12-23 23:29:12' AND "at" <= '2026-12-23 23:29:12';
