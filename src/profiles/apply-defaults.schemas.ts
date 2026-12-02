import { z } from 'zod';

/**
 * The shared answer defaults document (schema 1), as betaR writes it. The
 * server keeps it as one JSON value per Profile; these rules only bound it
 * (sizes, shapes), so a newer betaR can add keys without a server change.
 *
 *   personal  form-only changes to the Profile's own details ({ preferredName })
 *   allSites  the common answers, by group ({ questions: { workAuthorized: "Yes" } })
 *   qa        default questions and answers for every site
 *   sites     per job site: auto-submit switch, Study (learn its forms' questions) and the
 *             answers that differ there
 */

/** The largest document kept (JSON text). */
export const MAX_DEFAULTS_BYTES = 256 * 1024;

const Key = z.string().min(1).max(80).regex(/^[A-Za-z0-9_.-]+$/, 'Only letters, digits, "_", "." and "-" in a key.');
/** An answer: text, or the choices of a "tick all that apply" question. */
export const AnswerValueSchema = z.union([z.string().max(4000), z.array(z.string().max(300)).max(50)]);

export const ApplyDefaultsDocSchema = z
  .object({
    schema: z.literal(1),
    personal: z.record(Key, z.string().max(500)).default({}),
    allSites: z.record(Key, z.record(Key, AnswerValueSchema)).default({}),
    qa: z
      .array(
        z
          .object({
            id: Key,
            question: z.string().trim().min(1).max(600),
            answer: AnswerValueSchema,
            /** Words that recognize the question on a form (a regular expression), for the built-in ones. */
            match: z.string().max(600).optional(),
          })
          .loose(),
      )
      .max(500)
      .default([]),
    sites: z
      .record(
        Key,
        z
          .object({
            autoSubmit: z.enum(['on', 'dry', 'off']),
            /** Study: auto apply keeps the questions it meets on this site's forms (learned fields). */
            study: z.boolean().optional(),
            answers: z.record(Key, AnswerValueSchema).default({}),
          })
          .loose(),
      )
      .default({}),
  })
  .loose();

export type ApplyDefaultsDoc = z.infer<typeof ApplyDefaultsDocSchema>;

export const SaveApplyDefaultsSchema = z.object({
  /** The version the change was made on (0: there was none yet). */
  baseVersion: z.number().int().min(0),
  defaults: ApplyDefaultsDocSchema,
  /** What changed, in words, for History. */
  summary: z.string().trim().max(300).default(''),
  /** The computer that saved it ("chrome · 0fde9aef"). */
  computer: z.string().trim().max(80).default(''),
});
export type SaveApplyDefaultsInput = z.infer<typeof SaveApplyDefaultsSchema>;

export const SavedAnswerSchema = z.object({
  question: z.string().trim().min(1).max(600),
  answer: AnswerValueSchema,
  site: z.string().trim().max(40).default(''),
  computer: z.string().trim().max(80).default(''),
});
export type SavedAnswerInput = z.infer<typeof SavedAnswerSchema>;

export const JobSitePasswordSchema = z.object({
  /** "" removes it. */
  password: z.string().max(128),
});

export const VersionParamsSchema = z.object({
  id: z.uuid('Not a valid profile id.'),
  version: z.coerce.number().int().min(1),
});
export type VersionParams = z.infer<typeof VersionParamsSchema>;

export const SavedAnswerParamsSchema = z.object({
  id: z.uuid('Not a valid profile id.'),
  savedId: z.uuid('Not a valid saved answer id.'),
});
export type SavedAnswerParams = z.infer<typeof SavedAnswerParamsSchema>;

/** A job site's id, as betaR names it ("workday", "greenhouse"… "other"). */
const SiteId = z.string().trim().min(1).max(40).regex(/^[a-z0-9_-]+$/, 'Not a job site.');

/** One question auto apply met on a form (Study). */
export const LearnedFieldSchema = z.object({
  question: z.string().trim().min(1).max(600),
  element: z.string().trim().max(40).default(''),
  options: z.array(z.string().max(300)).max(60).default([]),
  required: z.boolean().default(false),
  /** What betaR put in (a string or a list of choices); empty when it was left empty. */
  answer: AnswerValueSchema.default(''),
  /** Where that answer came from, in words ("Q&A", "ChatGPT"…). */
  source: z.string().trim().max(60).default(''),
  /** The form's step (page) it was on: 1, 2, 3… (0 = not known), and the step's title (betaR 2.6.0). */
  step: z.number().int().min(0).max(50).default(0),
  stepTitle: z.string().trim().max(120).default(''),
});

/** The questions of one page of a form, from betaR while Study is on for its site. */
export const LearnedBatchSchema = z.object({
  site: SiteId,
  /** The application ("Acme — Backend Engineer"). */
  job: z.string().trim().max(200).default(''),
  fields: z.array(LearnedFieldSchema).min(1).max(80),
});
export type LearnedBatchInput = z.infer<typeof LearnedBatchSchema>;

export const LearnedQuerySchema = z.object({ site: SiteId.optional() });
export type LearnedQuery = z.infer<typeof LearnedQuerySchema>;

export const LearnedParamsSchema = z.object({
  id: z.uuid('Not a valid profile id.'),
  learnedId: z.uuid('Not a valid learned field id.'),
});
export type LearnedParams = z.infer<typeof LearnedParamsSchema>;

export const LearnedPatchSchema = z.object({ dismissed: z.boolean() });
