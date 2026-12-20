-- The study log keeps only a little part of the text around each missed fact (the user, 2026-12-18), and now
-- checks the "About the client" box and the reviews too. New cases leave "description" empty; old ones keep theirs.
ALTER TABLE "upwork_study_cases" ALTER COLUMN "description" DROP NOT NULL;
ALTER TABLE "upwork_study_cases" ADD COLUMN "parts" JSONB NOT NULL DEFAULT '[]';
