-- 2026-12-21: the style picked is the style sent. Inbox first (plain letter first, design on the Follow up) is now
-- off by default and off for everyone; it can still be turned on in My profile -> Mail -> Reach the Inbox.
ALTER TABLE "upwork_user_settings" ALTER COLUMN "mailFirstPlain" SET DEFAULT false;
UPDATE "upwork_user_settings" SET "mailFirstPlain" = false;
