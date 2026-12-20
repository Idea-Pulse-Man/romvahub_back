-- 2026-12-20: page access per account. A page still being built (HTML Style) is hidden unless an admin turns it on.
ALTER TABLE "users" ADD COLUMN "pageAccess" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- HTML Style stays on for the account that builds it.
UPDATE "users" SET "pageAccess" = ARRAY['htmlStyle'] WHERE "email" = 'upwork@romva.space';
