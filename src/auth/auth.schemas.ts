import { z } from 'zod';

/** The two halves of a credential, shared by login and admin-created accounts. */
export const CredentialsSchema = z.object({
  email: z.email('Must be a valid email address.').max(254),
  password: z
    .string()
    .min(12, 'Password must be at least 12 characters.')
    .max(200, 'Password must be at most 200 characters.'),
});

export const LoginSchema = z.object({
  email: z.email('Must be a valid email address.').max(254),
  // Deliberately not length-checked: the rule applies at account creation, and
  // echoing it back on login would confirm nothing useful to an attacker.
  password: z.string().min(1, 'Password is required.'),
});

/**
 * Which screens the account is offered. Sent with the user so the frontend can
 * draw the right navigation on the first paint rather than after a second call.
 *
/** The authenticator code that finishes the Super Admin's sign-in. */
export const MfaVerifySchema = z.object({
  challengeId: z.uuid(),
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app.'),
});

export const UserRoleSchema = z.enum(['user', 'admin']);

/** The public sign-up page: the account starts with no access until an admin gives it some. */
export const SignupSchema = CredentialsSchema.extend({
  name: z.string().trim().min(1, 'Enter your name.').max(120),
});

export const AuthUserSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  role: UserRoleSchema,
  superAdmin: z.boolean(),
  remote: z.enum(['none', 'user', 'admin']),
  upwork: z.enum(['none', 'user', 'admin']),
  createdAt: z.iso.datetime(),
});

export const AuthResponseSchema = z.object({
  user: AuthUserSchema,
  /**
   * Also set as httpOnly cookies for the website. Returned in the body so API
   * clients (Swagger, the Chrome scraper) can send `Authorization: Bearer …`
   * without reading cookies.
   */
  accessToken: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
});

export type Credentials = z.infer<typeof CredentialsSchema>;
export type LoginInput = z.infer<typeof LoginSchema>;
export type SignupInput = z.infer<typeof SignupSchema>;
export type MfaVerifyInput = z.infer<typeof MfaVerifySchema>;
export type UserRole = z.infer<typeof UserRoleSchema>;
