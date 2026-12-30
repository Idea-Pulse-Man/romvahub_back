import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { requireArea, requireAuth, requireSuperAdmin } from '../auth/require-auth.js';
import { BadRequestError, ForbiddenError, NotFoundError, UnauthorizedError } from '../http/errors.js';
import { validate, type ValidatedRequest } from '../http/validate.js';
import {
  AiTaskAnswerSchema,
  CvFileQuerySchema,
  CvOnSchema,
  MailActSchema,
  MailBoxDraftSchema,
  MailBoxParamsSchema,
  MailFileQuerySchema,
  MailFoldersQuerySchema,
  MailListParamsSchema,
  MailListQuerySchema,
  MailPlaceSchema,
  MailForwardSchema,
  MailReadAllSchema,
  MailReplyAiSchema,
  MailTrackPersonSchema,
  MailTrackQuerySchema,
  MailReplySchema,
  AiTaskFailedSchema,
  AiTaskParamsSchema,
  CreateUpworkTokenSchema,
  DeleteUpworkJobsSchema,
  FindAllContactsSchema,
  FindContactSchema,
  FindLinkedinSchema,
  GenerateStepSchema,
  KeyCapSchema,
  KeyIdQuery,
  StopSearchSchema,
  KeyParamsSchema,
  MethodsSchema,
  PortfolioSchema,
  PromptsSchema,
  ProposalNoteSchema,
  ProposalPicksSchema,
  ProposalUseLinksSchema,
  ProposalStepParamsSchema,
  StepTextSchema,
  RunAllSchema,
  MailKindSchema,
  CvFactsSchema,
  BidCvSchema,
  ResumeSchema,
  ShortMailSchema,
  ShortFilesSchema,
  JobPromptSchema,
  BidderSchema,
  BidderQuerySchema,
  BidderProfileSchema,
  AddMailboxSchema,
  AddBrowserMailboxSchema,
  BetamReportSchema,
  BetamInboxSchema,
  AutoFollowSchema,
  MailMarkParamsSchema,
  MailboxParamsSchema,
  WarmupSchema,
  SendGapSchema,
  MailTaskParamsSchema,
  MailTaskFailedSchema,
  OutlookConnectSchema,
  UpworkMailSettingsSchema,
  SignatureSchema,
  SignatureQuerySchema,
  NoMoreEmailSchema,
  MailStyleSchema,
  MailStyleChangeSchema,
  StyleParamsSchema,
  StyleChoiceSchema,
  GenerateHtmlSchema,
  HtmlEditSchema,
  RecolorSchema,
  TestMailSchema,
  BrandSchema,
  BrandParamsSchema,
  BrandStarSchema,
  MailImageSchema,
  MailImageParamsSchema,
  SitePictureSchema,
  BrandAiSchema,
  BlockAiSchema,
  MailAiParamsSchema,
  FollowUpTextSchema,
  FollowUpAiSchema,
  FollowUpSendSchema,
  ReplyAskSchema,
  ReplyTextSchema,
  ReplyMessageParamsSchema,
  ReplyQuestionSchema,
  ReplySessionParamsSchema,
  DraftSchema,
  DraftParamsSchema,
  DraftAiSchema,
  DraftSendSchema,
  FollowUpSchema,
  ApplySchema,
  MailToSchema,
  ListUpworkJobsQuerySchema,
  MarkPersonSchema,
  MergePersonSchema,
  MyUpworkSchema,
  PersonContactSchema,
  PersonParamsSchema,
  PersonCardSchema,
  PersonCardIdParamsSchema,
  DeletePersonCardsSchema,
  FindCardContactSchema,
  type PersonCardInput,
  type FindCardContactInput,
  SaveContactSchema,
  SaveKeySchema,
  SaveUpworkJobsSchema,
  QuickFindQuestionSchema,
  QuickFindNobodySchema,
  QuickFindRunSchema,
  UpdateUpworkJobSchema,
  UpworkDashboardQuerySchema,
  UpworkJobIdParamsSchema,
  ClientPersonSchema,
  ClientInfoSchema,
  UseClientMatchSchema,
  UpworkTokenIdParamsSchema,
  WatchBeatSchema,
  BetaULogsSchema,
  WorkClicksSchema,
  WorkFileQuerySchema,
  BetaULogFileQuerySchema,
  type CreateUpworkTokenInput,
  type DeleteUpworkJobsInput,
  type FindAllContactsInput,
  type FindContactInput,
  type FindLinkedinInput,
  type ListUpworkJobsQuery,
  type MyUpworkInput,
  type PersonContactInput,
  type SaveContactInput,
  type ClientInfoInput,
  type UseClientMatchInput,
  type SaveKeyInput,
  type SaveUpworkJobsInput,
  type UpdateUpworkJobInput,
  type UpworkJobInput,
  type UpworkDashboardQuery,
  type WatchBeatInput,
  type BetaULogsInput,
  type BetaULogFileQuery,
  type WorkClicksInput,
  type WorkFileQuery,
} from './upwork.schemas.js';
import * as upwork from './upwork.service.js';
import * as tokens from './upwork-tokens.js';
import * as keys from './service-keys.js';
import { saveUpworkChoices, upworkChoices } from './upwork-settings.js';
import { answerTask, failTask, nextTask, taskForBetaU } from './ai-tasks.js';
import { AI_KEY_SERVICE, AI_SITES, type AiSite } from '../ai/web-search/index.js';
import { askedAbout, noteAsked, quickFindQuestion, quickFindRun, startQuickFindRun } from './linkedin.service.js';
import { tokenLimits } from './token-limits.js';
import multer from 'multer';
import * as builds from './betau-builds.js';
import { logFile, logUsers, saveLogs } from './betau-logs.js';
import { noteActions, saveClicks, workFile, workUsers } from './work-log.js';
import { knowsNobody, knownOnlyByCountry, withRules } from './client-read.js';
import { noteNobody } from './clients.js';
import { downloadStudy, studyCounts } from './study.js';
import { activityReport } from './activity.js';
import { mailFinders } from './mail-finders.js';
import { watchBeat } from './watch.js';
import { hasKey } from '../keys/key-access.js';
import { changer, openStream } from './live.js';
import * as telegram from '../telegram/upwork-alerts.js';
import { API_MODELS, MODEL_OPTIONS } from './ai-models.js';
import { modelsForUser } from '../ai/key-models.js';
import { keyUsesView, methodsView, saveMethods, setMonthlyCap, type Method, type MethodInput } from './methods.js';
import * as bidders from './bidders.js';
import * as proposal from './proposal.service.js';
import * as proposalMail from './proposal-mail.js';
import { BID_CV_STEP, RESUME_STEP, SHORT_STEP } from './bid-cv.js';
import { CV_FACTS_MAX, cvTemplateFile, exampleTemplate } from './proposal-cv.js';
import * as mailboxes from './upwork-mailboxes.js';
import * as mailTasks from './upwork-mail-tasks.js';
import * as betam from './betam.js';
import * as replies from './mail-replies.js';
import { setAutoFollow } from './auto-follow.js';
import * as replyChat from './reply-chat.js';
import * as mailStyles from './mail-styles.js';
import * as brands from './mail-brand.js';
import * as mailImages from './mail-images.js';
import * as mailAi from './mail-ai.js';
import * as compose from './mail-compose.js';
import * as folders from './mail-folders.js';
import * as track from './mail-track.js';
import { contentDisposition } from '../http/content-disposition.js';
import { blockQuestion, lookOf } from './mail-design.js';
import { pictureOf } from './site-picture.js';
import * as cards from './person-cards.js';
import type { PortfolioItem } from './proposal-text.js';
import { requirePage } from '../auth/pages.js';

