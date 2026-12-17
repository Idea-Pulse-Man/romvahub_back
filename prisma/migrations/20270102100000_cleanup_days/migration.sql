-- Each user's own clean-up days (Preferences → Applications clean-up).
-- A Draft becomes Expired draftExpireDays after its job was posted (null: never);
-- Word/PDF copies of an application that keeps none go filesKeepDays after they were made;
-- an Applied application keeps its copies appliedFilesKeepDays after it was applied.
ALTER TABLE "settings" ADD COLUMN "draftExpireDays" INTEGER DEFAULT 5;
ALTER TABLE "settings" ADD COLUMN "filesKeepDays" INTEGER NOT NULL DEFAULT 5;
ALTER TABLE "settings" ADD COLUMN "appliedFilesKeepDays" INTEGER NOT NULL DEFAULT 20;
