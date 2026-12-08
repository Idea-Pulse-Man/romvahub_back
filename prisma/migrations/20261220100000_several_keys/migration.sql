-- Several keys of one service per user: the lowest position is the default, the others take over
-- one by one when it fails (too many requests, no credits, refused).
DROP INDEX "user_service_keys_userId_service_key";
ALTER TABLE "user_service_keys" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "user_service_keys_userId_service_position_idx" ON "user_service_keys"("userId", "service", "position");
