-- Proposal cards 1-3 (2026-12-22): only this account runs on the default system prompts; every other user
-- fills in their own first (a pop-up on the first run).
ALTER TABLE "upwork_user_settings" ADD COLUMN "proposalDefaults" BOOLEAN NOT NULL DEFAULT false;
INSERT INTO "upwork_user_settings" ("userId", "proposalDefaults", "updatedAt")
SELECT "id", true, CURRENT_TIMESTAMP FROM "users" WHERE lower("email") = 'upwork@romva.space'
ON CONFLICT ("userId") DO UPDATE SET "proposalDefaults" = true;
