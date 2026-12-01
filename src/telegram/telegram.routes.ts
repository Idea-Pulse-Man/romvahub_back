/**
 * Telegram alerts (alerts.ts: what is sent; link.ts: a Profile's person).
 *
 *   GET    /api/telegram/profiles/:profileId          → { bot, connected, name, alerts }
 *   POST   /api/telegram/profiles/:profileId/connect  → { url, until }: the bot's one-time link
 *   POST   /api/telegram/profiles/:profileId/test     → a test line to the person
 *   PUT    /api/telegram/profiles/:profileId/alerts   → save which alerts are sent
 *   DELETE /api/telegram/profiles/:profileId          → disconnect
 *   POST   /api/telegram/need-you  { bidId, reason, why? }        betaR: auto apply left this application for the person
 *   POST   /api/telegram/ai        { worker, site, problem }      betaR: its ChatGPT for form questions cannot be used
 *                                                                 (problem: its words), or works again (null)
 */
import { Router } from 'express';
import { z } from 'zod';
import { currentActor } from '../auth/actor.js';
import { requireAuth } from '../auth/require-auth.js';
import { validate, type ValidatedRequest } from '../http/validate.js';
import { aiProblem, aiWorks, needYouApply, type AlertSwitches } from './alerts.js';
import * as link from './link.js';

export const telegramRouter: Router = Router();
telegramRouter.use(requireAuth);

const ProfileParams = z.object({ profileId: z.string().uuid() });
type ProfileParams = z.infer<typeof ProfileParams>;

telegramRouter.get('/profiles/:profileId', validate({ params: ProfileParams }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, ProfileParams>;
  res.json(await link.profileTelegram(currentActor(req), valid.params.profileId));
});

telegramRouter.post('/profiles/:profileId/connect', validate({ params: ProfileParams }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, ProfileParams>;
  res.json(await link.connectLink(currentActor(req), valid.params.profileId));
});

telegramRouter.post('/profiles/:profileId/test', validate({ params: ProfileParams }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, ProfileParams>;
  await link.sendTest(currentActor(req), valid.params.profileId);
  res.json({ sent: true });
});

const SwitchesSchema = z
  .object({
    signout: z.boolean(),
    limited: z.boolean(),
    page: z.boolean(),
    needYouApply: z.boolean(),
    dryRun: z.boolean(),
    submitOff: z.boolean(),
    needYouResume: z.boolean(),
  })
  .partial();

telegramRouter.put('/profiles/:profileId/alerts', validate({ params: ProfileParams, body: SwitchesSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<Partial<AlertSwitches>, ProfileParams>;
  res.json(await link.saveSwitches(currentActor(req), valid.params.profileId, valid.body));
});

telegramRouter.delete('/profiles/:profileId', validate({ params: ProfileParams }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, ProfileParams>;
  await link.disconnect(currentActor(req), valid.params.profileId);
  res.status(204).send();
});

const NeedYouSchema = z.object({
  bidId: z.string().uuid(),
  reason: z.string().min(1).max(4000),
  why: z.enum(['dry-run', 'submit-off']).nullable().optional(),
});
type NeedYouBody = z.infer<typeof NeedYouSchema>;

telegramRouter.post('/need-you', validate({ body: NeedYouSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<NeedYouBody>;
  res.json({ sent: await needYouApply(currentActor(req), valid.body) });
});

const AiSchema = z.object({
  worker: z.string().min(1).max(200),
  site: z.enum(['chatgpt', 'claude', 'gemini', 'deepseek']),
  problem: z.string().max(4000).nullable(),
});
type AiBody = z.infer<typeof AiSchema>;

telegramRouter.post('/ai', validate({ body: AiSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<AiBody>;
  const { worker, site, problem } = valid.body;
  // A Profile token's (betaR's): about its own Profile only.
  const profileId = currentActor(req).profileId;
  if (!profileId) {
    res.json({ sent: false });
    return;
  }
  if (problem === null) {
    await aiWorks(worker, site, profileId);
    res.json({ sent: false });
    return;
  }
  res.json({ sent: await aiProblem({ profileId, worker, site, reason: problem }) });
});
