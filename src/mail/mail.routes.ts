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
 *   GET    /api/mail/u/:token                        → unsubscribe page (no session; PLAN.md §6)
 *   POST   /api/mail/u/:token                        → one-click unsubscribe (RFC 8058) or the page's button
 */
import express, { Router } from 'express';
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

// One-click unsubscribe (PLAN.md §6): the signed link in an email's List-Unsubscribe header. No session.
const page = (title: string, text: string, form = '') =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>` +
  `<body style="margin:0;padding:40px 16px;font-family:Arial,Helvetica,sans-serif;background:#f9fafb;color:#1f2937;">` +
  `<div style="max-width:440px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:24px;">` +
  `<h1 style="font-size:20px;margin:0 0 12px 0;">${title}</h1><p style="margin:0 0 16px 0;line-height:1.5;">${text}</p>${form}</div></body></html>`;

mailRouter.get('/u/:token', async (req, res) => {
  const { readUnsubscribeToken } = await import('../upwork/mail-inbox.js');
  const claim = readUnsubscribeToken(String(req.params.token ?? ''));
  res.setHeader('Cache-Control', 'no-store');
  if (!claim) {
    res.status(404).type('html').send(page('Link not valid', 'This unsubscribe link is not valid. Reply to the email and ask not to be emailed again.'));
    return;
  }
  res.type('html').send(
    page(
      'Unsubscribe',
      'Press the button and the sender will be told not to email you again.',
      `<form method="post"><button type="submit" style="padding:10px 18px;font-size:15px;border:0;border-radius:6px;background:#111827;color:#fff;cursor:pointer;">Unsubscribe</button></form>`,
    ),
  );
});

mailRouter.post('/u/:token', express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
  const { noteUnsubscribe, readUnsubscribeToken } = await import('../upwork/mail-inbox.js');
  const claim = readUnsubscribeToken(String(req.params.token ?? ''));
  const done = claim ? await noteUnsubscribe(claim).catch(() => false) : false;
  res.setHeader('Cache-Control', 'no-store');
  res.status(done ? 200 : 404).type('html').send(
    done
      ? page('Unsubscribed', 'Done. The sender has been told not to email you again.')
      : page('Link not valid', 'This unsubscribe link is not valid. Reply to the email and ask not to be emailed again.'),
  );
});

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
