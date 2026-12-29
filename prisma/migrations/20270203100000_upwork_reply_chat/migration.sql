-- 2026-12-28: the Reply tab's chat of a job: the client's emails, the user's prompts, the AI's answers, the replies sent.
CREATE TABLE "upwork_reply_messages" (
    "id" UUID NOT NULL,
    "jobUserId" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "text" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'done',
    "note" TEXT,
    "aside" BOOLEAN NOT NULL DEFAULT false,
    "runId" UUID,
    "key" TEXT,
    "fromName" TEXT,
    "fromEmail" TEXT,
    "mailbox" TEXT,
    "subject" TEXT,
    "site" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upwork_reply_messages_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "upwork_reply_messages_jobUserId_key_key" ON "upwork_reply_messages"("jobUserId", "key");
CREATE INDEX "upwork_reply_messages_jobUserId_createdAt_idx" ON "upwork_reply_messages"("jobUserId", "createdAt");
CREATE INDEX "upwork_reply_messages_runId_idx" ON "upwork_reply_messages"("runId");

ALTER TABLE "upwork_reply_messages" ADD CONSTRAINT "upwork_reply_messages_jobUserId_fkey" FOREIGN KEY ("jobUserId") REFERENCES "upwork_job_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
