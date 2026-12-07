-- The Proposal tab (UPWORK-PROPOSAL-PLAN.md): four steps per user's job, AI per method,
-- the proposal prompts and portfolio, and the runs per API key (its monthly cap).
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalNote" TEXT;
ALTER TABLE "upwork_job_users" ADD COLUMN "proposalRunAll" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "upwork_ai_tasks" ADD COLUMN "step" INTEGER;

ALTER TABLE "user_service_keys" ADD COLUMN "monthlyCap" INTEGER;

ALTER TABLE "upwork_user_settings" ADD COLUMN "methods" JSONB;
ALTER TABLE "upwork_user_settings" ADD COLUMN "proposalPrompts" JSONB;
ALTER TABLE "upwork_user_settings" ADD COLUMN "portfolio" JSONB;

CREATE TABLE "upwork_proposal_steps" (
    "id" UUID NOT NULL,
    "jobUserId" UUID NOT NULL,
    "step" INTEGER NOT NULL,
    "text" TEXT,
    "history" JSONB,
    "version" INTEGER NOT NULL DEFAULT 0,
    "basedOn" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'idle',
    "message" TEXT,
    "site" TEXT,
    "via" TEXT,
    "model" TEXT,
    "taskId" UUID,
    "runBasedOn" INTEGER,
    "startedAt" TIMESTAMP(3),
    "madeAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upwork_proposal_steps_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "upwork_proposal_steps_jobUserId_step_key" ON "upwork_proposal_steps"("jobUserId", "step");
ALTER TABLE "upwork_proposal_steps" ADD CONSTRAINT "upwork_proposal_steps_jobUserId_fkey" FOREIGN KEY ("jobUserId") REFERENCES "upwork_job_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "upwork_key_uses" (
    "keyId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "runs" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "upwork_key_uses_pkey" PRIMARY KEY ("keyId","userId","method","month")
);
CREATE INDEX "upwork_key_uses_keyId_month_idx" ON "upwork_key_uses"("keyId", "month");
ALTER TABLE "upwork_key_uses" ADD CONSTRAINT "upwork_key_uses_keyId_fkey" FOREIGN KEY ("keyId") REFERENCES "user_service_keys"("id") ON DELETE CASCADE ON UPDATE CASCADE;
