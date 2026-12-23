-- The signature in the email footer (2026-12-23): one per bidder name (job title, company, phones, website, closing
-- line, banner picture), set on My profile → Mail. Null: the short footer as before.
ALTER TABLE "upwork_user_settings" ADD COLUMN "mailSignatures" JSONB;
