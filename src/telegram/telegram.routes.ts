/**
 * Telegram alerts (alerts.ts: what is sent; link.ts: a Profile's person).
 *
 *   GET    /api/telegram/profiles/:profileId          → { bot, connected, name, alerts }
 *   POST   /api/telegram/profiles/:profileId/connect  → { url, until }: the bot's one-time link
 *   POST   /api/telegram/profiles/:profileId/test     → a test line to the person
 *   PUT    /api/telegram/profiles/:profileId/alerts   → save which alerts are sent
 *   DELETE /api/telegram/profiles/:profileId          → disconnect
 *   POST   /api/telegram/need-you  { bidId, reason, why? }        betaR: auto apply left this application for the person
 *   POST   /api/telegram/ai        { worker, site, problem, profileId? }
 *          betaR, and the romva hub app's ChatGPT sign-in bot: an AI cannot be used on this computer
 *          (problem: its words, "ChatGPT is not signed in…"), or works again (null)
 *   POST   /api/telegram/sign-in   { worker, site, stopped, profileId? }
 *          the romva hub app's sign-in bot stopped: "need you chatgpt sign-in: it asks for a code"
 *
 * `profileId`: only from an account's sign-in (the app's Account mode); a Profile token is about its own Profile.
 */
import { Router } from 'express';
import { z } from 'zod';
import { currentActor, type Actor } from '../auth/actor.js';
import { requireAuth, requireSuperAdmin } from '../auth/require-auth.js';
import { validate, type ValidatedRequest } from '../http/validate.js';
import { assertProfileAccess } from '../profiles/profile-prompts.service.js';
import { aiProblem, aiWorks, computerProfile, needYouApply, signInStopped, type AlertSwitches } from './alerts.js';
import * as link from './link.js';
import * as superAdmin from './super-admin.js';

export const telegramRouter: Router = Router();
telegramRouter.use(requireAuth);

const ProfileParams = z.object({ profileId: z.string().uuid() });
type ProfileParams = z.infer<typeof ProfileParams>;

/** A bot's token from @BotFather. */
export const BotTokenSchema = z.object({ token: z.string().trim().min(20, 'This is not a bot token.').max(200) });
type BotToken = z.infer<typeof BotTokenSchema>;

/** The Profile's own bot, or a new token for it. */
telegramRouter.put('/profiles/:profileId/bot', validate({ params: ProfileParams, body: BotTokenSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<BotToken, ProfileParams>;
  res.json(await link.saveProfileBot(currentActor(req), valid.params.profileId, valid.body.token));
});

telegramRouter.delete('/profiles/:profileId/bot', validate({ params: ProfileParams }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, ProfileParams>;
  res.json(await link.removeProfileBot(currentActor(req), valid.params.profileId));
});

// ---------------------------------------------------------------------------- Super Admin → Telegram bots

const BotParams = z.object({ id: z.string().uuid() });
type BotParams = z.infer<typeof BotParams>;

telegramRouter.get('/bots', requireSuperAdmin, async (_req, res) => {
  res.json(await superAdmin.botsOverview());
});

telegramRouter.post('/bots/:id/test', requireSuperAdmin, validate({ params: BotParams }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, BotParams>;
  res.json(await superAdmin.testBot(valid.params.id));
});

telegramRouter.put('/bots/:id/token', requireSuperAdmin, validate({ params: BotParams, body: BotTokenSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<BotToken, BotParams>;
  await superAdmin.replaceBotToken(valid.params.id, valid.body.token);
  res.json(await superAdmin.botsOverview());
});

telegramRouter.patch(
  '/bots/:id',
  requireSuperAdmin,
  validate({ params: BotParams, body: z.object({ enabled: z.boolean() }) }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<{ enabled: boolean }, BotParams>;
    await superAdmin.setBotEnabled(valid.params.id, valid.body.enabled);
    res.json(await superAdmin.botsOverview());
  },
);

telegramRouter.delete('/bots/:id', requireSuperAdmin, validate({ params: BotParams }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, BotParams>;
  await superAdmin.removeBot(valid.params.id);
  res.json(await superAdmin.botsOverview());
});

const AssignSchema = z.object({ kind: z.enum(['profile', 'user']), id: z.string().uuid(), botId: z.string().uuid().nullable() });

telegramRouter.put('/assign', requireSuperAdmin, validate({ body: AssignSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof AssignSchema>>;
  await superAdmin.assignBot(valid.body);
  res.json(await superAdmin.botsOverview());
});

const GlobalSwitchesSchema = z.object({
  remote: z.record(z.string(), z.boolean()).optional(),
  upwork: z.record(z.string(), z.boolean()).optional(),
});

telegramRouter.put('/switches', requireSuperAdmin, validate({ body: GlobalSwitchesSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof GlobalSwitchesSchema>>;
  res.json(await superAdmin.saveGlobalSwitches(valid.body));
});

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

const Worker = z.string().min(1).max(200);
const Site = z.enum(['chatgpt', 'claude', 'gemini', 'deepseek', 'grok']);

/**
 * Whose alert it is: a Profile token's own Profile (betaR, Romva Apply, the app
 * with tokens), else — the romva hub app signed in with an account — the Profile
 * named, or that computer's (its Start window's), when this account may see it.
 * Null: nobody's, nothing is sent.
 */
async function alertProfile(actor: Actor, named: string | undefined, worker: string): Promise<string | null> {
  if (actor.profileId) return actor.profileId;
  const profileId = named ?? (await computerProfile(worker));
  if (!profileId) return null;
  await assertProfileAccess(actor, profileId);
  return profileId;
}

const AiSchema = z.object({
  worker: Worker,
  site: Site,
  problem: z.string().max(4000).nullable(),
  profileId: z.string().uuid().optional(),
});
type AiBody = z.infer<typeof AiSchema>;

telegramRouter.post('/ai', validate({ body: AiSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<AiBody>;
  const { worker, site, problem } = valid.body;
  const profileId = await alertProfile(currentActor(req), valid.body.profileId, worker);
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

const SignInSchema = z.object({
  worker: Worker,
  site: Site,
  /** Why the sign-in bot stopped: "it asks for a password", "it asks for a code…". */
  stopped: z.string().min(1).max(2000),
  profileId: z.string().uuid().optional(),
});
type SignInBody = z.infer<typeof SignInSchema>;

telegramRouter.post('/sign-in', validate({ body: SignInSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<SignInBody>;
  const { worker, site, stopped } = valid.body;
  const profileId = await alertProfile(currentActor(req), valid.body.profileId, worker);
  res.json({ sent: profileId ? await signInStopped({ profileId, worker, site, reason: stopped }) : false });
});
