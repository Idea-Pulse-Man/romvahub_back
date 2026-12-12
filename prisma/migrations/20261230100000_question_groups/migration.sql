-- 2026-12-12: question groups (QUESTION-GROUPS-PLAN, phase 1). Each learned question has a group and
-- a kind; a technical question keeps no answer (AI answers it for each job). Groups can be moved
-- between Personal and Technical or merged, for every Profile; each Profile has its own answers.
ALTER TABLE "profile_learned_fields" ADD COLUMN "groupKey" TEXT NOT NULL DEFAULT '';
ALTER TABLE "profile_learned_fields" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'personal';
UPDATE "profile_learned_fields" SET "kind" = 'technical' WHERE "lastSource" ILIKE '%technical%';
UPDATE "profile_learned_fields" SET "lastAnswer" = NULL, "answers" = '[]' WHERE "kind" = 'technical';

CREATE TABLE "question_groups" (
    "key" TEXT NOT NULL,
    "kind" TEXT,
    "mergedInto" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "question_groups_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "profile_question_answers" (
    "id" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "groupKey" TEXT NOT NULL,
    "answer" JSONB NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'ai',
    "checked" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profile_question_answers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "profile_question_answers_profileId_groupKey_key" ON "profile_question_answers"("profileId", "groupKey");

ALTER TABLE "profile_question_answers" ADD CONSTRAINT "profile_question_answers_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
