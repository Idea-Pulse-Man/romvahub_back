import { z } from 'zod';
import { CLEANUP_MAX_DAYS } from './cleanup-days.js';

const days = (what: string, max: number) =>
  z
    .number()
    .int(`${what} must be a whole number of days.`)
    .min(1, `${what}: at least 1 day.`)
    .max(max, `${what}: at most ${max} days.`);

export const AppSettingsSchema = z.object({
  dailyBidGoal: z
    .number()
    .int('Daily bid goal must be a whole number.')
    .min(0)
    .max(10_000)
    .default(100),
  theme: z.enum(['light', 'dark']).default('dark'),
  // The clean-up days (`cleanup-days.ts`). Left out: the stored value stays, so
  // a client that saves only the goal and theme never resets them.
  /** Null: a Draft never becomes Expired by itself. */
  draftExpireDays: days('Draft becomes Expired after', CLEANUP_MAX_DAYS.draftExpireDays).nullable().optional(),
  filesKeepDays: days('Files are deleted after', CLEANUP_MAX_DAYS.filesKeepDays).optional(),
  appliedFilesKeepDays: days('Applied files are kept for', CLEANUP_MAX_DAYS.appliedFilesKeepDays).optional(),
});

export type AppSettingsInput = z.infer<typeof AppSettingsSchema>;
