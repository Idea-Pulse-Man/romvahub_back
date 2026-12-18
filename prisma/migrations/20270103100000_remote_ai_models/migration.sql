-- The model and effort of a user's own AI key for Remote, per AI (My API keys), and each
-- Profile's own AI, model and effort (Prompts & Template). Null: as before.
ALTER TABLE "users" ADD COLUMN "remoteAiModels" JSONB;
ALTER TABLE "profiles" ADD COLUMN "aiChoice" JSONB;
