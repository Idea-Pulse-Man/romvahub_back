-- Gmail sign-in (2026-12-19): the Google app (OAuth client) Upwork users' Gmail mailboxes send through.
ALTER TABLE "server_settings" ADD COLUMN "googleClientId" TEXT;
ALTER TABLE "server_settings" ADD COLUMN "googleClientSecret" TEXT;
