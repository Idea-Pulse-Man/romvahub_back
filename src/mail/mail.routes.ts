/**
 * Outlook mail (see `mail.service.ts`).
 *
 *   GET    /api/mail/settings                        → the Microsoft app (admin)
 *   PUT    /api/mail/settings                        → save it (admin)
 *   GET    /api/mail/profiles/:profileId             → connected mailbox + recent emails acted on
 *   POST   /api/mail/profiles/:profileId/connect     → { url } to Microsoft's sign-in
 *   POST   /api/mail/profiles/:profileId/check       → read the mailbox now
 *   DELETE /api/mail/profiles/:profileId             → disconnect
 *   GET    /api/mail/outlook/callback                → Microsoft's redirect back (no session needed)
 *   GET    /api/mail/google/settings                 → the Google app for Gmail sign-in (admin, 2026-12-19)
 *   PUT    /api/mail/google/settings                 → save it (admin)
 *   GET    /api/mail/google/callback                 → Google's redirect back (no session needed)
 *   GET    /api/mail/code?since=&wait=&profileId=    → an emailed code or link (betaR)
 */
import { Router } from 'express';
import { z } from 'zod';
import { currentActor } from '../auth/actor.js';
import { requireAdmin, requireAuth } from '../auth/require-auth.js';
import { validate, type ValidatedRequest } from '../http/validate.js';
import * as mail from './mail.service.js';
import * as google from './google.js';
import { verifyState } from './oauth-state.js';

const GoogleSettingsSchema = z.object({
  clientId: z.string().trim().max(300),
  /** Left out or empty: the saved secret stays. */
  clientSecret: z.string().trim().max(500).optional(),
});

const ProfileParamsSchema = z.object({ profileId: z.string().uuid() });
type ProfileParams = z.infer<typeof ProfileParamsSchema>;

const ConnectBodySchema = z.object({ returnPath: z.string().max(300).optional() });
type ConnectBody = z.infer<typeof ConnectBodySchema>;

const CodeQuerySchema = z.object({
  profileId: z.string().uuid().optional(),
  /** When the form asked for the code (ISO); codes received before it are old ones. */
  since: z.iso.datetime({ offset: true }).optional(),
  /** Seconds to wait for it: betaR asks again after each empty answer. */
  wait: z.coerce.number().int().min(0).max(40).default(25),
});
type CodeQuery = z.infer<typeof CodeQuerySchema>;

export const mailRouter: Router = Router();

mailRouter.get('/outlook/callback', async (req, res) => {
  res.redirect(302, await mail.finishConnect(req.query as Record<string, unknown>));
});

mailRouter.get('/google/callback', async (req, res) => {
  const state = verifyState(String(req.query.state ?? ''));
  if (!state || state.kind !== 'upwork') {
    res.redirect(302, `${mail.safeOrigin(undefined)}/upwork/profile/mail?mail=error&service=Gmail&message=${encodeURIComponent('The sign-in took too long or came from elsewhere. Try again.')}`);
    return;
  }
  const { finishGoogleConnect } = await import('../upwork/upwork-mailboxes.js');
  res.redirect(302, await finishGoogleConnect(state, req.query as Record<string, unknown>));
});

mailRouter.get('/google/settings', requireAuth, requireAdmin, async (_req, res) => {
  res.json(await google.getGoogleSettings());
});

mailRouter.put('/google/settings', requireAuth, requireAdmin, validate({ body: GoogleSettingsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof GoogleSettingsSchema>>;
  res.json(await google.saveGoogleSettings(valid.body));
});

mailRouter.get('/settings', requireAuth, requireAdmin, async (_req, res) => {
  res.json(await mail.getSettings());
});

mailRouter.put('/settings', requireAuth, requireAdmin, validate({ body: mail.MailSettingsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<mail.MailSettingsInput>;
  res.json(await mail.saveSettings(valid.body));
});

mailRouter.get('/code', requireAuth, validate({ query: CodeQuerySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, unknown, CodeQuery>;
  const since = valid.query.since ? new Date(valid.query.since) : new Date(Date.now() - 5 * 60_000);
  res.json(
    await mail.takeCode(currentActor(req), {
      ...(valid.query.profileId ? { profileId: valid.query.profileId } : {}),
      since,
      waitMs: valid.query.wait * 1000,
    }),
  );
});

mailRouter.get('/profiles/:profileId', requireAuth, validate({ params: ProfileParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, ProfileParams>;
  res.json(await mail.profileMail(currentActor(req), valid.params.profileId));
});

mailRouter.post(
  '/profiles/:profileId/connect',
  requireAuth,
  validate({ params: ProfileParamsSchema, body: ConnectBodySchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<ConnectBody, ProfileParams>;
    const origin = req.get('origin') ?? (req.get('referer') ? new URL(req.get('referer')!).origin : undefined);
    res.json(await mail.connectUrl(currentActor(req), valid.params.profileId, origin, valid.body.returnPath));
  },
);

mailRouter.post('/profiles/:profileId/check', requireAuth, validate({ params: ProfileParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, ProfileParams>;
  res.json(await mail.checkNow(currentActor(req), valid.params.profileId));
});

mailRouter.delete('/profiles/:profileId', requireAuth, validate({ params: ProfileParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, ProfileParams>;
  await mail.disconnect(currentActor(req), valid.params.profileId);
  res.status(204).end();
});
