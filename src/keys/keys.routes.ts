import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { currentUserId, requireAuth } from '../auth/require-auth.js';
import { ForbiddenError, NotFoundError } from '../http/errors.js';
import { validate, type ValidatedRequest } from '../http/validate.js';
import { prisma } from '../prisma.js';
import { AI_PROVIDERS } from '../resume/providers/index.js';
import * as keys from '../upwork/service-keys.js';
import { KEY_SERVICE_VALUES } from '../upwork/upwork.schemas.js';
import {
  KEY_FINDS,
  SHARE_WITH,
  choicesView,
  chooseKey,
  controlsAnyArea,
  hasKeysPage,
  loadPerson,
  shareChoices,
  usableKeys,
  type KeyPerson,
} from './key-access.js';

/**
 * Every user's own API keys, for both areas (`/api/me`), and an admin's view of
 * the keys of the users they control (`/api/admin/keys`). Plan 1.5.
 *
 *   GET    /api/me/keys                     own keys (last 4, credits, share, last use), the keys
 *                                           usable per area, the picks, the share choices, the Remote AI
 *   PUT    /api/me/keys/:service            { key, accountEmail?, shareWith? } saved after its service accepts it
 *   PATCH  /api/me/keys/:service            { shareWith?, finds? } who else uses it (an admin of the area);
 *                                           Prospeo: what a search asks for (email or phone)
 *   DELETE /api/me/keys/:service
 *   POST   /api/me/keys/:service/refresh    reads its credits again
 *   PUT    /api/me/key-choices/:service     { keyId | null } the key used for this service
 *   PUT    /api/me/remote-ai                { ai | null } the AI of romva's Resumes for this user
 *   GET    /api/me/usable-keys?area=&service=  the keys a search may pick (own, provided, users')
 *
 *   GET    /api/admin/keys                  the users this admin controls, with their keys
 *   PUT    /api/admin/keys/:userId/:service { key, accountEmail? }
 *   DELETE /api/admin/keys/:userId/:service
 *   POST   /api/admin/keys/:userId/:service/refresh
 *
 * The website's sign-in only: a Profile token (altv, betaR) or an Upwork token
 * (betaU) is refused. A key is never in an answer: only its last 4 characters.
 */
export const meKeysRouter: Router = Router();
export const adminKeysRouter: Router = Router();

const websiteOnly: RequestHandler = (req, _res, next) => {
  if (req.user?.profileId || req.user?.upworkTokenId) {
    next(new ForbiddenError('Keys are managed on the website only.'));
    return;
  }
  next();
};

meKeysRouter.use(requireAuth, websiteOnly);

const ServiceParams = z.object({ service: z.enum(KEY_SERVICE_VALUES) });
const SaveKeyBody = z.object({
  key: z.string().trim().min(8, 'This key is too short.').max(500),
  accountEmail: z.email().max(200).nullish(),
  shareWith: z.enum(SHARE_WITH).nullish(),
});
const ShareBody = z
  .object({ shareWith: z.enum(SHARE_WITH).optional(), finds: z.enum(KEY_FINDS).optional() })
  .refine((body) => body.shareWith || body.finds, 'Nothing to change.');
const ChoiceBody = z.object({ keyId: z.uuid().nullable() });
const RemoteAiBody = z.object({ ai: z.enum(AI_PROVIDERS).nullable() });
const UsableQuery = z.object({ area: z.enum(['remote', 'upwork']), service: z.enum(KEY_SERVICE_VALUES).optional() });

type Service = keys.KeyService;

async function myKeys(userId: string) {
  const person = await loadPerson(userId);
  const [own, remote, upwork, choices, row] = await Promise.all([
    keys.keysView(userId),
    usableKeys(userId, 'remote'),
    usableKeys(userId, 'upwork'),
    choicesView(userId),
    prisma.user.findUnique({ where: { id: userId }, select: { remoteAi: true } }),
  ]);
  return {
    keys: own,
    usable: { remote, upwork },
    choices,
    shareChoices: person ? shareChoices(person) : ['me'],
    remoteAi: row?.remoteAi ?? null,
    areas: { remote: person?.remote ?? 'none', upwork: person?.upwork ?? 'none' },
  };
}

meKeysRouter.get('/keys', async (req, res) => {
  res.json(await myKeys(currentUserId(req)));
});

meKeysRouter.put('/keys/:service', validate({ params: ServiceParams, body: SaveKeyBody }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof SaveKeyBody>, { service: Service }>;
  res.json(await keys.saveKey(currentUserId(req), valid.params.service, valid.body));
});

