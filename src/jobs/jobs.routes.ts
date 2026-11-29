import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../env.js';
import { requireAuth } from '../auth/require-auth.js';
import { validate, type ValidatedRequest } from '../http/validate.js';
import { CheckJobSchema, ParseJobSchema, type CheckJobInput, type ParseJobInput } from './jobs.schemas.js';
import * as jobsService from './jobs.service.js';
import { checkJob, PLATFORMS } from './job-check.js';

export const jobsRouter: Router = Router();

jobsRouter.use(requireAuth);

/**
 * The only route that makes the server issue outbound requests, so it is the
 * only one where a bored client costs someone else bandwidth. The limit is well
 * above what filling in a form needs and well below what a scraper wants.
 */
const parseLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  message: {
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many job URLs parsed. Please wait a minute and try again.',
    },
  },
});

jobsRouter.post('/parse', parseLimiter, validate({ body: ParseJobSchema }), async (req, res) => {
  const { url } = (req as ValidatedRequest<ParseJobInput>).valid.body;
  res.json(await jobsService.parseJobUrl(url));
});

/**
 * The job check of a posting not yet saved — the application form shows it as
 * the fields fill in. Nothing is fetched or stored: it reads only what is sent.
 */
jobsRouter.post('/check', validate({ body: CheckJobSchema }), (req, res) => {
  const body = (req as ValidatedRequest<CheckJobInput>).valid.body;
  const result = checkJob(body);
  res.json({
    ...(result.platform ? { platform: result.platform } : {}),
    viaRecruiter: result.viaRecruiter,
    ...(result.recruiterName ? { recruiterName: result.recruiterName } : {}),
    ...(result.clientName ? { clientName: result.clientName } : {}),
    reasons: result.reasons,
  });
});

/** Every apply platform the check can name: the form's picker. */
jobsRouter.get('/platforms', (_req, res) => {
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.json(PLATFORMS);
});
