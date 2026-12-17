/**
 * Each user's own clean-up days (Preferences → Applications clean-up), for the
 * applications they own. A user with no settings row has these defaults.
 *
 *   draftExpireDays       a Draft becomes Expired this many days after its job
 *                         was posted (`bids/draft-expiry.ts`); null: never
 *   filesKeepDays         Word/PDF copies of an application that keeps none go
 *                         this many days after they were made
 *   appliedFilesKeepDays  an Applied application keeps its copies this many
 *                         days after it was applied (`resume/store/file-rules.ts`)
 */
export interface CleanupDays {
  draftExpireDays: number | null;
  filesKeepDays: number;
  appliedFilesKeepDays: number;
}

export const CLEANUP_DEFAULTS = { draftExpireDays: 5, filesKeepDays: 5, appliedFilesKeepDays: 20 } as const satisfies CleanupDays;

/** The most days each one can be set to. */
export const CLEANUP_MAX_DAYS = { draftExpireDays: 90, filesKeepDays: 90, appliedFilesKeepDays: 365 } as const;
