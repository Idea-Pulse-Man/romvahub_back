-- Prospeo: a key finds the email only (1 credit) or the phone (10 credits, only when one is found).
ALTER TABLE "user_service_keys" ADD COLUMN "finds" TEXT NOT NULL DEFAULT 'email';
