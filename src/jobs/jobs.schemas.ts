import { z } from 'zod';

export const ParseJobSchema = z.object({
  url: z.url('Must be a valid URL.').max(2048),
});

export type ParseJobInput = z.infer<typeof ParseJobSchema>;

/**
 * `POST /api/jobs/check`: what the application form has so far. Every field is
 * optional — the check answers with whatever the fields given can tell.
 */
export const CheckJobSchema = z.object({
  jobUrl: z.string().trim().max(2048).optional(),
  company: z.string().trim().max(200).optional(),
  jobDescription: z.string().max(60_000).optional(),
  notes: z.string().max(20_000).optional(),
});

export type CheckJobInput = z.infer<typeof CheckJobSchema>;