/**
 * The Upwork area (`/api/upwork`), for accounts with Upwork access:
 *
 *   POST   /jobs           { jobs: [...] } from the betaU extension: added, or updated when the user has it
 *   GET    /jobs           the list (own jobs; the Upwork Admin: everyone's, or `userId`); `trash=true`: the Trash
 *   POST   /quick-find/question  (betaU 1.5.0+, before a save) { job } → { ask: { site, level, question, retry } | null, why,
 *                                backup? }: `backup` (2.1.0+, when set) the AI that takes the job while the quick find's own
 *                                is busy: { site, via: 'window', level, choice } (the same question) or { site, via: 'key' }
 *   POST   /quick-find/run       (betaU 1.6.7+, before a save, `why: 'key'` above) { job, backup? } → { run: { id, site } | null, why }:
 *                                romva asks with the user's API key (`backup`: the backup's key); GET /quick-find/run/:id →
 *                                { status: running | done, site, answer?, failed? }
 *   POST   /quick-find/nobody    (betaU 2.3.0+) { job, site } a watch's job skipped for "found nothing": its client
 *                                (`clients.ts`) is noted as searched, nobody found → { noted }; its next job gets `why: 'nobody'`
 *   GET    /jobs/ids       the Upwork ids this user already has, the Trash too (the extension skips them)
 *   GET    /jobs/live      (the website's sign-in, the Qt app) a live stream (Server-Sent Events): `event: jobs`
 *                          `{ events: [{ kind: new|updated|trashed|restored|deleted, id, userId }] }` when a job
 *                          of this user (the Upwork Admin: anyone's) changes; the page reads the rows itself
 *   GET    /jobs/:id       one job, in full
 *   PATCH  /jobs/:id       { status?, notes?, read?, important? } (read: the eye, important: the flag; this user's own marks)
 *   DELETE /jobs/:id       moves it to the Trash (removed for good 10 days later)
 *   POST   /jobs/:id/linkedin/find  { ai?, via?, again?, base? } Find LinkedIn, in the background (`task`: for betaU)
 *   POST   /jobs/:id/contact/find   { service?, personId?, via?, again? } Find contact info, in the background
 *   POST   /jobs/:id/contact/find-all  { service?, via?, keyId? } every person's contact info (none yet: the company's)
 *   POST   /jobs/:id/search/stop    { kind: linkedin | contact, personId? } stops a running search (what was found stays)
 *   PUT    /jobs/:id/contact  the job's contact typed in by hand (all empty: removed)
 *   PATCH  /jobs/:id/people/:personId          { right } "Right person"
 *   PUT    /jobs/:id/client-person    { name } shows and contacts another of the client's people
 *   PUT    /jobs/:id/client   { name?, company?, website?, city?, country? } the Client card corrected by hand
 *                             (empty: emptied); the client record follows. The page then searches again.
 *   POST   /jobs/:id/people/:personId/merge    { withId } two cards of one person made one
 *   DELETE /jobs/:id/people/:personId          removes a suggested person
 *   PUT    /jobs/:id/people/:personId/contact  a person's contact typed in by hand
 *   GET    /person-cards   Person cards: { cards (own), fromJobs (the people on own jobs) }
 *   POST   /person-cards   a new card { name?, title?, company?, website?, city?, country?, linkedin?, email?, phone?, notes?, from? }
 *   PUT    /person-cards/:cardId  the card as the form says    POST /person-cards/delete { ids }
 *   POST   /person-cards/:cardId/contact/find { service?, keyId? }    POST /person-cards/:cardId/search/stop
 *   POST   /person-cards/kept/remove { ids }  people kept from the user's jobs taken off the page
 *   GET    /me             My profile: preferred AI, default service, keys (last 4 characters and credits)
 *   PUT    /me             { preferredAi?, defaultService?, quickFind?, contactScope?, contactChain? }
 *   PUT    /me/keys/:service         { key, accountEmail?, keyId?, add? } saved after its service accepts it
 *   DELETE /me/keys/:service?keyId=  that key, else the default one
 *   POST   /me/keys/:service/refresh?keyId= reads its credits again
 *   GET    /contact-services  which contact services this user has a key for
 *   GET    /me/telegram    My profile → Telegram: the user's own bot, chat and alerts (all on at first)
 *   PUT    /me/telegram/bot { token }   DELETE /me/telegram/bot   POST /me/telegram/connect
 *   POST   /me/telegram/test            DELETE /me/telegram       PUT /me/telegram/alerts
 *   GET    /ai-tasks/:id          (betaU) the question for the AI in a new tab
 *   POST   /ai-tasks/:id/answer   (betaU) its answer: { done } or { again, question }
 *   POST   /ai-tasks/:id/failed   (betaU, or the page without betaU) { reason }
 *   GET    /mail-tasks/:id        (betaU 2.5.0+) an email to send from the mail signed in in the browser, taken once
 *                                 (phase 3); ?peek=1 (the page): only its state
 *   POST   /mail-tasks/:id/sent   (betaU) it went out: the job is marked Applied
 *   POST   /mail-tasks/:id/failed (betaU, or the page that could not hand it over) { reason }
 *   POST   /betam/browser         (betaM, PLAN.md §8B) its 5-minute report: { betamId, name, mailboxes }
 *   GET    /betam/next?browser=   (betaM) { task }: the next due email connected in that browser, taken once
 *   POST   /betam/mailboxes       (betaM) adds a browser mailbox { provider, address }
 *   POST   /betam/inbox           (betaM, PLAN.md §9) Inbox emails from people romva emailed, and bounces
 *   GET    /mail-marks            bounced / unsubscribed / replied, per address   DELETE /mail-marks/:markId
 *   GET    /mail/track/mails, /mail/track/contacts, /mail/track/person?email=, /mail/track/person/mails?email=
 *                                 (PLAN.md §17) the emails romva sent, everyone they went to, one person's history
 *   GET    /mail-finders          the addresses never emailed again, who found each, and each service's rates
 *   PUT    /jobs/:id/proposal/auto-follow { on }  the job's auto follow-up off or on (also before the proposal goes)
 *   GET    /jobs/:id/reply        the Reply tab's chat (2026-12-28)   POST { text?, site?, via?, keyId? } asks the AI
 *                                 (no text: a normal reply)   DELETE: new chat
 *   POST   /jobs/:id/reply/ask    { text, sessionId?, site?, via?, keyId? } a question (no session: a new one; 2026-12-29)
 *   DELETE /jobs/:id/reply/ask/:sessionId  that Ask session
 *   POST   /jobs/:id/reply/client { text } the client's email, pasted
 *   PUT    /jobs/:id/reply/messages/:messageId { text }   DELETE: that message
 *   POST   /jobs/:id/reply/send   { text } sends it to the client
 *   POST   /watch                 (betaU) { watching, reason?, byUser? } the watch's heartbeat
 *   POST   /jobs/delete    { ids } moves several to the Trash
 *   POST   /jobs/restore   { ids } puts them back from the Trash
 *   POST   /jobs/purge     { ids } deletes jobs in the Trash for good, now
 *   POST   /jobs/delete-forever { ids } deletes jobs for good, now, in the Trash or not (no Trash)
 *   GET    /dashboard      the Upwork Dashboard's numbers
 *   GET    /activity?days= (Upwork Admin) each user's searches, finds and credits (the Activity page)
 *   GET    /users          (Upwork Admin) the users to filter by
 *   GET    /token          with an Upwork token (betaU): whose it is, until when it works, the newest betaU on romva
 *   GET    /betau          the newest betaU on romva; GET /betau/download: it, as this user's own copy (a zip)
 *   POST   /betau-logs     (betaU 3.1.0+) { install, entries } lines of its log, kept 30 days
 *   GET    /betau-logs     (Super Admin) who has lines; GET /betau-logs/download?user=&days=&new=1: them, as a text file
 *   POST   /work-log       (the website) { clicks } the buttons clicked on Upwork pages, kept 90 days (`work-log.ts`)
 *   GET    /work-log       (Super Admin) who has steps; GET /work-log/download?user=&days=&new=1: them by job, a JSON file
 *   POST   /betau          (Upwork Admin) a betaU .zip (multipart `zip`): only its own files are kept
 *   GET    /tokens         (Upwork Admin) every Upwork token
 *   POST   /tokens         (Upwork Admin) { userId, label?, expiresInDays } → the new token, shown this once
 *   DELETE /tokens/:id     (Upwork Admin) revoked: it stops working at once
 *
 * An Upwork token opens only POST /jobs, POST /quick-find/question, /quick-find/run, /quick-find/nobody, GET /jobs/ids, GET /token, the AI and mail task routes and /watch
 * (`upwork-tokens.ts`). The keys (/me) are for the website's sign-in only.
 */
export const upworkRouter: Router = Router();
upworkRouter.use(requireAuth, requireArea('upwork'), tokenLimits, (req, _res, next) => {
  // betaU 2.7.0+ says which copy it is (PLAN.md §3 C): kept on its token, for the Tokens page.
  const copy = req.get('x-betau-copy');
  if (copy && req.user?.upworkTokenId) void builds.noteCopy(req.user.upworkTokenId, copy);
  // The jobs this request changes are told to their other users as "updated by" this user.
  if (req.user) changer.run(req.user.id, next);
  else next();
});
// The users' work log: what each click on the website asked romva to do.
upworkRouter.use(noteActions);

function actor(req: Request): upwork.UpworkActor {
  if (!req.user) throw new UnauthorizedError('Authentication required.');
  return { id: req.user.id, upwork: req.user.upwork };
}

function checkTz(tz: string): void {
  if (!upwork.validTimeZone(tz)) throw new BadRequestError(`Unknown time zone "${tz}".`);
}

/** betaU says its version in a header: the study log compares its rules with what an AI found. */
const betaUVersion = (req: Request) => {
  const value = String(req.get('x-betau-version') ?? '').trim();
  return /^\d+(\.\d+){0,3}$/.test(value) ? value : null;
};

upworkRouter.post('/jobs', validate({ body: SaveUpworkJobsSchema }), async (req, res) => {
  const body = (req as ValidatedRequest<SaveUpworkJobsInput>).valid.body;
  res.json(await upwork.saveJobs(actor(req), body, betaUVersion(req)));
});

/**
 * betaU, before it saves a job: the quick find's question for its AI window (then it saves once, with the answer).
 * betaU 2.6.0+ asks before every save (PLAN.md §3 B): `skip` says why a watch's job is not to be saved (the
 * rules read only the client's country, or this client was searched before and nobody was found).
 */
upworkRouter.post('/quick-find/question', validate({ body: QuickFindQuestionSchema }), async (req, res) => {
  const body = (req as ValidatedRequest<{ job: UpworkJobInput; source?: 'page' | 'watch'; knownClients?: boolean }>).valid.body;
  const job = withRules(body.job);
  const watch = body.source === 'watch';
  if (watch && body.knownClients !== false && knownOnlyByCountry(job)) {
    // Asked about all the same: a later "nobody found" for it still counts.
    noteAsked(actor(req).id, job.upworkId);
    res.json({ ask: null, why: 'skip', skip: 'client known only by their country (no reviews, city, company or name)' });
    return;
  }
  const answer = await quickFindQuestion(actor(req).id, job);
  if (watch && answer.why === 'nobody' && knowsNobody(job)) {
    res.json({ ...answer, skip: 'this client was searched before (another job of theirs) and nobody was found' });
    return;
  }
  res.json(answer);
});

/** betaU 1.6.7+, before it saves a job: romva's quick find with the user's API key, started (then asked for below). */
upworkRouter.post('/quick-find/run', validate({ body: QuickFindRunSchema }), async (req, res) => {
  const body = (req as ValidatedRequest<{ job: UpworkJobInput; backup?: boolean }>).valid.body;
  res.json(await startQuickFindRun(actor(req).id, withRules(body.job), { backup: body.backup === true }));
});

