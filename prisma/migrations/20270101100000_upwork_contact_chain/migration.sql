-- Find contact info: when the service clicked finds no email, the next ones (in this order, each with a key) look.
-- { "on": true, "order": ["prospeo", "icypeas"] }; null: that default.
ALTER TABLE "upwork_user_settings" ADD COLUMN "contactChain" JSONB;
