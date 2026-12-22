-- 2026-12-21: browser mailboxes the user removed; betaM does not add them back.
ALTER TABLE "upwork_user_settings" ADD COLUMN "mailboxesRemoved" JSONB;
