import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { currentUserId, requireAuth } from '../auth/require-auth.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../http/errors.js';
import { validate, type ValidatedRequest } from '../http/validate.js';
import { prisma } from '../prisma.js';
import { AI_PROVIDERS } from '../resume/providers/index.js';
import { remoteDefaultModels, serverAiProvider } from '../ai-config/ai-config.service.js';
import { REMOTE_EFFORT_CHOICES, isModelId, remotePicks, withRemotePick } from '../ai-config/remote-models.js';
import { modelsForUser } from '../ai/key-models.js';
import type { Prisma } from '../generated/prisma/client.js';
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
 *   PUT    /api/me/keys/:service            { key, accountEmail?, shareWith?, keyId?, add? } saved after its
 *                                           service accepts it: replaces `keyId` (else the default key), or
 *                                           with `add` is one more key of the service (several may be saved)
 *   PATCH  /api/me/keys/:service            { shareWith?, finds?, defaultKeyId? } who else uses the service's keys
 *                                           (an admin of the area); Prospeo: what a search asks for (email or
 *                                           phone); the key used first (the others take over when it fails)
 *   DELETE /api/me/keys/:service?keyId=     that key, else the default one
 *   POST   /api/me/keys/:service/refresh?keyId=  reads its credits again
 *   PUT    /api/me/key-choices/:service     { keyId | null } the key used for this service
 *   PUT    /api/me/remote-ai                { ai | null } the AI of romva's Resumes for this user
 *   GET    /api/me/remote-ai/models/:ai     the models the user's key for that AI can use (else the default)
 *   PUT    /api/me/remote-ai/models/:ai     { model?, effort? } (null: the default) that AI's model and effort
 *   GET    /api/me/usable-keys?area=&service=  the keys a search may pick (own, provided, users')
 *
 *   GET    /api/admin/keys                  the users this admin controls, with their keys
 *   PUT    /api/admin/keys/:userId/:service { key, accountEmail?, keyId?, add? }
 *   PATCH  /api/admin/keys/:userId/:service { defaultKeyId }
 *   DELETE /api/admin/keys/:userId/:service?keyId=
 *   POST   /api/admin/keys/:userId/:service/refresh?keyId=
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
  keyId: z.uuid().nullish(),
  add: z.boolean().nullish(),
});
const ShareBody = z
  .object({ shareWith: z.enum(SHARE_WITH).optional(), finds: z.enum(KEY_FINDS).optional(), defaultKeyId: z.uuid().optional() })
  .refine((body) => body.shareWith || body.finds || body.defaultKeyId, 'Nothing to change.');
/** Which of the service's keys (several may be saved); left out: the default one. */
export const KeyIdQuery = z.object({ keyId: z.uuid('Not a valid key id.').optional() });
const ChoiceBody = z.object({ keyId: z.uuid().nullable() });
const RemoteAiBody = z.object({ ai: z.enum(AI_PROVIDERS).nullable() });
const RemoteAiParams = z.object({ ai: z.enum(AI_PROVIDERS) });
const RemoteModelBody = z.object({
  model: z.string().refine(isModelId, 'Not a model id.').nullable().optional(),
  effort: z.enum(['none', 'low', 'medium', 'high']).nullable().optional(),
});
const UsableQuery = z.object({ area: z.enum(['remote', 'upwork']), service: z.enum(KEY_SERVICE_VALUES).optional() });

type Service = keys.KeyService;

