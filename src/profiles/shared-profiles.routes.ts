/**
 * Application Profiles shared with the signed-in User — read-only, except for
 * their Resume settings for "Make" (`/:id/prompts`, `/:id/template`): the
 * Resume prompt, cover letter prompt and Resume template, which the User may
 * edit and upload.
 * Distinct from `/api/profile` (legacy 1:1 stub) and `/api/admin/profiles`.
 */
import { Router } from 'express';
import { currentUserId, requireAuth } from '../auth/require-auth.js';
import { validate, type ValidatedRequest } from '../http/validate.js';
import {
  CreateProfileSchema,
  ProfileIdParamsSchema,
  type CreateProfileInput,
  type ProfileIdParams,
} from '../admin/profiles.schemas.js';
import * as profilesService from '../admin/profiles.service.js';
import { assertProfileAccess } from './profile-prompts.service.js';
import { z } from 'zod';
import { currentActor } from '../auth/actor.js';
import * as promptsService from './profile-prompts.service.js';
import * as avoidService from './profile-avoid.service.js';
import * as profileAiService from './profile-ai.service.js';
import { AI_PROVIDERS } from '../resume/providers/index.js';
import { isModelId } from '../ai-config/remote-models.js';
import * as defaultsService from './apply-defaults.service.js';
import * as learnedService from './learned-fields.service.js';
import * as questionsService from './question-groups.service.js';
import * as questionLive from './question-live.js';
import {
  JobSitePasswordSchema,
  BetarQuestionsQuerySchema,
  GenerateJobParamsSchema,
  GenerateJobResultSchema,
  GenerateNextQuerySchema,
  QuestionSaveSchema,
  type GenerateJobParams,
  type GenerateJobResultInput,
  type GenerateNextQuery,
  type QuestionSaveInput,
  QuestionAnswerSchema,
  QuestionCheckSchema,
  QuestionGenerateSchema,
  QuestionMergeSchema,
  QuestionMoveSchema,
  QuestionSplitSchema,
  type BetarQuestionsQuery,
  type QuestionAnswerInput,
  type QuestionCheckInput,
  type QuestionGenerateInput,
  type QuestionMergeInput,
  type QuestionMoveInput,
  type QuestionSplitInput,
  LearnedBatchSchema,
  LearnedParamsSchema,
  LearnedPatchSchema,
  LearnedQuerySchema,
  SaveApplyDefaultsSchema,
  SavedAnswerParamsSchema,
  SavedAnswerSchema,
  VersionParamsSchema,
  type LearnedBatchInput,
  type LearnedParams,
  type LearnedQuery,
  type SaveApplyDefaultsInput,
  type SavedAnswerInput,
  type SavedAnswerParams,
  type VersionParams,
} from './apply-defaults.schemas.js';
import multer from 'multer';
import { BadRequestError } from '../http/errors.js';
import { contentDisposition } from '../http/content-disposition.js';

export const sharedProfilesRouter: Router = Router();

sharedProfilesRouter.use(requireAuth);

sharedProfilesRouter.get('/', async (req, res) => {
  const actor = currentActor(req);
  // A Profile token sees its own Profile and nothing else of its account.
  if (actor.profileId) {
    res.json([await profilesService.getProfile(actor.profileId)].map((detail) => ({ ...detail, sharedWith: [] })));
    return;
  }
  res.json(await profilesService.listSharedWith(currentUserId(req)));
});

/**
 * A bidder edits a Profile they work on (the desktop app's Profile page): the
 * same fields as the admin's form — personal, contact, links, experience,
 * education, job-form and EEO answers. Who may use the Profile (shares,
 * tokens) and deleting it stay on the admin routes.
 */
