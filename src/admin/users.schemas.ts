import { z } from 'zod';
import { UserRoleSchema } from '../auth/auth.schemas.js';
import { AreaLevelSchema } from '../auth/access.js';
import { PAGE_KEYS, PageKeySchema } from '../auth/pages.js';

const PASSWORD = z
  .string()
  .min(12, 'Password must be at least 12 characters.')
  .max(200, 'Password must be at most 200 characters.');

export const UserAccountStatusSchema = z.enum(['active', 'suspended']);

/**
 * Creating a platform User (login account). Credentials only — Profiles are a
 * separate concept and are not filled in here. New accounts start `active`.
 *
 * Access per area (`remote`, `upwork`: none / user / admin). Left out, the new
 * account is a User of the creator's area. `role` is the older way to say the
 * Remote level. Only the Super Admin gives Admin.
 */
export const CreateUserSchema = z.object({
  email: z.email('Must be a valid email address.').max(254),
  password: PASSWORD,
  role: UserRoleSchema.optional(),
  remote: AreaLevelSchema.optional(),
  upwork: AreaLevelSchema.optional(),
});

/**
 * Every field optional: change email, set a new password, change account
 * status (active / suspended), or the access per area (`remote`, `upwork`;
 * `role` is the older way to say the Remote level). The Super Admin sets any
 * level; an area's Admin gives or takes User in that area only. Nobody
 * changes their own access or the Super Admin's.
 */
export const UpdateUserSchema = z
  .object({
    email: z.email('Must be a valid email address.').max(254).optional(),
    password: PASSWORD.optional(),
    status: UserAccountStatusSchema.optional(),
    role: UserRoleSchema.optional(),
    remote: AreaLevelSchema.optional(),
    upwork: AreaLevelSchema.optional(),
    /** The Super Admin only: this admin may see, manage and use their users' API keys. */
    canControlKeys: z.boolean().optional(),
    /** Every page still being built that is on for this account (the whole list; left out: unchanged). */
    pages: z.array(PageKeySchema).max(PAGE_KEYS.length * 2).optional(),
    /** Upwork Users only (the Super Admin or an Upwork Admin): sees only their own finds, no live updates from others. */
    restricted: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Supply at least one of email, password, status, remote, upwork, canControlKeys, pages or restricted.',
  });

export const UserIdParamsSchema = z.object({ id: z.uuid('Not a valid user id.') });

/** Replace which application Profiles are shared with one User account. */
export const SetUserSharedProfilesSchema = z.object({
  profileIds: z.array(z.uuid('Not a valid profile id.')).max(500),
});

export type CreateUserInput = z.infer<typeof CreateUserSchema>;
export type UpdateUserInput = z.infer<typeof UpdateUserSchema>;
export type UserIdParams = z.infer<typeof UserIdParamsSchema>;
export type SetUserSharedProfilesInput = z.infer<typeof SetUserSharedProfilesSchema>;
export type UserAccountStatus = z.infer<typeof UserAccountStatusSchema>;
