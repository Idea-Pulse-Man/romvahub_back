import { Router, type Request } from 'express';
import { requireArea, requireAuth } from '../auth/require-auth.js';
import { BadRequestError, NotFoundError, UnauthorizedError } from '../http/errors.js';
import { validate, type ValidatedRequest } from '../http/validate.js';
import {
  CreateUpworkTokenSchema,
  DeleteUpworkJobsSchema,
  FindContactSchema,
  ListUpworkJobsQuerySchema,
  SaveContactSchema,
  SaveUpworkJobsSchema,
  UpdateUpworkJobSchema,
  UpworkDashboardQuerySchema,
  UpworkJobIdParamsSchema,
  UpworkTokenIdParamsSchema,
  type CreateUpworkTokenInput,
  type DeleteUpworkJobsInput,
  type FindContactInput,
  type ListUpworkJobsQuery,
  type SaveContactInput,
  type SaveUpworkJobsInput,
  type UpdateUpworkJobInput,
  type UpworkDashboardQuery,
} from './upwork.schemas.js';
import * as upwork from './upwork.service.js';
import * as tokens from './upwork-tokens.js';
import { contactServices } from './contact-sources.js';

/**
 * The Upwork area (`/api/upwork`), for accounts with Upwork access:
 *
 *   POST   /jobs           { jobs: [...] } from the betaU extension: added, or updated when the user has it
 *   GET    /jobs           the list (own jobs; the Upwork Admin: everyone's, or `userId`); `trash=true`: the Trash
 *   GET    /jobs/ids       the Upwork ids this user already has, the Trash too (the extension skips them)
 *   GET    /jobs/:id       one job, in full
 *   PATCH  /jobs/:id       { status?, notes? }
 *   DELETE /jobs/:id       moves it to the Trash (removed for good 5 days later)
 *   POST   /jobs/:id/contact/find  { name?, company?, website?, city?, country? } looks for the client's
 *                          contact, in the background
 *   PUT    /jobs/:id/contact  the contact typed in by hand (all empty: removed)
 *   GET    /contact-services  the sources Find contact can use
 *   POST   /jobs/delete    { ids } moves several to the Trash
 *   POST   /jobs/restore   { ids } puts them back from the Trash
 *   POST   /jobs/purge     { ids } deletes jobs in the Trash for good, now
 *   GET    /dashboard      the Upwork Dashboard's numbers
 *   GET    /users          (Upwork Admin) the users to filter by
 *   GET    /token          with an Upwork token (betaU): whose it is, until when it works
 *   GET    /tokens         (Upwork Admin) every Upwork token
 *   POST   /tokens         (Upwork Admin) { userId, label?, expiresInDays } → the new token, shown this once
 *   DELETE /tokens/:id     (Upwork Admin) revoked: it stops working at once
 *
 * An Upwork token opens only POST /jobs, GET /jobs/ids and GET /token (`upwork-tokens.ts`).
 */
export const upworkRouter: Router = Router();
upworkRouter.use(requireAuth, requireArea('upwork'));

function actor(req: Request): upwork.UpworkActor {
  if (!req.user) throw new UnauthorizedError('Authentication required.');
  return { id: req.user.id, upwork: req.user.upwork };
}

function checkTz(tz: string): void {
  if (!upwork.validTimeZone(tz)) throw new BadRequestError(`Unknown time zone "${tz}".`);
}

upworkRouter.post('/jobs', validate({ body: SaveUpworkJobsSchema }), async (req, res) => {
  const body = (req as ValidatedRequest<SaveUpworkJobsInput>).valid.body;
  res.json(await upwork.saveJobs(actor(req), body));
});

upworkRouter.get('/jobs', validate({ query: ListUpworkJobsQuerySchema }), async (req, res) => {
  const query = (req as ValidatedRequest<unknown, unknown, ListUpworkJobsQuery>).valid.query;
  checkTz(query.tz);
  res.json(await upwork.listJobs(actor(req), query));
});

