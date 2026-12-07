-- The Proposal tab, 2026-12-07:
-- what each step was made from besides the step before (its prompt, the note, the person picked,
-- the portfolio, the job's screening questions…), so a change of any marks the step "Out of date";
ALTER TABLE "upwork_proposal_steps" ADD COLUMN "inputs" JSONB;
ALTER TABLE "upwork_proposal_steps" ADD COLUMN "runInputs" JSONB;
-- and the job's screening questions as betaU read them (null: not read yet; []: none).
ALTER TABLE "upwork_jobs" ADD COLUMN "screeningQuestions" JSONB;
