import { z } from 'zod';
import { domainOf, linkedinUrl } from './contact-text.js';

/** Longest job description kept: the rest is cut, so one job cannot fill the database. */
export const MAX_DESCRIPTION = 20_000;

const text = (max: number) =>
  z
    .string()
    .trim()
    .transform((value) => value.slice(0, max))
    .nullish();
const count = z.number().int().min(0).max(1_000_000).nullish();
const money = z.number().min(0).max(100_000_000).nullish();

/** One scraped Upwork job (the betaU extension). Only `upworkId`, `url` and `title` are required. */
export const UpworkJobInputSchema = z.object({
  /** Upwork's job id: the `~01…` in the job's link (with or without the `~`). */
  upworkId: z
    .string()
    .trim()
    .regex(/^~?[0-9a-z]{6,40}$/i, 'Not an Upwork job id.')
    .transform((value) => (value.startsWith('~') ? value : `~${value}`)),
  url: z.url().max(1000),
  title: z.string().trim().min(1, 'The job has no title.').transform((value) => value.slice(0, 500)),
  description: z
    .string()
    .nullish()
    .transform((value) => (value ?? '').trim().slice(0, MAX_DESCRIPTION)),
  category: text(200),
  skills: z
    .array(z.string().trim().min(1).max(100))
    .max(60)
    .nullish()
    .transform((value) => [...new Set(value ?? [])]),
  experienceLevel: text(100),
  duration: text(100),
  workload: text(100),
  locationLimit: text(300),
  postedAt: z.iso.datetime({ offset: true }).nullish(),
  payType: z.enum(['hourly', 'fixed']).nullish(),
  hourlyMin: money,
  hourlyMax: money,
  fixedBudget: money,
  proposals: text(50),
  interviewing: count,
  invitesSent: count,
  connects: count,
  clientCountry: text(100),
  clientCity: text(100),
  clientRating: z.number().min(0).max(5).nullish(),
  clientReviews: count,
  clientSpent: money,
  clientHires: count,
  clientJobsPosted: count,
  clientHireRate: z.number().int().min(0).max(100).nullish(),
  clientPaymentVerified: z.boolean().nullish(),
  clientMemberSince: text(50),
  clientName: text(50),
  clientCompany: text(100),
  clientAvgHourly: money,
  clientHours: z.number().int().min(0).max(1_000_000_000).nullish(),
  clientIndustry: text(100),
  clientCompanySize: text(100),
  source: z.enum(['page', 'watch']).nullish(),
});

export const SaveUpworkJobsSchema = z.object({
  jobs: z.array(UpworkJobInputSchema).min(1).max(50),
});

export const UpworkJobStatusSchema = z.enum(['new', 'saved', 'applied', 'skipped']);

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');

export const ListUpworkJobsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: UpworkJobStatusSchema.optional(),
  payType: z.enum(['hourly', 'fixed']).optional(),
  /** Scraped on or after / before or on (the date, in `tz`). */
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  verified: z.enum(['true', 'false']).optional(),
  /** Upwork Admin: one user's jobs. */
  userId: z.uuid().optional(),
  /** `true`: the jobs in the Trash (removed for good 5 days after they were deleted). */
  trash: z.enum(['true', 'false']).optional(),
  sort: z.enum(['newest', 'oldest', 'posted', 'budget', 'spent']).default('newest'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  tz: z.string().max(60).default('America/New_York'),
});

export const UpdateUpworkJobSchema = z
  .object({
    status: UpworkJobStatusSchema.optional(),
    notes: z.string().max(5000).nullable().optional(),
  })
  .refine((value) => value.status !== undefined || value.notes !== undefined, {
    message: 'Supply status or notes.',
  });

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => value || null);
const website = optional(300)
  .refine((value) => value === null || domainOf(value) !== null, 'Not a website.')
  .transform((value) => (value && !/^https?:\/\//i.test(value) ? `https://${value}` : value));
const email = optional(200).refine((value) => value === null || z.email().safeParse(value).success, 'Not an email address.');
const phone = optional(40).refine(
  (value) => value === null || (/^[+(\d][\d\s().x/+-]*$/i.test(value) && value.replace(/\D/g, '').length >= 7),
  'Not a phone number.',
);
const linkedin = (kind: 'in' | 'company') =>
  optional(300)
    .refine((value) => value === null || linkedinUrl(value, kind) !== null, `Not a LinkedIn link (linkedin.com/${kind}/…).`)
    .transform((value) => (value ? linkedinUrl(value, kind) : null));

/** Find contact. Nothing filled in: Easy find, from what the job says. */
export const FindContactSchema = z.object({
  name: optional(100),
  company: optional(100),
  website,
  city: optional(100),
  country: optional(100),
});

/** The contact typed in by hand: it replaces the one saved. */
export const SaveContactSchema = z.object({
  name: optional(100),
  title: optional(100),
  email,
  phone,
  linkedin: linkedin('in'),
  company: optional(100),
  website,
  companyEmail: email,
  companyPhone: phone,
  companyLinkedin: linkedin('company'),
});

export const DeleteUpworkJobsSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(500),
});

export const UpworkJobIdParamsSchema = z.object({ id: z.uuid('Not a valid job id.') });

export const CreateUpworkTokenSchema = z.object({
  /** The Upwork user whose jobs the token saves. */
  userId: z.uuid(),
  label: z.string().trim().max(100).default(''),
  expiresInDays: z.coerce.number().int().min(1).max(365).default(90),
});

export const UpworkTokenIdParamsSchema = z.object({ id: z.uuid('Not a valid token id.') });

export const UpworkDashboardQuerySchema = z.object({
  /** How many days the per-day chart covers. */
  days: z.coerce.number().int().min(7).max(90).default(30),
  userId: z.uuid().optional(),
  tz: z.string().max(60).default('America/New_York'),
});

export type UpworkJobInput = z.infer<typeof UpworkJobInputSchema>;
export type SaveUpworkJobsInput = z.infer<typeof SaveUpworkJobsSchema>;
export type ListUpworkJobsQuery = z.infer<typeof ListUpworkJobsQuerySchema>;
export type UpdateUpworkJobInput = z.infer<typeof UpdateUpworkJobSchema>;
export type FindContactInput = z.infer<typeof FindContactSchema>;
export type SaveContactInput = z.infer<typeof SaveContactSchema>;
export type DeleteUpworkJobsInput = z.infer<typeof DeleteUpworkJobsSchema>;
export type CreateUpworkTokenInput = z.infer<typeof CreateUpworkTokenSchema>;
export type UpworkDashboardQuery = z.infer<typeof UpworkDashboardQuerySchema>;
