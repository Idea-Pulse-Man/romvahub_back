-- betaR 2.6.0: every page's questions are kept with the form's step they were on (1, 2, 3… and the
-- step's title, e.g. "My Information"), so each job site's whole form can be read step by step.

-- AlterTable
ALTER TABLE "profile_learned_fields" ADD COLUMN "step" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "profile_learned_fields" ADD COLUMN "stepTitle" TEXT NOT NULL DEFAULT '';