sharedProfilesRouter.put(
  '/:id',
  validate({ params: ProfileIdParamsSchema, body: CreateProfileSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<CreateProfileInput, ProfileIdParams>;
    const actor = currentActor(req);
    await profilesService.assertCanEdit(actor, valid.params.id);
    const detail = await profilesService.updateProfile(valid.params.id, valid.body);
    res.json({ ...detail, sharedWith: [] });
  },
);

/**
 * A Profile's own Resume settings for "Make": Resume template (required),
 * Resume prompt (one step) or Step 1 and Step 2 prompts (two steps), and
 * cover letter prompt (optional). Readable and
 * editable by an admin and by every User the Profile is shared with. See
 * `profile-prompts.service.ts`.
 */
sharedProfilesRouter.get('/:id/prompts', validate({ params: ProfileIdParamsSchema }), async (req, res) => {
  const { id } = (req as ValidatedRequest<unknown, ProfileIdParams>).valid.params;
  res.json(await promptsService.getProfileSettings(currentActor(req), id));
});

const promptField = z.string().max(promptsService.MAX_PROMPT_LENGTH, 'That prompt is too long.').nullable().optional();
const UpdateProfileSettingsSchema = z.object({
  resumePrompt: promptField,
  // Two steps: Step 1 (the information the Resume needs) and Step 2 (the Resume).
  resumeStep1Prompt: promptField,
  resumeStep2Prompt: promptField,
  coverLetterPrompt: promptField,
  resumeTemplateId: z.string().trim().min(1).max(200).optional(),
});
type UpdateProfileSettingsInput = z.infer<typeof UpdateProfileSettingsSchema>;

sharedProfilesRouter.put(
  '/:id/prompts',
  validate({ params: ProfileIdParamsSchema, body: UpdateProfileSettingsSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<UpdateProfileSettingsInput, ProfileIdParams>;
    res.json(await promptsService.updateProfileSettings(currentActor(req), valid.params.id, valid.body));
  },
);

/**
 * A Profile's own AI, model and effort with the user's API key (Prompts &
 * Template), over the user's My API keys choice. Same access as the prompts.
 */
sharedProfilesRouter.get('/:id/ai', validate({ params: ProfileIdParamsSchema }), async (req, res) => {
  const { id } = (req as ValidatedRequest<unknown, ProfileIdParams>).valid.params;
  res.json(await profileAiService.getProfileAi(currentActor(req), id));
});

const ModelPickSchema = z.object({
  model: z.string().refine(isModelId, 'Not a model id.').nullable().optional(),
  effort: z.enum(['none', 'low', 'medium', 'high']).nullable().optional(),
});
const ProfileAiSchema = z.object({
  ai: z.enum(AI_PROVIDERS).nullable().optional(),
  models: z.partialRecord(z.enum(AI_PROVIDERS), ModelPickSchema).optional(),
  make: z.boolean().optional(),
});

sharedProfilesRouter.put('/:id/ai', validate({ params: ProfileIdParamsSchema, body: ProfileAiSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ProfileAiSchema>, ProfileIdParams>;
  res.json(await profileAiService.updateProfileAi(currentActor(req), valid.params.id, valid.body));
});

/**
 * A Profile's "Avoid" lists — roles and companies the scraper extension does
 * not save for it. Same access as the prompts. See `profile-avoid.service.ts`.
 */
sharedProfilesRouter.get('/:id/avoid', validate({ params: ProfileIdParamsSchema }), async (req, res) => {
  const { id } = (req as ValidatedRequest<unknown, ProfileIdParams>).valid.params;
  res.setHeader('Cache-Control', 'no-store');
  res.json(await avoidService.getAvoidLists(currentActor(req), id));
});

const avoidList = z
  .array(z.string().max(avoidService.MAX_AVOID_ENTRY_LENGTH, 'An entry is too long (100 characters at most).'))
  .max(avoidService.MAX_AVOID_ENTRIES, 'Too many entries (300 at most).')
  .optional();
const UpdateAvoidListsSchema = z.object({ avoidRoles: avoidList, avoidCompanies: avoidList });
type UpdateAvoidListsInput = z.infer<typeof UpdateAvoidListsSchema>;

sharedProfilesRouter.put(
  '/:id/avoid',
  validate({ params: ProfileIdParamsSchema, body: UpdateAvoidListsSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<UpdateAvoidListsInput, ProfileIdParams>;
    res.json(await avoidService.updateAvoidLists(currentActor(req), valid.params.id, valid.body));
  },
);

/** A new Resume template (.docx, the `template` field) for this Profile, made its template. */
const templateUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

sharedProfilesRouter.post(
  '/:id/template',
  validate({ params: ProfileIdParamsSchema }),
  templateUpload.single('template'),
  async (req, res) => {
    const { id } = (req as ValidatedRequest<unknown, ProfileIdParams>).valid.params;
    if (!req.file?.buffer?.length) throw new BadRequestError('No template was uploaded. Send a .docx as the `template` field.');
    res.json(
      await promptsService.uploadProfileTemplate(currentActor(req), id, {
        // multer reads the name as latin1; browsers send UTF-8.
        originalName: Buffer.from(req.file.originalname, 'latin1').toString('utf8'),
        bytes: req.file.buffer,
      }),
    );
  },
);

/** The Profile's current Resume template, to download, edit in Word and upload again. */
sharedProfilesRouter.get('/:id/template', validate({ params: ProfileIdParamsSchema }), async (req, res) => {
  const { id } = (req as ValidatedRequest<unknown, ProfileIdParams>).valid.params;
  const { name, bytes } = await promptsService.profileTemplateFile(currentActor(req), id);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  res.setHeader('Content-Disposition', contentDisposition('attachment', name));
  res.send(bytes);
});

/**
 * Shared answer defaults for application forms (betaR's Defaults page): the
 * versioned document, its History, saved answers and the job-site password.
 * Same access as the prompts. See `apply-defaults.service.ts`.
 */
sharedProfilesRouter.get('/:id/apply-defaults', validate({ params: ProfileIdParamsSchema }), async (req, res) => {
  const { id } = (req as ValidatedRequest<unknown, ProfileIdParams>).valid.params;
  res.json(await defaultsService.getApplyDefaults(currentActor(req), id));
});

sharedProfilesRouter.put(
  '/:id/apply-defaults',
  validate({ params: ProfileIdParamsSchema, body: SaveApplyDefaultsSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<SaveApplyDefaultsInput, ProfileIdParams>;
    res.json(await defaultsService.saveApplyDefaults(currentActor(req), valid.params.id, valid.body));
  },
);

sharedProfilesRouter.get('/:id/apply-defaults/history', validate({ params: ProfileIdParamsSchema }), async (req, res) => {
  const { id } = (req as ValidatedRequest<unknown, ProfileIdParams>).valid.params;
  res.json(await defaultsService.listHistory(currentActor(req), id));
});

sharedProfilesRouter.post(
  '/:id/apply-defaults/restore/:version',
  validate({ params: VersionParamsSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<unknown, VersionParams>;
    res.json(await defaultsService.restoreVersion(currentActor(req), valid.params.id, valid.params.version));
  },
);

sharedProfilesRouter.post(
  '/:id/apply-defaults/saved',
  validate({ params: ProfileIdParamsSchema, body: SavedAnswerSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<SavedAnswerInput, ProfileIdParams>;
    res.json(await defaultsService.addSavedAnswer(currentActor(req), valid.params.id, valid.body));
  },
);

sharedProfilesRouter.delete(
  '/:id/apply-defaults/saved/:savedId',
  validate({ params: SavedAnswerParamsSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<unknown, SavedAnswerParams>;
    await defaultsService.deleteSavedAnswer(currentActor(req), valid.params.id, valid.params.savedId);
    res.status(204).end();
  },
);

/**
 * Study: the questions auto apply met on each job site's forms while Study was on for it
 * (betaR sends each page's), listed as possible Q&A for the site. See learned-fields.service.ts.
 */
sharedProfilesRouter.get(
  '/:id/apply-defaults/learned',
  validate({ params: ProfileIdParamsSchema, query: LearnedQuerySchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<unknown, ProfileIdParams, LearnedQuery>;
    res.setHeader('Cache-Control', 'no-store');
    res.json(await learnedService.listLearned(currentActor(req), valid.params.id, valid.query.site));
  },
);

sharedProfilesRouter.post(
  '/:id/apply-defaults/learned',
  validate({ params: ProfileIdParamsSchema, body: LearnedBatchSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<LearnedBatchInput, ProfileIdParams>;
    res.json(await learnedService.addLearned(currentActor(req), valid.params.id, valid.body));
  },
);

sharedProfilesRouter.patch(
  '/:id/apply-defaults/learned/:learnedId',
  validate({ params: LearnedParamsSchema, body: LearnedPatchSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<{ dismissed: boolean }, LearnedParams>;
    res.json(await learnedService.setDismissed(currentActor(req), valid.params.id, valid.params.learnedId, valid.body.dismissed));
  },
);

sharedProfilesRouter.delete(
  '/:id/apply-defaults/learned/:learnedId',
  validate({ params: LearnedParamsSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<unknown, LearnedParams>;
    await learnedService.deleteLearned(currentActor(req), valid.params.id, valid.params.learnedId);
    res.status(204).end();
  },
);

sharedProfilesRouter.get('/:id/job-site-password', validate({ params: ProfileIdParamsSchema }), async (req, res) => {
  const { id } = (req as ValidatedRequest<unknown, ProfileIdParams>).valid.params;
  res.setHeader('Cache-Control', 'no-store');
  res.json(await defaultsService.getJobSitePassword(currentActor(req), id));
});

sharedProfilesRouter.put(
  '/:id/job-site-password',
  validate({ params: ProfileIdParamsSchema, body: JobSitePasswordSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<{ password: string }, ProfileIdParams>;
    res.json(await defaultsService.setJobSitePassword(currentActor(req), valid.params.id, valid.body.password));
  },
);

/**
 * Question groups (QUESTION-GROUPS-PLAN.md): every question Study met, grouped, with this
 * Profile's answers (Edit Profile → Questions); betaR downloads the answers. See
 * question-groups.service.ts.
 */
sharedProfilesRouter.get('/:id/questions', validate({ params: ProfileIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, ProfileIdParams>;
  res.setHeader('Cache-Control', 'no-store');
  res.json(await questionsService.listQuestions(currentActor(req), valid.params.id));
});

sharedProfilesRouter.get(
  '/:id/questions/betar',
  validate({ params: ProfileIdParamsSchema, query: BetarQuestionsQuerySchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<unknown, ProfileIdParams, BetarQuestionsQuery>;
    res.setHeader('Cache-Control', 'no-store');
    res.json(await questionsService.forBetar(currentActor(req), valid.params.id, valid.query.version));
  },
);

sharedProfilesRouter.put('/:id/questions/answer', validate({ params: ProfileIdParamsSchema, body: QuestionAnswerSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<QuestionAnswerInput, ProfileIdParams>;
  res.json(await questionsService.setAnswer(currentActor(req), valid.params.id, valid.body));
});

sharedProfilesRouter.put('/:id/questions/check', validate({ params: ProfileIdParamsSchema, body: QuestionCheckSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<QuestionCheckInput, ProfileIdParams>;
  res.json(await questionsService.setChecked(currentActor(req), valid.params.id, valid.body));
});

sharedProfilesRouter.post('/:id/questions/move', validate({ params: ProfileIdParamsSchema, body: QuestionMoveSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<QuestionMoveInput, ProfileIdParams>;
  res.json(await questionsService.moveGroup(currentActor(req), valid.params.id, valid.body));
});

sharedProfilesRouter.post('/:id/questions/merge', validate({ params: ProfileIdParamsSchema, body: QuestionMergeSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<QuestionMergeInput, ProfileIdParams>;
  res.json(await questionsService.mergeGroups(currentActor(req), valid.params.id, valid.body));
});

sharedProfilesRouter.post('/:id/questions/split', validate({ params: ProfileIdParamsSchema, body: QuestionSplitSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<QuestionSplitInput, ProfileIdParams>;
  res.json(await questionsService.splitGroup(currentActor(req), valid.params.id, valid.body));
});

sharedProfilesRouter.post('/:id/questions/generate', validate({ params: ProfileIdParamsSchema, body: QuestionGenerateSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<QuestionGenerateInput, ProfileIdParams>;
  res.json(await questionsService.generate(currentActor(req), valid.params.id, valid.body));
});

sharedProfilesRouter.post('/:id/questions/generate/cancel', validate({ params: ProfileIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, ProfileIdParams>;
  res.json(await questionsService.cancelGenerate(currentActor(req), valid.params.id));
});

/**
 * Phase 2 (QUESTION-GROUPS-PLAN): betaR on the Profile's token takes Generate parts for its AI tab
 * and sends the answers back; saves answers from its Autofill window; and holds the live stream.
 */
sharedProfilesRouter.get(
  '/:id/questions/generate/next',
  validate({ params: ProfileIdParamsSchema, query: GenerateNextQuerySchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<unknown, ProfileIdParams, GenerateNextQuery>;
    res.setHeader('Cache-Control', 'no-store');
    res.json(await questionsService.nextGenerateJob(currentActor(req), valid.params.id, valid.query.worker));
  },
);

sharedProfilesRouter.post(
  '/:id/questions/generate/:jobId/result',
  validate({ params: GenerateJobParamsSchema, body: GenerateJobResultSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<GenerateJobResultInput, GenerateJobParams>;
    res.json(await questionsService.finishGenerateJob(currentActor(req), valid.params.id, valid.params.jobId, valid.body));
  },
);

sharedProfilesRouter.post('/:id/questions/save', validate({ params: ProfileIdParamsSchema, body: QuestionSaveSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<QuestionSaveInput, ProfileIdParams>;
  res.json(await questionsService.saveFromBetar(currentActor(req), valid.params.id, valid.body));
});

sharedProfilesRouter.get('/:id/questions/live', validate({ params: ProfileIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, ProfileIdParams>;
  await assertProfileAccess(currentActor(req), valid.params.id);
  questionLive.openStream(res, valid.params.id);
});

sharedProfilesRouter.get(
  '/:id',
  validate({ params: ProfileIdParamsSchema }),
  async (req, res) => {
    const { id } = (req as ValidatedRequest<unknown, ProfileIdParams>).valid.params;
    const actor = currentActor(req);
    // A token was already held to its own Profile by `assertTokenRoute`; an
    // admin may open any Profile here too (the desktop app's Profile page).
    if (actor.profileId || actor.role === 'admin') {
      res.json({ ...(await profilesService.getProfile(id)), sharedWith: [] });
      return;
    }
    res.json(await profilesService.getSharedWith(currentUserId(req), id));
  },
);
