-- Dark is the default theme.
ALTER TABLE "settings" ALTER COLUMN "theme" SET DEFAULT 'dark';

-- Every account gets its settings row when it is made, so a row never saved since
-- then has the old light default, not a choice. Rows saved later are left alone.
UPDATE "settings" SET "theme" = 'dark'
WHERE "theme" = 'light' AND abs(extract(epoch FROM ("updatedAt" - "createdAt"))) < 5;