async function myKeys(userId: string) {
  const person = await loadPerson(userId);
  const [own, remote, upwork, choices, row] = await Promise.all([
    keys.keysView(userId),
    usableKeys(userId, 'remote'),
    usableKeys(userId, 'upwork'),
    choicesView(userId),
    prisma.user.findUnique({ where: { id: userId }, select: { remoteAi: true, remoteAiModels: true } }),
  ]);
  return {
    keys: own,
    usable: { remote, upwork },
    choices,
    shareChoices: person ? shareChoices(person) : ['me'],
    remoteAi: row?.remoteAi ?? null,
    // The model and effort of the user's own key, per AI (null: the default), for every Profile without its own.
    remoteModels: remotePicks(row?.remoteAiModels),
    remoteDefaults: await remoteDefaultModels(),
    remoteEfforts: REMOTE_EFFORT_CHOICES,
    serverAi: await serverAiProvider(),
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
  if (valid.body.defaultKeyId) view = await keys.makeDefault(userId, valid.params.service, valid.body.defaultKeyId);
  res.json(view);
});

meKeysRouter.delete('/keys/:service', validate({ params: ServiceParams, query: KeyIdQuery }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { service: Service }, z.infer<typeof KeyIdQuery>>;
  await keys.removeKey(currentUserId(req), valid.params.service, valid.query.keyId);
  res.status(204).end();
});

meKeysRouter.post('/keys/:service/refresh', validate({ params: ServiceParams, query: KeyIdQuery }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { service: Service }, z.infer<typeof KeyIdQuery>>;
  res.json(await keys.refreshKey(currentUserId(req), valid.params.service, valid.query.keyId));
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

meKeysRouter.get('/remote-ai/models/:ai', validate({ params: RemoteAiParams }), async (req, res) => {
  const { ai } = (req as ValidatedRequest<unknown, z.infer<typeof RemoteAiParams>>).valid.params;
  const defaults = await remoteDefaultModels();
  res.json({ ai, ...(await modelsForUser(currentUserId(req), 'remote', ai, [defaults[ai]])) });
});

meKeysRouter.put('/remote-ai/models/:ai', validate({ params: RemoteAiParams, body: RemoteModelBody }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof RemoteModelBody>, z.infer<typeof RemoteAiParams>>;
  const { ai } = valid.params;
  const { effort } = valid.body;
  if (effort && !REMOTE_EFFORT_CHOICES[ai].includes(effort)) throw new BadRequestError(`${ai} takes no "${effort}" effort.`);
  const userId = currentUserId(req);
  const row = await prisma.user.findUnique({ where: { id: userId }, select: { remoteAiModels: true } });
  const next = withRemotePick(row?.remoteAiModels, ai, valid.body);
  await prisma.user.update({ where: { id: userId }, data: { remoteAiModels: next as unknown as Prisma.InputJsonValue } });
  res.json({ remoteModels: remotePicks(next) });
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
  keyId: z.uuid().nullish(),
  add: z.boolean().nullish(),
});
const AdminDefaultBody = z.object({ defaultKeyId: z.uuid() });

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
  const { key, accountEmail, keyId, add } = valid.body;
  res.json(await keys.saveKey(target.id, valid.params.service, { key, accountEmail, keyId, add }));
});

adminKeysRouter.patch('/:userId/:service', validate({ params: UserServiceParams, body: AdminDefaultBody }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof AdminDefaultBody>, { userId: string; service: Service }>;
  const target = await controlled(await keysAdmin(req), valid.params.userId);
  res.json(await keys.makeDefault(target.id, valid.params.service, valid.body.defaultKeyId));
});

adminKeysRouter.delete('/:userId/:service', validate({ params: UserServiceParams, query: KeyIdQuery }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { userId: string; service: Service }, z.infer<typeof KeyIdQuery>>;
  const target = await controlled(await keysAdmin(req), valid.params.userId);
  await keys.removeKey(target.id, valid.params.service, valid.query.keyId);
  res.status(204).end();
});

adminKeysRouter.post('/:userId/:service/refresh', validate({ params: UserServiceParams, query: KeyIdQuery }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { userId: string; service: Service }, z.infer<typeof KeyIdQuery>>;
  const target = await controlled(await keysAdmin(req), valid.params.userId);
  res.json(await keys.refreshKey(target.id, valid.params.service, valid.query.keyId));
});