/** betaU 2.3.0+: a watch's job skipped because its quick find found nothing: the client is not asked about again. */
upworkRouter.post('/quick-find/nobody', validate({ body: QuickFindNobodySchema }), async (req, res) => {
  const who = actor(req);
  const body = (req as ValidatedRequest<{ job: UpworkJobInput; site: AiSite }>).valid.body;
  // PLAN.md §3 A.2: only for a job this user's betaU asked romva about in the last hour; any other is not noted.
  if (!askedAbout(who.id, body.job.upworkId)) {
    res.json({ noted: false });
    return;
  }
  res.json(await noteNobody(withRules(body.job), body.site));
});

/** Where that search is: `running`, or `done` with the answer or why there is none; 404 once it is gone (15 minutes). */
upworkRouter.get('/quick-find/run/:id', async (req, res) => {
  const run = quickFindRun(actor(req).id, String(req.params.id));
  if (!run) throw new NotFoundError('This quick find is not known (any more).');
  res.json(run);
});

upworkRouter.get('/jobs', validate({ query: ListUpworkJobsQuerySchema }), async (req, res) => {
  const query = (req as ValidatedRequest<unknown, unknown, ListUpworkJobsQuery>).valid.query;
  checkTz(query.tz);
  res.json(await upwork.listJobs(actor(req), query));
});

upworkRouter.get('/jobs/ids', async (req, res) => {
  res.json(await upwork.ownIds(actor(req)));
});

