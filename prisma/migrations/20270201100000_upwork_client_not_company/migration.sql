-- 2026-12-23: company names a user removed on the Client card; no search or save brings them back.
ALTER TABLE "upwork_jobs" ADD COLUMN "clientNotCompany" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "upwork_clients" ADD COLUMN "notCompany" TEXT[] DEFAULT ARRAY[]::TEXT[];
