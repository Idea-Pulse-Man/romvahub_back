-- Upwork → My profile: whose contact info a click on the Jobs list's Contact info finds:
-- "all" people (null: the default), "one" person, or "ask".

-- AlterTable
ALTER TABLE "upwork_user_settings" ADD COLUMN "contactScope" TEXT;