meKeysRouter.patch('/keys/:service', validate({ params: ServiceParams, body: ShareBody }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ShareBody>, { service: Service }>;
  const userId = currentUserId(req);
  let view = valid.body.shareWith ? await keys.shareKey(userId, valid.params.service, valid.body.shareWith) : null;
  if (valid.body.finds) view = await keys.setFinds(userId, valid.params.service, valid.body.finds);
  res.json(view);
});

meKeysRouter.delete('/keys/:service', validate({ params: ServiceParams }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { service: Service }>;
  await keys.removeKey(currentUserId(req), valid.params.service);
  res.status(204).end();
});

meKeysRouter.post('/keys/:service/refresh', validate({ params: ServiceParams }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { service: Service }>;
  res.json(await keys.refreshKey(currentUserId(req), valid.params.service));
});

meKeysRouter.put('/key-choices/:service', validate({ params: ServiceParams, body: ChoiceBody }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ChoiceBody>, { service: Service }>;
  res.json(await chooseKey(currentUserId(req), valid.params.service, valid.body.keyId));
});

meKeysRouter.put('/remote-ai', validate({ body: RemoteAiBody }), async (req, res) => {
  const { ai } = (req as ValidatedRequest<z.infer<typeof RemoteAiBody>>).valid.body;
  await prisma.user.update({ where: { id: currentUserId(req) }, data: { remoteAi: ai } });
  res.json({ remoteAi: ai });
});

meKeysRouter.get('/usable-keys', validate({ query: UsableQuery }), async (req, res) => {
  const { area, service } = (req as ValidatedRequest<unknown, unknown, z.infer<typeof UsableQuery>>).valid.query;
  res.json(await usableKeys(currentUserId(req), area, service));
});

// ------------------------------------------------------------------ the admin's Keys page

adminKeysRouter.use(requireAuth, websiteOnly);

/** The admin making the request; 403 without the Keys page (the Super Admin's switch is off). */
async function keysAdmin(req: Request): Promise<KeyPerson> {
  const actor = await loadPerson(currentUserId(req));
  if (!actor || !hasKeysPage(actor)) {
    throw new ForbiddenError('Only the Super Admin, or an admin the Super Admin allowed, controls users’ API keys.');
  }
  return actor;
}

/** A user this admin controls; 404 for anyone else (not theirs to know of). */
async function controlled(actor: KeyPerson, userId: string): Promise<KeyPerson> {
  const target = await loadPerson(userId);
  if (!target || !controlsAnyArea(actor, target)) throw new NotFoundError('No such account.');
  return target;
}

const UserServiceParams = z.object({ userId: z.uuid('Not a valid user id.'), service: z.enum(KEY_SERVICE_VALUES) });
const AdminSaveBody = z.object({
  key: z.string().trim().min(8, 'This key is too short.').max(500),
  accountEmail: z.email().max(200).nullish(),
});

adminKeysRouter.get('/', async (req, res) => {
  const actor = await keysAdmin(req);
  const ids = (await prisma.user.findMany({ select: { id: true }, orderBy: { createdAt: 'asc' } })).map((row) => row.id);
  const users = [];
  for (const id of ids) {
    const target = await loadPerson(id);
    if (!target || !controlsAnyArea(actor, target)) continue;
    users.push({
      id: target.id,
      name: target.name,
      email: target.email,
      remote: target.remote,
      upwork: target.upwork,
      keys: (await keys.keysView(target.id)).filter((key) => key.saved),
    });
  }
  res.json({ users });
});

adminKeysRouter.put('/:userId/:service', validate({ params: UserServiceParams, body: AdminSaveBody }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof AdminSaveBody>, { userId: string; service: Service }>;
  const target = await controlled(await keysAdmin(req), valid.params.userId);
  // The owner's share stays theirs to choose: an admin saves the key, not who it is shared with.
  res.json(await keys.saveKey(target.id, valid.params.service, { key: valid.body.key, accountEmail: valid.body.accountEmail }));
});

adminKeysRouter.delete('/:userId/:service', validate({ params: UserServiceParams }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { userId: string; service: Service }>;
  const target = await controlled(await keysAdmin(req), valid.params.userId);
  await keys.removeKey(target.id, valid.params.service);
  res.status(204).end();
});

adminKeysRouter.post('/:userId/:service/refresh', validate({ params: UserServiceParams }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { userId: string; service: Service }>;
  const target = await controlled(await keysAdmin(req), valid.params.userId);
  res.json(await keys.refreshKey(target.id, valid.params.service));
});
