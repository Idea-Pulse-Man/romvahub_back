-- 2026-12-09: one row per Upwork client (upwork/clients.ts). Their facts and what the searches
-- found are kept when their jobs are deleted; a new job of theirs gets them and is not searched again.
CREATE TABLE "upwork_clients" (
    "id" UUID NOT NULL,
    "upworkId" TEXT,
    "keys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "name" TEXT,
    "names" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "company" TEXT,
    "city" TEXT,
    "country" TEXT,
    "memberSince" TEXT,
    "industry" TEXT,
    "companySize" TEXT,
    "people" JSONB,
    "peopleStatus" TEXT,
    "peopleMessage" TEXT,
    "peopleBy" TEXT,
    "peopleAt" TIMESTAMP(3),
    "contact" JSONB,
    "contactStatus" TEXT,
    "contactBy" TEXT,
    "contactAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upwork_clients_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "upwork_clients_upworkId_key" ON "upwork_clients"("upworkId");
CREATE INDEX "upwork_clients_keys_idx" ON "upwork_clients" USING GIN ("keys");

ALTER TABLE "upwork_jobs" ADD COLUMN "clientUpworkId" TEXT,
ADD COLUMN "clientId" UUID;

CREATE INDEX "upwork_jobs_clientUpworkId_idx" ON "upwork_jobs"("clientUpworkId");
CREATE INDEX "upwork_jobs_clientId_idx" ON "upwork_jobs"("clientId");

ALTER TABLE "upwork_jobs" ADD CONSTRAINT "upwork_jobs_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "upwork_clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;
