-- 2026-12-12: Study keeps every answer a question got (betaR 2.8.0), not only the last one.
ALTER TABLE "profile_learned_fields" ADD COLUMN "answers" JSONB NOT NULL DEFAULT '[]';
