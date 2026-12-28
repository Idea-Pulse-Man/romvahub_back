-- 2026-12-23: a CV with the proposal: each bidder's Word template and facts, the job's CV tick, the CV of a queued email.
CREATE TABLE "upwork_cv_templates" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "bidder" TEXT NOT NULL,
    "bidderKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "facts" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upwork_cv_templates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "upwork_cv_templates_userId_bidderKey_key" ON "upwork_cv_templates"("userId", "bidderKey");

ALTER TABLE "upwork_cv_templates" ADD CONSTRAINT "upwork_cv_templates_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "upwork_job_users" ADD COLUMN "proposalCv" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "upwork_mail_queue" ADD COLUMN "cv" JSONB;