upworkRouter.get('/jobs/ids', async (req, res) => {
  res.json(await upwork.ownIds(actor(req)));
});

upworkRouter.post('/jobs/delete', validate({ body: DeleteUpworkJobsSchema }), async (req, res) => {
  const { ids } = (req as ValidatedRequest<DeleteUpworkJobsInput>).valid.body;
  res.json(await upwork.trashJobs(actor(req), ids));
});

upworkRouter.post('/jobs/restore', validate({ body: DeleteUpworkJobsSchema }), async (req, res) => {
  const { ids } = (req as ValidatedRequest<DeleteUpworkJobsInput>).valid.body;
  res.json(await upwork.restoreJobs(actor(req), ids));
});

upworkRouter.post('/jobs/purge', validate({ body: DeleteUpworkJobsSchema }), async (req, res) => {
  const { ids } = (req as ValidatedRequest<DeleteUpworkJobsInput>).valid.body;
  res.json(await upwork.purgeJobs(actor(req), ids));
});

upworkRouter.get('/jobs/:id', validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { id } = (req as ValidatedRequest<unknown, { id: string }>).valid.params;
  res.json(await upwork.getJob(actor(req), id));
});

upworkRouter.patch(
  '/jobs/:id',
  validate({ params: UpworkJobIdParamsSchema, body: UpdateUpworkJobSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<UpdateUpworkJobInput, { id: string }>;
    res.json(await upwork.updateJob(actor(req), valid.params.id, valid.body));
  },
);

upworkRouter.post(
  '/jobs/:id/contact/find',
  validate({ params: UpworkJobIdParamsSchema, body: FindContactSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<FindContactInput, { id: string }>;
    res.status(202).json(await upwork.findJobContact(actor(req), valid.params.id, valid.body));
  },
);

upworkRouter.put(
  '/jobs/:id/contact',
  validate({ params: UpworkJobIdParamsSchema, body: SaveContactSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<SaveContactInput, { id: string }>;
    res.json(await upwork.saveJobContact(actor(req), valid.params.id, valid.body));
  },
);

upworkRouter.get('/contact-services', (_req, res) => {
  res.json(contactServices());
});

upworkRouter.delete('/jobs/:id', validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { id } = (req as ValidatedRequest<unknown, { id: string }>).valid.params;
  const { trashed } = await upwork.trashJobs(actor(req), [id]);
  if (trashed === 0) throw new NotFoundError('No such Upwork job (or it is already in the Trash).');
  res.status(204).end();
});

upworkRouter.get('/dashboard', validate({ query: UpworkDashboardQuerySchema }), async (req, res) => {
  const query = (req as ValidatedRequest<unknown, unknown, UpworkDashboardQuery>).valid.query;
  checkTz(query.tz);
  res.json(await upwork.dashboard(actor(req), query));
});

upworkRouter.get('/users', requireArea('upwork', 'admin'), async (_req, res) => {
  res.json(await upwork.listUpworkUsers());
});

upworkRouter.get('/token', async (req, res) => {
  if (!req.user?.upworkTokenId) throw new BadRequestError('Send an Upwork token.');
  res.json(await tokens.describeToken(req.user.upworkTokenId));
});

upworkRouter.get('/tokens', requireArea('upwork', 'admin'), async (_req, res) => {
  res.json(await tokens.listTokens());
});

upworkRouter.post(
  '/tokens',
  requireArea('upwork', 'admin'),
  validate({ body: CreateUpworkTokenSchema }),
  async (req, res) => {
    const body = (req as ValidatedRequest<CreateUpworkTokenInput>).valid.body;
    res.status(201).json(await tokens.createToken(actor(req).id, body));
  },
);

upworkRouter.delete(
  '/tokens/:id',
  requireArea('upwork', 'admin'),
  validate({ params: UpworkTokenIdParamsSchema }),
  async (req, res) => {
    const { id } = (req as ValidatedRequest<unknown, { id: string }>).valid.params;
    await tokens.revokeToken(id);
    res.status(204).end();
  },
);
