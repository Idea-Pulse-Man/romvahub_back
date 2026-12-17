import { prisma } from '../prisma.js';
import type { UserRole } from '../auth/auth.schemas.js';
import { fromDbTheme, toDbTheme } from '../domain/status.js';
import type { AppSettings } from '../domain/types.js';
import type { Settings } from '../generated/prisma/client.js';
import { CLEANUP_DEFAULTS } from './cleanup-days.js';
import type { AppSettingsInput } from './settings.schemas.js';

const DEFAULTS: AppSettings = { dailyBidGoal: 100, theme: 'dark', ...CLEANUP_DEFAULTS };

function toApi(row: Settings): AppSettings {
  return {
    dailyBidGoal: row.dailyBidGoal,
    theme: fromDbTheme(row.theme),
    draftExpireDays: row.draftExpireDays,
    filesKeepDays: row.filesKeepDays,
    appliedFilesKeepDays: row.appliedFilesKeepDays,
  };
}

export async function getSettings(userId: string): Promise<AppSettings> {
  const row = await prisma.settings.findUnique({ where: { userId } });
  return row ? toApi(row) : { ...DEFAULTS };
}

/**
 * `dailyBidGoal` is an administrator's setting; `theme` and the clean-up days
 * are the account's own.
 *
 * A non-admin's save keeps whatever goal is stored, whatever it sends. The
 * alternative — rejecting the whole request — would break the theme toggle,
 * which submits the entire settings object and has no business failing over a
 * field it never touched. The saved value comes back in the response, so a
 * client that tried anyway sees immediately that it did not take.
 *
 * A clean-up day left out of the request keeps its stored value (Prisma skips
 * an `undefined`); a new row starts at the defaults.
 */
export async function updateSettings(
  userId: string,
  input: AppSettingsInput,
  role: UserRole,
): Promise<AppSettings> {
  const theme = toDbTheme(input.theme);

  const existing = await prisma.settings.findUnique({
    where: { userId },
    select: { dailyBidGoal: true },
  });

  const dailyBidGoal =
    role === 'admin' ? input.dailyBidGoal : (existing?.dailyBidGoal ?? DEFAULTS.dailyBidGoal);
  const days = {
    draftExpireDays: input.draftExpireDays,
    filesKeepDays: input.filesKeepDays,
    appliedFilesKeepDays: input.appliedFilesKeepDays,
  };

  const row = await prisma.settings.upsert({
    where: { userId },
    create: { userId, dailyBidGoal, theme, ...days },
    update: { dailyBidGoal, theme, ...days },
  });

  return toApi(row);
}
