-- The "click here" unsubscribe link at the end of every proposal email (My profile → Mail, 2026-12-19): on by
-- default; on, the footer's last line is a mailto link to the sending mailbox instead of the "no more emails" line.
ALTER TABLE "upwork_user_settings" ADD COLUMN "mailUnsubscribeLink" BOOLEAN NOT NULL DEFAULT true;