upworkRouter.get('/jobs/live', (req, res) => {
  // Open pages only: betaU's token saves jobs, it does not watch them.
  if (req.user?.upworkTokenId) throw new ForbiddenError('The live list is for the website and the app.');
  const who = actor(req);
  openStream(res, { userId: who.id, admin: who.upwork === 'admin' });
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

upworkRouter.post('/jobs/delete-forever', validate({ body: DeleteUpworkJobsSchema }), async (req, res) => {
  const { ids } = (req as ValidatedRequest<DeleteUpworkJobsInput>).valid.body;
  res.json(await upwork.purgeJobs(actor(req), ids, { anywhere: true }));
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
    const { done: _done, ...job } = await upwork.findJobContact(actor(req), valid.params.id, valid.body);
    res.status(202).json(job);
  },
);

upworkRouter.post(
  '/jobs/:id/contact/find-all',
  validate({ params: UpworkJobIdParamsSchema, body: FindAllContactsSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<FindAllContactsInput, { id: string }>;
    const { done: _done, ...job } = await upwork.findJobContactAll(actor(req), valid.params.id, valid.body);
    res.status(202).json(job);
  },
);

upworkRouter.post('/jobs/:id/search/stop', validate({ params: UpworkJobIdParamsSchema, body: StopSearchSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<{ kind: 'linkedin' | 'contact'; personId?: string | null }, { id: string }>;
  res.json(await upwork.stopJobSearch(actor(req), valid.params.id, valid.body));
});

upworkRouter.post(
  '/jobs/:id/linkedin/find',
  validate({ params: UpworkJobIdParamsSchema, body: FindLinkedinSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<FindLinkedinInput, { id: string }>;
    const { done: _done, ...job } = await upwork.findJobLinkedin(actor(req), valid.params.id, valid.body);
    res.status(202).json(job);
  },
);

upworkRouter.patch(
  '/jobs/:id/people/:personId',
  validate({ params: PersonParamsSchema, body: MarkPersonSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<{ right: boolean }, { id: string; personId: string }>;
    res.json(await upwork.markJobPerson(actor(req), valid.params.id, valid.params.personId, valid.body.right));
  },
);

upworkRouter.put(
  '/jobs/:id/client-person',
  validate({ params: UpworkJobIdParamsSchema, body: ClientPersonSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<{ name: string }, { id: string }>;
    res.json(await upwork.setClientPerson(actor(req), valid.params.id, valid.body.name));
  },
);

upworkRouter.put(
  '/jobs/:id/client',
  validate({ params: UpworkJobIdParamsSchema, body: ClientInfoSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<ClientInfoInput, { id: string }>;
    res.json(await upwork.saveJobClient(actor(req), valid.params.id, valid.body));
  },
);

/** The saved clients that may be this job's (same reviews, name, numbers that grew), and the one picked. No AI. */
upworkRouter.get('/jobs/:id/client-matches', validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  res.json(await upwork.findJobClientMatches(actor(req), valid.params.id));
});

upworkRouter.post('/jobs/:id/client-matches/use', validate({ params: UpworkJobIdParamsSchema, body: UseClientMatchSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<UseClientMatchInput, { id: string }>;
  res.json(await upwork.useJobClientMatch(actor(req), valid.params.id, valid.body));
});

upworkRouter.post('/jobs/:id/people/:personId/merge', validate({ params: PersonParamsSchema, body: MergePersonSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<{ withId: string }, { id: string; personId: string }>;
  res.json(await upwork.mergeJobPerson(actor(req), valid.params.id, valid.params.personId, valid.body.withId));
});

upworkRouter.delete('/jobs/:id/people/:personId', validate({ params: PersonParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string; personId: string }>;
  res.json(await upwork.removeJobPerson(actor(req), valid.params.id, valid.params.personId));
});

upworkRouter.put(
  '/jobs/:id/people/:personId/contact',
  validate({ params: PersonParamsSchema, body: PersonContactSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<PersonContactInput, { id: string; personId: string }>;
    res.json(await upwork.saveJobPersonContact(actor(req), valid.params.id, valid.params.personId, valid.body));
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

// ------------------------------------------------------------------ Person cards

const cardInput = ({ from: _from, ...input }: PersonCardInput): cards.CardInput => input;

upworkRouter.get('/person-cards', async (req, res) => {
  res.json(await cards.listCards(actor(req).id));
});

upworkRouter.post('/person-cards', validate({ body: PersonCardSchema }), async (req, res) => {
  const { body } = (req as ValidatedRequest<PersonCardInput>).valid;
  res.status(201).json(await cards.createCard(actor(req).id, cardInput(body), body.from ?? null));
});

upworkRouter.post('/person-cards/delete', validate({ body: DeletePersonCardsSchema }), async (req, res) => {
  const { body } = (req as ValidatedRequest<{ ids: string[] }>).valid;
  res.json(await cards.deleteCards(actor(req).id, body.ids));
});

upworkRouter.post('/person-cards/kept/remove', validate({ body: DeletePersonCardsSchema }), async (req, res) => {
  const { body } = (req as ValidatedRequest<{ ids: string[] }>).valid;
  res.json(await cards.hideSavedPeople(actor(req).id, body.ids));
});

upworkRouter.put('/person-cards/:cardId', validate({ params: PersonCardIdParamsSchema, body: PersonCardSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<PersonCardInput, { cardId: string }>;
  res.json(await cards.updateCard(actor(req).id, valid.params.cardId, cardInput(valid.body)));
});

upworkRouter.post(
  '/person-cards/:cardId/contact/find',
  validate({ params: PersonCardIdParamsSchema, body: FindCardContactSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<FindCardContactInput, { cardId: string }>;
    const { card } = await cards.findCardContact(actor(req).id, valid.params.cardId, valid.body);
    res.status(202).json(card);
  },
);

upworkRouter.post('/person-cards/:cardId/search/stop', validate({ params: PersonCardIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { cardId: string }>;
  res.json(await cards.stopCardSearch(actor(req).id, valid.params.cardId));
});

// ------------------------------------------------------------------ the Proposal tab (UPWORK-PROPOSAL-PLAN.md)

type StepParams = { id: string; step: number };

/** A started run: the page hands `task` (a window run) to betaU. A run on a key goes on here. */
const startedView = ({ view, task }: proposal.ProposalStarted) => ({ ...view, task });

upworkRouter.get('/jobs/:id/proposal', validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  res.json(await proposal.getProposal(actor(req), valid.params.id));
});

upworkRouter.post('/jobs/:id/proposal/run-all', validate({ params: UpworkJobIdParamsSchema, body: RunAllSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof RunAllSchema>, { id: string }>;
  res.json(startedView(await proposal.runAll(actor(req), valid.params.id, valid.body.reference ?? true, valid.body.applyFrom ?? null, valid.body.short ?? false)));
});

upworkRouter.post('/jobs/:id/proposal/stop', validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  res.json(await proposal.stopProposal(actor(req), valid.params.id));
});

upworkRouter.put('/jobs/:id/proposal/note', validate({ params: UpworkJobIdParamsSchema, body: ProposalNoteSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<{ note: string | null }, { id: string }>;
  res.json(await proposal.saveNote(actor(req), valid.params.id, valid.body.note));
});

upworkRouter.put('/jobs/:id/proposal/picks', validate({ params: UpworkJobIdParamsSchema, body: ProposalPicksSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<{ picks: number[] }, { id: string }>;
  res.json(await proposal.savePicks(actor(req), valid.params.id, valid.body.picks));
});

upworkRouter.put('/jobs/:id/proposal/use-links', validate({ params: UpworkJobIdParamsSchema, body: ProposalUseLinksSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<{ use: boolean }, { id: string }>;
  res.json(await proposal.saveUseLinks(actor(req), valid.params.id, valid.body.use));
});

// Before "/jobs/:id/proposal/:step": "prompts" and "bidder" are no step.
upworkRouter.get('/jobs/:id/proposal/prompts', validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  res.json(await proposal.getJobPrompts(actor(req), valid.params.id));
});

upworkRouter.put('/jobs/:id/proposal/prompts', validate({ params: UpworkJobIdParamsSchema, body: JobPromptSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof JobPromptSchema>, { id: string }>;
  res.json(await proposal.saveJobPrompt(actor(req), valid.params.id, proposal.stepOf(valid.body.step), valid.body.text));
});

upworkRouter.put('/jobs/:id/proposal/bidder', validate({ params: UpworkJobIdParamsSchema, body: BidderSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof BidderSchema>, { id: string }>;
  res.json(await proposal.saveBidder(actor(req), valid.params.id, valid.body));
});

// The CV with the proposal (2026-12-23, proposal-cv.ts): the tick, the bidder's Word template and facts, the run, the files.
const cvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1, fieldSize: CV_FACTS_MAX * 4 } });
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

upworkRouter.put('/jobs/:id/proposal/cv', validate({ params: UpworkJobIdParamsSchema, body: CvOnSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof CvOnSchema>, { id: string }>;
  res.json(await proposal.saveCvOn(actor(req), valid.params.id, valid.body.on));
});

/** Multipart: `facts`, and `template` (a .docx; left out: the one there stays). */
upworkRouter.post('/jobs/:id/proposal/cv/template', cvUpload.single('template'), validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  const file = (req as typeof req & { file?: Express.Multer.File }).file;
  const facts = (req.body as { facts?: unknown } | undefined)?.facts;
  res.json(await proposal.saveCv(actor(req), valid.params.id, { file: file ? { name: file.originalname, bytes: file.buffer } : null, facts: typeof facts === 'string' ? facts : '' }));
});

upworkRouter.get('/jobs/:id/proposal/cv/template', validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  const { name, bytes } = await cvTemplateFile(await proposal.cvTemplateFor(actor(req), valid.params.id));
  res.setHeader('Content-Type', DOCX);
  res.setHeader('Content-Disposition', contentDisposition('attachment', name));
  res.send(bytes);
});

upworkRouter.get('/cv-example', async (_req, res) => {
  res.setHeader('Content-Type', DOCX);
  res.setHeader('Content-Disposition', contentDisposition('attachment', 'CV example.docx'));
  res.send(await exampleTemplate());
});

upworkRouter.post('/jobs/:id/proposal/cv/generate', validate({ params: UpworkJobIdParamsSchema, body: GenerateStepSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof GenerateStepSchema>, { id: string }>;
  res.json(startedView(await proposal.generateCv(actor(req), valid.params.id, valid.body)));
});

upworkRouter.get('/jobs/:id/proposal/cv/file', validate({ params: UpworkJobIdParamsSchema, query: CvFileQuerySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }, z.infer<typeof CvFileQuerySchema>>;
  const file = await proposal.downloadCv(actor(req), valid.params.id, valid.query.format);
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', contentDisposition('attachment', file.filename));
  res.send(file.content);
});

// Short email + CV (PLAN.md §18, bid-cv.ts): what Apply sends, the bidder's facts, the runs (resume, cover letter: `bid-cv`, email), their edits, the two PDFs.
upworkRouter.put('/jobs/:id/proposal/mail-kind', validate({ params: UpworkJobIdParamsSchema, body: MailKindSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailKindSchema>, { id: string }>;
  res.json(await proposal.saveMailKind(actor(req), valid.params.id, valid.body.kind));
});

upworkRouter.put('/jobs/:id/proposal/short-files', validate({ params: UpworkJobIdParamsSchema, body: ShortFilesSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ShortFilesSchema>, { id: string }>;
  res.json(await proposal.saveShortFiles(actor(req), valid.params.id, valid.body));
});

upworkRouter.put('/jobs/:id/proposal/cv/facts', validate({ params: UpworkJobIdParamsSchema, body: CvFactsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof CvFactsSchema>, { id: string }>;
  res.json(await proposal.saveFacts(actor(req), valid.params.id, valid.body.facts));
});

for (const [path, step] of [['resume', RESUME_STEP], ['bid-cv', BID_CV_STEP], ['short-mail', SHORT_STEP]] as const) {
  upworkRouter.post(`/jobs/:id/proposal/${path}/generate`, validate({ params: UpworkJobIdParamsSchema, body: GenerateStepSchema }), async (req, res) => {
    const { valid } = req as ValidatedRequest<z.infer<typeof GenerateStepSchema>, { id: string }>;
    res.json(startedView(await proposal.generateShort(actor(req), valid.params.id, step, valid.body)));
  });
}

upworkRouter.put('/jobs/:id/proposal/bid-cv', validate({ params: UpworkJobIdParamsSchema, body: BidCvSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof BidCvSchema>, { id: string }>;
  res.json(await proposal.saveBidCv(actor(req), valid.params.id, valid.body.cv));
});

upworkRouter.put('/jobs/:id/proposal/resume', validate({ params: UpworkJobIdParamsSchema, body: ResumeSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ResumeSchema>, { id: string }>;
  res.json(await proposal.saveResume(actor(req), valid.params.id, valid.body.cv));
});

for (const [path, which] of [['resume', 'resume'], ['bid-cv', 'letter']] as const) {
  upworkRouter.get(`/jobs/:id/proposal/${path}/file`, validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
    const { valid } = req as ValidatedRequest<unknown, { id: string }>;
    const file = await proposal.downloadBidCv(actor(req), valid.params.id, which);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', contentDisposition('attachment', file.filename));
    res.send(file.content);
  });
}

upworkRouter.put('/jobs/:id/proposal/short-mail', validate({ params: UpworkJobIdParamsSchema, body: ShortMailSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ShortMailSchema>, { id: string }>;
  res.json(await proposal.saveShortMail(actor(req), valid.params.id, valid.body.text, valid.body.subject));
});

// The proposal by email (PLAN.md §1 phase 2): the email as it would go out, its style, the AI's HTML, Apply.
upworkRouter.get('/jobs/:id/proposal/email', validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  res.json(await proposalMail.getEmail(actor(req), valid.params.id));
});

upworkRouter.put('/jobs/:id/proposal/style', requirePage('htmlStyle'), validate({ params: UpworkJobIdParamsSchema, body: StyleChoiceSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof StyleChoiceSchema>, { id: string }>;
  res.json(await proposalMail.saveStyleChoice(actor(req), valid.params.id, valid.body));
});

upworkRouter.post('/jobs/:id/proposal/html/generate', requirePage('htmlStyle'), validate({ params: UpworkJobIdParamsSchema, body: GenerateHtmlSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof GenerateHtmlSchema>, { id: string }>;
  const { done: _done, ...view } = await proposalMail.generateHtml(actor(req), valid.params.id, valid.body);
  res.json(view);
});

// PLAN.md §4 (2026-12-19): the edit tools' Save, colors, and Send test to me.
upworkRouter.put('/jobs/:id/proposal/html/edit', requirePage('htmlStyle'), validate({ params: UpworkJobIdParamsSchema, body: HtmlEditSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof HtmlEditSchema>, { id: string }>;
  res.json(await proposalMail.saveHtmlEdit(actor(req), valid.params.id, valid.body));
});

// "Save as my default style" (2026-12-20): this job's email becomes the user's ★ style.
upworkRouter.post('/jobs/:id/proposal/save-style', requirePage('htmlStyle'), validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  res.json(await proposalMail.saveEmailAsStyle(actor(req), valid.params.id));
});

upworkRouter.post('/jobs/:id/proposal/recolor', requirePage('htmlStyle'), validate({ params: UpworkJobIdParamsSchema, body: RecolorSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof RecolorSchema>, { id: string }>;
  res.json(await proposalMail.recolorEmail(actor(req), valid.params.id, valid.body));
});

upworkRouter.post('/jobs/:id/proposal/test', validate({ params: UpworkJobIdParamsSchema, body: TestMailSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof TestMailSchema>, { id: string }>;
  res.json(await proposalMail.sendTest(actor(req), valid.params.id, valid.body.mailboxId, valid.body.to || null));
});

upworkRouter.put('/jobs/:id/proposal/follow-up', validate({ params: UpworkJobIdParamsSchema, body: FollowUpTextSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof FollowUpTextSchema>, { id: string }>;
  res.json(await proposalMail.saveFollowUp(actor(req), valid.params.id, valid.body.text));
});

upworkRouter.post('/jobs/:id/proposal/follow-up/ai', validate({ params: UpworkJobIdParamsSchema, body: FollowUpAiSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof FollowUpAiSchema>, { id: string }>;
  res.json({ run: await proposalMail.followUpAi(actor(req), valid.params.id, valid.body) });
});

upworkRouter.post('/jobs/:id/proposal/follow-up/send', validate({ params: UpworkJobIdParamsSchema, body: FollowUpSendSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof FollowUpSendSchema>, { id: string }>;
  res.json(await proposalMail.sendFollowUp(actor(req), valid.params.id, valid.body.text ?? null));
});

/** PLAN.md §9: the job's auto follow-up cancelled ({ on: false }) or planned again ({ on: true }). */
upworkRouter.put('/jobs/:id/proposal/auto-follow', validate({ params: UpworkJobIdParamsSchema, body: AutoFollowSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof AutoFollowSchema>, { id: string }>;
  res.json(await setAutoFollow(actor(req), valid.params.id, valid.body.on));
});

/** The Reply tab's chat (2026-12-28). */
upworkRouter.get('/jobs/:id/reply', validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  res.json(await replyChat.getReplyChat(actor(req), valid.params.id));
});

upworkRouter.post('/jobs/:id/reply', validate({ params: UpworkJobIdParamsSchema, body: ReplyAskSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ReplyAskSchema>, { id: string }>;
  res.json(await replyChat.askReply(actor(req), valid.params.id, valid.body));
});

upworkRouter.delete('/jobs/:id/reply', validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  res.json(await replyChat.clearReplyChat(actor(req), valid.params.id));
});

upworkRouter.post('/jobs/:id/reply/ask', validate({ params: UpworkJobIdParamsSchema, body: ReplyQuestionSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ReplyQuestionSchema>, { id: string }>;
  res.json(await replyChat.askQuestion(actor(req), valid.params.id, valid.body));
});

upworkRouter.delete('/jobs/:id/reply/ask/:sessionId', validate({ params: ReplySessionParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof ReplySessionParamsSchema>>;
  res.json(await replyChat.removeAskSession(actor(req), valid.params.id, valid.params.sessionId));
});

upworkRouter.post('/jobs/:id/reply/client', validate({ params: UpworkJobIdParamsSchema, body: ReplyTextSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ReplyTextSchema>, { id: string }>;
  res.json(await replyChat.addClientText(actor(req), valid.params.id, valid.body.text));
});

upworkRouter.post('/jobs/:id/reply/send', validate({ params: UpworkJobIdParamsSchema, body: ReplyTextSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ReplyTextSchema>, { id: string }>;
  res.json(await replyChat.sendReply(actor(req), valid.params.id, valid.body.text));
});

upworkRouter.put('/jobs/:id/reply/messages/:messageId', validate({ params: ReplyMessageParamsSchema, body: ReplyTextSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ReplyTextSchema>, z.infer<typeof ReplyMessageParamsSchema>>;
  res.json(await replyChat.editReplyMessage(actor(req), valid.params.id, valid.params.messageId, valid.body.text));
});

upworkRouter.delete('/jobs/:id/reply/messages/:messageId', validate({ params: ReplyMessageParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof ReplyMessageParamsSchema>>;
  res.json(await replyChat.removeReplyMessage(actor(req), valid.params.id, valid.params.messageId));
});

/** PLAN.md §9: what the Inbox said about the people romva emailed (bounced, unsubscribed, replied), newest first. */
upworkRouter.get('/mail-marks', async (req, res) => {
  res.json({ marks: await replies.cardMarks(actor(req).id) });
});

/** The addresses that came back or are blocked, with who found them, and how good each service's emails are. */
upworkRouter.get('/mail-finders', async (req, res) => {
  res.json(await mailFinders(actor(req).id));
});

upworkRouter.delete('/mail-marks/:markId', validate({ params: MailMarkParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { markId: string }>;
  await replies.removeMark(actor(req).id, valid.params.markId);
  res.json({ marks: await replies.cardMarks(actor(req).id) });
});

upworkRouter.put('/jobs/:id/proposal/email/to', validate({ params: UpworkJobIdParamsSchema, body: MailToSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailToSchema>, { id: string }>;
  res.json(await proposalMail.saveMailTo(actor(req), valid.params.id, valid.body.to));
});

upworkRouter.post('/jobs/:id/proposal/apply', validate({ params: UpworkJobIdParamsSchema, body: ApplySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof ApplySchema>, { id: string }>;
  res.json(await proposalMail.applyByEmail(actor(req), valid.params.id, valid.body));
});

/** PLAN.md §7: the job's emails waiting for their mailbox's gap (and failed ones there) are dropped. */
upworkRouter.delete('/jobs/:id/proposal/queue', validate({ params: UpworkJobIdParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  res.json(await proposalMail.cancelQueued(actor(req), valid.params.id));
});

upworkRouter.post(
  '/jobs/:id/proposal/:step/generate',
  validate({ params: ProposalStepParamsSchema, body: GenerateStepSchema }),
  async (req, res) => {
    const { valid } = req as ValidatedRequest<z.infer<typeof GenerateStepSchema>, StepParams>;
    const step = proposal.stepOf(valid.params.step);
    res.json(startedView(await proposal.generateStep(actor(req), valid.params.id, step, valid.body)));
  },
);

upworkRouter.put('/jobs/:id/proposal/:step', validate({ params: ProposalStepParamsSchema, body: StepTextSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof StepTextSchema>, StepParams>;
  const { text, subject } = valid.body;
  res.json(await proposal.saveStepText(actor(req), valid.params.id, proposal.stepOf(valid.params.step), text, subject));
});

upworkRouter.post('/jobs/:id/proposal/:step/undo', validate({ params: ProposalStepParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, StepParams>;
  res.json(await proposal.undoStep(actor(req), valid.params.id, proposal.stepOf(valid.params.step)));
});

upworkRouter.get('/contact-services', async (req, res) => {
  // Own, provided by an admin, or chosen: any key a search would use.
  const id = actor(req).id;
  const has = (service: keys.KeyService) => hasKey(id, 'upwork', service);
  const [hunter, tavily, prospeo, icypeas, signalhire, contactout] = await Promise.all([
    has('hunter'),
    has('tavily'),
    has('prospeo'),
    has('icypeas'),
    has('signalhire'),
    has('contactout'),
  ]);
  res.json({ website: true, hunter, tavily, prospeo, icypeas, signalhire, contactout });
});

// ------------------------------------------------------------------ My profile (the website's sign-in only)

upworkRouter.get('/me', async (req, res) => {
  const id = actor(req).id;
  res.json({ ...(await upworkChoices(id)), keys: await keys.keysView(id), modelOptions: MODEL_OPTIONS, methods: await methodsView(id) });
});

/** The models a key for one AI can use (its own list), else the defaults: My profile → AI per method. `?keyId=`: that key. */
const AiSiteParams = z.object({ site: z.enum(AI_SITES) });
upworkRouter.get('/me/ai-models/:site', validate({ params: AiSiteParams, query: KeyIdQuery }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof AiSiteParams>, z.infer<typeof KeyIdQuery>>;
  const { site } = valid.params;
  res.json({ site, ...(await modelsForUser(actor(req).id, 'upwork', AI_KEY_SERVICE[site], API_MODELS[site], valid.query.keyId ?? null)) });
});

/** AI per method: each method's AI, window (free) or key (paid), and models. A key runs only where it is put. */
upworkRouter.get('/me/methods', async (req, res) => {
  res.json({ methods: await methodsView(actor(req).id) });
});

upworkRouter.put('/me/methods', validate({ body: MethodsSchema }), async (req, res) => {
  const body = (req as ValidatedRequest<Partial<Record<Method, MethodInput>>>).valid.body;
  res.json({ methods: await saveMethods(actor(req).id, body) });
});

/** My profile → Prompts: the user's system prompts (custom, else the default); an Upwork Admin may edit the defaults. */
upworkRouter.get('/me/prompts', async (req, res) => {
  const who = actor(req);
  res.json(await proposal.getPrompts(who.id, who.upwork === 'admin'));
});

upworkRouter.put('/me/prompts', validate({ body: PromptsSchema }), async (req, res) => {
  const who = actor(req);
  const body = (req as ValidatedRequest<z.infer<typeof PromptsSchema>>).valid.body;
  res.json(await proposal.savePrompts(who.id, body, who.upwork === 'admin'));
});

/** (Upwork Admin) the default system prompts, for every user without a custom one; null: romva's built-in. */
upworkRouter.put('/prompt-defaults', validate({ body: PromptsSchema }), async (req, res) => {
  const body = (req as ValidatedRequest<z.infer<typeof PromptsSchema>>).valid.body;
  res.json(await proposal.saveDefaultPrompts(actor(req), body));
});

/** My profile → Bidder profiles (2026-12-23, bidders.ts): the list, one saved, one taken out (also the × in the bidder ▾). */
upworkRouter.get('/me/bidders', async (req, res) => {
  res.json({ bidders: await bidders.listBidders(actor(req).id) });
});

upworkRouter.put('/me/bidders', validate({ body: BidderProfileSchema }), async (req, res) => {
  const { oldName, ...input } = (req as ValidatedRequest<z.infer<typeof BidderProfileSchema>>).valid.body;
  res.json(await bidders.saveBidderProfile(actor(req).id, oldName ?? null, input));
});

upworkRouter.delete('/me/bidders', validate({ query: BidderQuerySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, unknown, z.infer<typeof BidderQuerySchema>>;
  res.json(await bidders.removeBidder(actor(req).id, valid.query.name));
});

// My profile → Mail (PLAN.md §1 phase 2): the mailboxes proposals go out from, the US cold-email footer, No more emails.
upworkRouter.get('/me/mailboxes', async (req, res) => {
  res.json({ mailboxes: await mailboxes.listMailboxes(actor(req).id) });
});

/** An app-password mailbox: its login is checked first (a wrong password is said now). */
upworkRouter.post('/me/mailboxes', validate({ body: AddMailboxSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof AddMailboxSchema>>;
  res.json({ mailboxes: await mailboxes.addSmtpMailbox(actor(req).id, valid.body) });
});

/** Outlook: the Microsoft sign-in's link (Mail.Send); Microsoft comes back to /api/mail/outlook/callback. */
upworkRouter.post('/me/mailboxes/outlook', validate({ body: OutlookConnectSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof OutlookConnectSchema>>;
  const origin = req.get('origin') ?? (req.get('referer') ? new URL(req.get('referer')!).origin : undefined);
  res.json(await mailboxes.outlookConnectUrl(actor(req).id, origin, valid.body.returnPath));
});

/** Gmail through Google's sign-in (gmail.send, 2026-12-19); Google comes back to /api/mail/google/callback. */
upworkRouter.post('/me/mailboxes/google', validate({ body: OutlookConnectSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof OutlookConnectSchema>>;
  const origin = req.get('origin') ?? (req.get('referer') ? new URL(req.get('referer')!).origin : undefined);
  res.json(await mailboxes.googleConnectUrl(actor(req).id, origin, valid.body.returnPath));
});

/** Phase 3: a mailbox betaU sends from, signed in in the browser (no password). */
upworkRouter.post('/me/mailboxes/browser', validate({ body: AddBrowserMailboxSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof AddBrowserMailboxSchema>>;
  res.json({ mailboxes: await mailboxes.addBrowserMailbox(actor(req).id, valid.body) });
});

/** { mailboxes, mailTask? }: a browser mailbox's test is a task the page hands betaU. */
upworkRouter.post('/me/mailboxes/:mailboxId/test', validate({ params: MailboxParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof MailboxParamsSchema>>;
  res.json(await mailboxes.testMailbox(actor(req).id, valid.params.mailboxId));
});

upworkRouter.put('/me/mailboxes/:mailboxId/default', validate({ params: MailboxParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof MailboxParamsSchema>>;
  res.json({ mailboxes: await mailboxes.setDefaultMailbox(actor(req).id, valid.params.mailboxId) });
});

/** Warm-up on or off (PLAN.md §6). */
upworkRouter.put('/me/mailboxes/:mailboxId/warmup', validate({ params: MailboxParamsSchema, body: WarmupSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof WarmupSchema>, z.infer<typeof MailboxParamsSchema>>;
  res.json({ mailboxes: await mailboxes.setWarmup(actor(req).id, valid.params.mailboxId, valid.body.on) });
});

/** The auto follow-up of this mailbox's proposals on or off. */
upworkRouter.put('/me/mailboxes/:mailboxId/auto-follow', validate({ params: MailboxParamsSchema, body: AutoFollowSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof AutoFollowSchema>, z.infer<typeof MailboxParamsSchema>>;
  res.json({ mailboxes: await mailboxes.setMailboxAutoFollow(actor(req).id, valid.params.mailboxId, valid.body.on) });
});

/** The gap between two emails of this mailbox (PLAN.md §7). */
upworkRouter.put('/me/mailboxes/:mailboxId/gap', validate({ params: MailboxParamsSchema, body: SendGapSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof SendGapSchema>, z.infer<typeof MailboxParamsSchema>>;
  res.json({ mailboxes: await mailboxes.setSendGap(actor(req).id, valid.params.mailboxId, valid.body) });
});

/** The mailbox's domain: SPF, DKIM, DMARC, MX (PLAN.md §6). */
upworkRouter.get('/me/mailboxes/:mailboxId/domain', validate({ params: MailboxParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof MailboxParamsSchema>>;
  res.json(await mailboxes.mailboxDomain(actor(req).id, valid.params.mailboxId));
});

upworkRouter.delete('/me/mailboxes/:mailboxId', validate({ params: MailboxParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof MailboxParamsSchema>>;
  res.json({ mailboxes: await mailboxes.removeMailbox(actor(req).id, valid.params.mailboxId) });
});

upworkRouter.get('/me/mail', async (req, res) => {
  res.json(await proposalMail.mailSettings(actor(req).id));
});

upworkRouter.put('/me/mail', validate({ body: UpworkMailSettingsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof UpworkMailSettingsSchema>>;
  res.json(await proposalMail.saveMailSettings(actor(req).id, valid.body));
});

/** The footer's signature of a bidder (2026-12-23): saved, taken out, or shown before saving. */
upworkRouter.put('/me/signature', validate({ body: SignatureSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof SignatureSchema>>;
  res.json(await proposalMail.saveSignature(actor(req).id, valid.body.bidder, valid.body));
});

upworkRouter.delete('/me/signature', validate({ query: SignatureQuerySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, unknown, z.infer<typeof SignatureQuerySchema>>;
  res.json(await proposalMail.saveSignature(actor(req).id, valid.query.bidder, null));
});

upworkRouter.post('/me/signature/preview', validate({ body: SignatureSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof SignatureSchema>>;
  res.json(await proposalMail.signaturePreview(actor(req).id, valid.body));
});

upworkRouter.post('/me/no-more-emails', validate({ body: NoMoreEmailSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof NoMoreEmailSchema>>;
  res.json(await proposalMail.markNoMoreEmails(actor(req).id, valid.body.email, true));
});

upworkRouter.delete('/me/no-more-emails', validate({ query: NoMoreEmailSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, unknown, z.infer<typeof NoMoreEmailSchema>>;
  res.json(await proposalMail.markNoMoreEmails(actor(req).id, valid.query.email, false));
});

/** The HTML styles: the built-in ones and the user's own (upload / make your own), and the ★ one. */
upworkRouter.get('/mail-styles', async (req, res) => {
  const id = actor(req).id;
  res.json({ styles: await mailStyles.listStyles(id), defaultStyle: (await proposalMail.mailSettings(id)).defaultStyle });
});

upworkRouter.post('/mail-styles', validate({ body: MailStyleSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailStyleSchema>>;
  res.json({ styles: await mailStyles.addStyle(actor(req).id, valid.body) });
});

upworkRouter.put('/mail-styles/:styleId', validate({ params: StyleParamsSchema, body: MailStyleChangeSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailStyleChangeSchema>, z.infer<typeof StyleParamsSchema>>;
  res.json({ styles: await mailStyles.changeStyle(actor(req).id, valid.params.styleId, valid.body) });
});

upworkRouter.delete('/mail-styles/:styleId', validate({ params: StyleParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof StyleParamsSchema>>;
  res.json({ styles: await mailStyles.removeStyle(actor(req).id, valid.params.styleId) });
});

// ------------------------------------------------------------------ PLAN.md §4: brand styles, pictures, mail AI, Compose

// Part of the HTML Style page (user, 2026-12-23): Brand styles, the edit tools' AI and Compose only with it.
upworkRouter.use(['/me/brands', '/mail-ai/brand', '/mail-ai/block', '/mail/drafts', '/mail/follow-up'], requirePage('htmlStyle'));

upworkRouter.get('/me/brands', async (req, res) => {
  res.json({ ...(await brands.listBrands(actor(req).id)), fonts: brands.FONTS });
});

upworkRouter.post('/me/brands', validate({ body: BrandSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof BrandSchema>>;
  res.json({ ...(await brands.addBrand(actor(req).id, valid.body)), fonts: brands.FONTS });
});

upworkRouter.put('/me/brands/star', validate({ body: BrandStarSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof BrandStarSchema>>;
  res.json({ ...(await brands.starBrand(actor(req).id, valid.body.id)), fonts: brands.FONTS });
});

upworkRouter.put('/me/brands/:brandId', validate({ params: BrandParamsSchema, body: BrandSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof BrandSchema>, z.infer<typeof BrandParamsSchema>>;
  res.json({ ...(await brands.changeBrand(actor(req).id, valid.params.brandId, valid.body)), fonts: brands.FONTS });
});

upworkRouter.delete('/me/brands/:brandId', validate({ params: BrandParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof BrandParamsSchema>>;
  res.json({ ...(await brands.removeBrand(actor(req).id, valid.params.brandId)), fonts: brands.FONTS });
});

/** The user's uploaded pictures (logo, project pictures), each at a public https link. */
upworkRouter.get('/me/mail-images', async (req, res) => {
  res.json({ images: await mailImages.listImages(actor(req).id) });
});

/** An upload: { data: base64 or a data: URL, name }. */
upworkRouter.post('/me/mail-images', validate({ body: MailImageSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailImageSchema>>;
  const base64 = valid.body.data.replace(/^data:[^;]+;base64,/, '');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > mailImages.IMAGE_MAX_BYTES) throw new BadRequestError('A picture is 2 MB at most.');
  const image = await mailImages.saveImage(actor(req).id, bytes);
  res.json({ image, images: await mailImages.listImages(actor(req).id) });
});

upworkRouter.delete('/me/mail-images/:imageId', validate({ params: MailImageParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof MailImageParamsSchema>>;
  res.json({ images: await mailImages.removeImage(actor(req).id, valid.params.imageId) });
});

/** A page's picture (its share image, else a screenshot): for a portfolio project or a card. */
upworkRouter.post('/me/site-picture', validate({ body: SitePictureSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof SitePictureSchema>>;
  const url = /^https?:\/\//i.test(valid.body.url) ? valid.body.url : `https://${valid.body.url}`;
  const image = await pictureOf(actor(req).id, url);
  if (!image) throw new BadRequestError('That site gave no picture (it may block screenshots). Upload one instead.');
  res.json({ image });
});

/** ✨ Make a brand style with AI: from a description and/or the user's website (read for free first). */
upworkRouter.post('/mail-ai/brand', validate({ body: BrandAiSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof BrandAiSchema>>;
  const userId = actor(req).id;
  if (!valid.body.describe?.trim() && !valid.body.website?.trim()) throw new BadRequestError('Describe the brand, or give your website.');
  const site = valid.body.website?.trim() ? await brands.readSiteLook(userId, valid.body.website) : null;
  const { done: _done, ...run } = await mailAi.startMailAi(userId, 'brand', brands.brandQuestion({ describe: valid.body.describe ?? null, site }), valid.body);
  res.json({ run, site });
});

/** ✨ Ask AI on one block of the edit tools. */
upworkRouter.post('/mail-ai/block', validate({ body: BlockAiSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof BlockAiSchema>>;
  const userId = actor(req).id;
  const brand = valid.body.brand !== undefined ? lookOf(await brands.brandOf(userId, valid.body.brand)) : null;
  const { done: _done, ...run } = await mailAi.startMailAi(userId, 'block', blockQuestion(valid.body.ask, valid.body.html, brand), valid.body);
  res.json({ run });
});

upworkRouter.get('/mail-ai/:aiId', validate({ params: MailAiParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof MailAiParamsSchema>>;
  res.json({ run: await mailAi.getMailAi(actor(req).id, valid.params.aiId) });
});

// Compose (PLAN.md §4 phase 2): emails that are not proposals.
upworkRouter.get('/mail/drafts', async (req, res) => {
  res.json(await compose.listDrafts(actor(req).id));
});

upworkRouter.post('/mail/drafts', validate({ body: DraftSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof DraftSchema>>;
  res.json(await compose.addDraft(actor(req).id, valid.body as compose.DraftInput));
});

upworkRouter.post('/mail/follow-up', validate({ body: FollowUpSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof FollowUpSchema>>;
  res.json(await compose.followUp(actor(req), valid.body.jobUserId));
});

upworkRouter.get('/mail/drafts/:draftId', validate({ params: DraftParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof DraftParamsSchema>>;
  res.json(await compose.getDraft(actor(req).id, valid.params.draftId));
});

upworkRouter.put('/mail/drafts/:draftId', validate({ params: DraftParamsSchema, body: DraftSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof DraftSchema>, z.infer<typeof DraftParamsSchema>>;
  res.json(await compose.saveDraft(actor(req).id, valid.params.draftId, valid.body as compose.DraftInput));
});

upworkRouter.delete('/mail/drafts/:draftId', validate({ params: DraftParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof DraftParamsSchema>>;
  res.json(await compose.removeDraft(actor(req).id, valid.params.draftId));
});

upworkRouter.post('/mail/drafts/:draftId/ai', validate({ params: DraftParamsSchema, body: DraftAiSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof DraftAiSchema>, z.infer<typeof DraftParamsSchema>>;
  res.json(await compose.draftAi(actor(req).id, valid.params.draftId, valid.body));
});

upworkRouter.post('/mail/drafts/:draftId/send', validate({ params: DraftParamsSchema, body: DraftSendSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof DraftSendSchema>, z.infer<typeof DraftParamsSchema>>;
  res.json(await compose.sendDraft(actor(req).id, valid.params.draftId, valid.body));
});

upworkRouter.post('/mail/drafts/:draftId/stop', validate({ params: DraftParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof DraftParamsSchema>>;
  res.json(await compose.stopDraft(actor(req).id, valid.params.draftId));
});

// The folders of the user's own password mailboxes (PLAN.md §12): always `actor(req).id`, an admin sees only their own.
type BoxParams = z.infer<typeof MailBoxParamsSchema>;

upworkRouter.get('/mail/boxes/:boxId/folders', validate({ params: MailBoxParamsSchema, query: MailFoldersQuerySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, BoxParams, z.infer<typeof MailFoldersQuerySchema>>;
  res.json(await folders.listFolders(actor(req).id, valid.params.boxId, valid.query.fresh === '1'));
});

upworkRouter.get('/mail/boxes/:boxId/messages', validate({ params: MailListParamsSchema, query: MailListQuerySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof MailListParamsSchema>, z.infer<typeof MailListQuerySchema>>;
  const { fresh, ...ask } = valid.query;
  res.json(await folders.listMessages(actor(req).id, valid.params.boxId, { ...ask, fresh: fresh === '1' }));
});

upworkRouter.get('/mail/boxes/:boxId/message', validate({ params: MailBoxParamsSchema, query: MailPlaceSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, BoxParams, z.infer<typeof MailPlaceSchema>>;
  res.setHeader('Cache-Control', 'no-store');
  res.json(await folders.getMessage(actor(req).id, valid.params.boxId, valid.query));
});

upworkRouter.get('/mail/boxes/:boxId/attachment', validate({ params: MailBoxParamsSchema, query: MailFileQuerySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, BoxParams, z.infer<typeof MailFileQuerySchema>>;
  const file = await folders.getAttachment(actor(req).id, valid.params.boxId, valid.query);
  // Always a download of plain bytes: an attachment is never shown as a page of romva.
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', contentDisposition('attachment', file.name));
  res.send(file.content);
});

upworkRouter.post('/mail/boxes/:boxId/act', validate({ params: MailBoxParamsSchema, body: MailActSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailActSchema>, BoxParams>;
  res.json(await folders.actOn(actor(req).id, valid.params.boxId, valid.body));
});

upworkRouter.post('/mail/boxes/:boxId/reply', validate({ params: MailBoxParamsSchema, body: MailReplySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailReplySchema>, BoxParams>;
  res.json(await folders.replyTo(actor(req).id, valid.params.boxId, valid.body));
});

upworkRouter.post('/mail/boxes/:boxId/forward', validate({ params: MailBoxParamsSchema, body: MailForwardSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailForwardSchema>, BoxParams>;
  res.json(await folders.forwardTo(actor(req).id, valid.params.boxId, valid.body));
});

upworkRouter.post('/mail/boxes/:boxId/read-all', validate({ params: MailListParamsSchema, body: MailReadAllSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailReadAllSchema>, z.infer<typeof MailListParamsSchema>>;
  res.json(await folders.readAll(actor(req).id, valid.params.boxId, valid.body.folder));
});

// Tracking (PLAN.md §17): what romva sent for this user, and everyone it went to.
upworkRouter.get('/mail/track/mails', validate({ query: MailTrackQuerySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, unknown, z.infer<typeof MailTrackQuerySchema>>;
  res.json(await track.trackMails(actor(req).id, valid.query));
});

upworkRouter.get('/mail/track/contacts', validate({ query: MailTrackQuerySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, unknown, z.infer<typeof MailTrackQuerySchema>>;
  res.json(await track.trackContacts(actor(req).id, valid.query));
});

upworkRouter.get('/mail/track/person', validate({ query: MailTrackPersonSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, unknown, z.infer<typeof MailTrackPersonSchema>>;
  res.json(await track.trackPerson(actor(req).id, valid.query.email));
});

/** The real emails with them, read from the password mailboxes now. */
upworkRouter.get('/mail/track/person/mails', validate({ query: MailTrackPersonSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, unknown, z.infer<typeof MailTrackPersonSchema>>;
  res.setHeader('Cache-Control', 'no-store');
  res.json(await folders.mailsWith(actor(req).id, valid.query.email));
});

upworkRouter.post('/mail/boxes/:boxId/reply-ai', validate({ params: MailBoxParamsSchema, body: MailReplyAiSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailReplyAiSchema>, BoxParams>;
  res.json({ run: await folders.replyAi(actor(req).id, valid.params.boxId, valid.body) });
});

upworkRouter.post('/mail/boxes/:boxId/draft', validate({ params: MailBoxParamsSchema, body: MailBoxDraftSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailBoxDraftSchema>, BoxParams>;
  res.json(await folders.saveBoxDraft(actor(req).id, valid.params.boxId, valid.body));
});

upworkRouter.get('/me/portfolio', async (req, res) => {
  res.json(await proposal.getPortfolio(actor(req).id));
});

upworkRouter.put('/me/portfolio', validate({ body: PortfolioSchema }), async (req, res) => {
  const { items } = (req as ValidatedRequest<{ items: PortfolioItem[] }>).valid.body;
  res.json(await proposal.savePortfolio(actor(req).id, items));
});

/** My profile → Keys: each AI key's runs this month (who and which method), and its cap. */
upworkRouter.get('/me/key-uses', async (req, res) => {
  res.json(await keyUsesView(actor(req).id));
});

upworkRouter.put('/me/keys/:service/cap', validate({ params: KeyParamsSchema, body: KeyCapSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<{ monthlyCap: number | null; keyId?: string | null }, { service: keys.KeyService }>;
  await setMonthlyCap(actor(req).id, valid.params.service, valid.body.monthlyCap, valid.body.keyId);
  res.json(await keyUsesView(actor(req).id));
});

upworkRouter.put('/me', validate({ body: MyUpworkSchema }), async (req, res) => {
  const body = (req as ValidatedRequest<MyUpworkInput>).valid.body;
  res.json(await saveUpworkChoices(actor(req).id, body));
});

upworkRouter.put('/me/keys/:service', validate({ params: KeyParamsSchema, body: SaveKeySchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<SaveKeyInput, { service: keys.KeyService }>;
  res.json(await keys.saveKey(actor(req).id, valid.params.service, valid.body));
});

upworkRouter.delete('/me/keys/:service', validate({ params: KeyParamsSchema, query: KeyIdQuery }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { service: keys.KeyService }, { keyId?: string }>;
  await keys.removeKey(actor(req).id, valid.params.service, valid.query.keyId);
  res.status(204).end();
});

upworkRouter.post('/me/keys/:service/refresh', validate({ params: KeyParamsSchema, query: KeyIdQuery }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { service: keys.KeyService }, { keyId?: string }>;
  res.json(await keys.refreshKey(actor(req).id, valid.params.service, valid.query.keyId));
});

const BotTokenSchema = z.object({ token: z.string().trim().min(20, 'This is not a bot token.').max(200) });
const UpworkAlertsSchema = z
  .object({ newJobs: z.boolean(), found: z.boolean(), credits: z.boolean(), betaU: z.boolean(), problems: z.boolean() })
  .partial();

upworkRouter.get('/me/telegram', async (req, res) => {
  res.json(await telegram.upworkTelegram(actor(req).id));
});

upworkRouter.put('/me/telegram/bot', validate({ body: BotTokenSchema }), async (req, res) => {
  const { token } = (req as ValidatedRequest<{ token: string }>).valid.body;
  res.json(await telegram.saveUpworkBot(actor(req).id, token));
});

upworkRouter.delete('/me/telegram/bot', async (req, res) => {
  res.json(await telegram.removeUpworkBot(actor(req).id));
});

upworkRouter.post('/me/telegram/connect', async (req, res) => {
  res.json(await telegram.connectUpwork(actor(req).id));
});

upworkRouter.post('/me/telegram/test', async (req, res) => {
  await telegram.testUpwork(actor(req).id);
  res.json({ sent: true });
});

upworkRouter.delete('/me/telegram', async (req, res) => {
  await telegram.disconnectUpwork(actor(req).id);
  res.status(204).end();
});

upworkRouter.put('/me/telegram/alerts', validate({ body: UpworkAlertsSchema }), async (req, res) => {
  const body = (req as ValidatedRequest<z.infer<typeof UpworkAlertsSchema>>).valid.body;
  res.json(await telegram.saveUpworkSwitches(actor(req).id, body));
});

// ------------------------------------------------------------------ betaU: AI tasks and the watch

/** betaU, after each save and every minute: the next search waiting for it (a quick find, or one a page started). */
upworkRouter.get('/ai-tasks/next', async (req, res) => {
  // ?busy=chatgpt,gemini: the AIs betaU is asking now; their searches wait for the next look.
  const busy = String(req.query['busy'] ?? '')
    .split(',')
    .filter((site): site is AiSite => (AI_SITES as readonly string[]).includes(site));
  res.json({ task: await nextTask(actor(req).id, busy) });
});

upworkRouter.get('/ai-tasks/:id', validate({ params: AiTaskParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, { id: string }>;
  res.json(await taskForBetaU(actor(req).id, valid.params.id, { peek: req.query['peek'] === '1' }));
});

upworkRouter.post('/ai-tasks/:id/answer', validate({ params: AiTaskParamsSchema, body: AiTaskAnswerSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<{ answer: string }, { id: string }>;
  res.json(await answerTask(actor(req).id, valid.params.id, valid.body.answer));
});

upworkRouter.post('/ai-tasks/:id/failed', validate({ params: AiTaskParamsSchema, body: AiTaskFailedSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<{ reason: string }, { id: string }>;
  await failTask(actor(req).id, valid.params.id, valid.body.reason);
  res.status(204).end();
});

// ------------------------------------------------------------------ betaU: emails from the browser's mail (phase 3)

upworkRouter.get('/mail-tasks/:id', validate({ params: MailTaskParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof MailTaskParamsSchema>>;
  res.json(await mailTasks.takeMailTask(actor(req).id, valid.params.id, { peek: req.query['peek'] === '1' }));
});

upworkRouter.post('/mail-tasks/:id/sent', validate({ params: MailTaskParamsSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<unknown, z.infer<typeof MailTaskParamsSchema>>;
  res.json(await mailTasks.mailTaskSent(actor(req).id, valid.params.id));
});

upworkRouter.post('/mail-tasks/:id/failed', validate({ params: MailTaskParamsSchema, body: MailTaskFailedSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof MailTaskFailedSchema>, z.infer<typeof MailTaskParamsSchema>>;
  res.json(await mailTasks.mailTaskFailed(actor(req).id, valid.params.id, valid.body.reason));
});

// ------------------------------------------------------------------ betaM: the mail extension (PLAN.md §8)

/** betaM's 5-minute report (PLAN.md §8B): this browser and the mail signed in there → { mailboxes }. */
upworkRouter.post('/betam/browser', validate({ body: BetamReportSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof BetamReportSchema>>;
  // PLAN.md §9: and the addresses romva emailed, so betaM hands in only their emails (and bounces).
  res.json({ ...(await betam.reportBrowser(actor(req).id, valid.body)), watch: await replies.watchList(actor(req).id) });
});

/** PLAN.md §9: the Inbox emails betaM read (Gmail's feed) → { bounced, unsubscribed, replied }. */
upworkRouter.post('/betam/inbox', validate({ body: BetamInboxSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof BetamInboxSchema>>;
  const items = valid.body.items.map((one) => ({
    ...one,
    fromName: one.fromName ?? null,
    at: one.at && !Number.isNaN(Date.parse(one.at)) ? new Date(one.at) : null,
  }));
  res.json(await replies.noteInbox(actor(req).id, items, 'betam'));
});

/** { task }: the next due email whose From is connected in this browser (?browser=betaM's id), taken once. */
upworkRouter.get('/betam/next', async (req, res) => {
  const browser = String(req.query['browser'] ?? '').slice(0, 64);
  res.json({ task: browser ? await betam.nextForBrowser(actor(req).id, browser) : null });
});

/** betaM's Find my mailboxes → Add to romva: a "signed in in this browser" mailbox. */
upworkRouter.post('/betam/mailboxes', validate({ body: AddBrowserMailboxSchema }), async (req, res) => {
  const { valid } = req as ValidatedRequest<z.infer<typeof AddBrowserMailboxSchema>>;
  const all = await mailboxes.addBrowserMailbox(actor(req).id, valid.body);
  res.json({ mailboxes: all.filter((box) => box.kind === 'browser') });
});

upworkRouter.post('/watch', validate({ body: WatchBeatSchema }), async (req, res) => {
  const body = (req as ValidatedRequest<WatchBeatInput>).valid.body;
  if (!req.user?.upworkTokenId) throw new BadRequestError('Only betaU (with an Upwork token) reports a watch.');
  await watchBeat({ id: req.user.id, tokenId: req.user.upworkTokenId }, body);
  res.status(204).end();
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

// ------------------------------------------------------------------ the Activity page (admins only, 2026-12-21)

/** Every Upwork user's searches, what they found and the credits spent; `days` (1–365) left out: all. */
upworkRouter.get('/activity', requireArea('upwork', 'admin'), async (req, res) => {
  const days = Number(req.query['days']);
  res.json(await activityReport(Number.isInteger(days) && days >= 1 && days <= 365 ? days : null));
});

// ------------------------------------------------------------------ the study log (admins only, hidden from users)

upworkRouter.get('/study', requireArea('upwork', 'admin'), async (_req, res) => {
  res.json(await studyCounts());
});

/** The cases not downloaded before (`?all=1`: every case), as a JSON file; they are marked downloaded. */
upworkRouter.get('/study/download', requireArea('upwork', 'admin'), async (req, res) => {
  const all = req.query['all'] === '1' || req.query['all'] === 'true';
  const file = await downloadStudy(all);
  const day = new Date().toISOString().slice(0, 10);
  res.setHeader('content-disposition', `attachment; filename="betaU-study-${day}.json"`);
  res.json(file);
});

upworkRouter.get('/users', requireArea('upwork', 'admin'), async (_req, res) => {
  res.json(await upwork.listUpworkUsers());
});

upworkRouter.get('/token', async (req, res) => {
  if (!req.user?.upworkTokenId) throw new BadRequestError('Send an Upwork token.');
  res.json(await tokens.describeToken(req.user.upworkTokenId));
});

// ------------------------------------------------------------------ betaU from romva (PLAN.md §3 C)

const betaUUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } });

/** The newest betaU on romva: { latest: { version, size, uploadedAt } | null }. */
upworkRouter.get('/betau', async (_req, res) => {
  res.json({ latest: await builds.latestBuild() });
});

/** The newest betaU, as this user's own copy (the website's sign-in, not a token). */
upworkRouter.get('/betau/download', async (req, res) => {
  if (req.user?.upworkTokenId) throw new ForbiddenError('betaU is downloaded on the website.');
  const { name, zip } = await builds.downloadBuild(actor(req).id);
  res.setHeader('content-type', 'application/zip');
  res.setHeader('content-disposition', `attachment; filename="${name}"`);
  res.send(zip);
});

/** An Upwork Admin uploads betaU (a .zip of its folder): only its own files are kept. */
upworkRouter.post('/betau', requireArea('upwork', 'admin'), betaUUpload.single('zip'), async (req, res) => {
  const file = (req as typeof req & { file?: Express.Multer.File }).file;
  if (!file) throw new BadRequestError('Choose the betaU .zip file.');
  res.status(201).json(await builds.uploadBuild(actor(req).id, file.buffer));
});

// ------------------------------------------------------------------ betaU's logs (2026-12-22; read by the Super Admin only)

upworkRouter.post('/betau-logs', validate({ body: BetaULogsSchema }), async (req, res) => {
  const body = (req as ValidatedRequest<BetaULogsInput>).valid.body;
  if (!req.user?.upworkTokenId) throw new BadRequestError('Only betaU (with an Upwork token) sends its log.');
  res.json({ saved: await saveLogs({ id: req.user.id, tokenId: req.user.upworkTokenId }, betaUVersion(req), body) });
});

upworkRouter.get('/betau-logs', requireSuperAdmin, async (_req, res) => {
  res.json(await logUsers());
});

/** `user` left out: every user; `new=1`: the lines not downloaded before, else `days` 1–30 (7). It marks its lines. */
upworkRouter.get('/betau-logs/download', requireSuperAdmin, validate({ query: BetaULogFileQuerySchema }), async (req, res) => {
  const { user, days, new: onlyNew } = (req as ValidatedRequest<unknown, unknown, BetaULogFileQuery>).valid.query;
  res.setHeader('content-type', 'text/plain; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="betaU-logs-${new Date().toISOString().slice(0, 10)}.txt"`);
  await pipeline(Readable.from(logFile({ ...(user ? { userId: user } : {}), days, onlyNew: onlyNew === '1' })), res);
});

// ------------------------------------------------------------------ the users' work log (2026-12-29; read by the Super Admin only)

upworkRouter.post('/work-log', validate({ body: WorkClicksSchema }), async (req, res) => {
  if (req.user?.upworkTokenId) throw new ForbiddenError('Only the website sends its clicks.');
  const body = (req as ValidatedRequest<WorkClicksInput>).valid.body;
  res.json({ saved: await saveClicks(actor(req).id, body) });
});

upworkRouter.get('/work-log', requireSuperAdmin, async (_req, res) => {
  res.json(await workUsers());
});

/** `user` left out: every user; `new=1`: the jobs with a step not downloaded before, else `days` 1–90 (30). It marks its steps. */
upworkRouter.get('/work-log/download', requireSuperAdmin, validate({ query: WorkFileQuerySchema }), async (req, res) => {
  const { user, days, new: onlyNew } = (req as ValidatedRequest<unknown, unknown, WorkFileQuery>).valid.query;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="romva-work-log-${new Date().toISOString().slice(0, 10)}.json"`);
  await pipeline(Readable.from(workFile({ ...(user ? { userId: user } : {}), days, onlyNew: onlyNew === '1' })), res);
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
