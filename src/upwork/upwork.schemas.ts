import { z } from 'zod';
import { domainOf, linkedinUrl } from './contact-text.js';
import { PROMPT_MAX } from './proposal-text.js';
import { STYLE_MAX } from './mail-styles.js';

/** Longest job description kept: the rest is cut, so one job cannot fill the database. */
export const MAX_DESCRIPTION = 20_000;

const text = (max: number) =>
  z
    .string()
    .trim()
    .transform((value) => value.slice(0, max))
    .nullish();
export const AI_SITE_VALUES = ['chatgpt', 'gemini', 'claude', 'deepseek', 'grok'] as const;

const count = z.number().int().min(0).max(1_000_000).nullish();
const money = z.number().min(0).max(100_000_000).nullish();

const OneReviewSchema = z
  .object({ rating: z.number().min(0).max(5).nullish(), review: text(3_000) })
  .transform(({ rating, review }) => ({ rating: rating || null, review: review ?? '' }))
  .nullish()
  .transform((one) => (one && (one.review || one.rating) ? one : null));
/** A past job of the client with both reviews (`PastJob` in `reviews.ts`). */
const PastJobSchema = z
  .object({ title: text(300), dates: text(60), freelancer: text(100), byFreelancer: OneReviewSchema, byClient: OneReviewSchema })
  .transform((job) => ({ ...job, title: job.title ?? '', dates: job.dates || null, freelancer: job.freelancer ?? '' }));

/** One scraped Upwork job (the betaU extension). Only `upworkId`, `url` and `title` are required. */
export const UpworkJobInputSchema = z.object({
  /** Upwork's job id: the `~01…` in the job's link (with or without the `~`). */
  upworkId: z
    .string()
    .trim()
    .regex(/^~?[0-9a-z]{6,40}$/i, 'Not an Upwork job id.')
    .transform((value) => (value.startsWith('~') ? value : `~${value}`)),
  url: z.url().max(1000),
  title: z.string().trim().min(1, 'The job has no title.').transform((value) => value.slice(0, 500)),
  description: z
    .string()
    .nullish()
    .transform((value) => (value ?? '').trim().slice(0, MAX_DESCRIPTION)),
  category: text(200),
  skills: z
    .array(z.string().trim().min(1).max(100))
    .max(60)
    .nullish()
    .transform((value) => [...new Set(value ?? [])]),
  experienceLevel: text(100),
  duration: text(100),
  workload: text(100),
  locationLimit: text(300),
  postedAt: z.iso.datetime({ offset: true }).nullish(),
  payType: z.enum(['hourly', 'fixed']).nullish(),
  hourlyMin: money,
  hourlyMax: money,
  fixedBudget: money,
  proposals: text(50),
  interviewing: count,
  invitesSent: count,
  connects: count,
  clientCountry: text(100),
  clientCity: text(100),
  clientRating: z.number().min(0).max(5).nullish(),
  clientReviews: count,
  clientSpent: money,
  clientHires: count,
  clientJobsPosted: count,
  clientHireRate: z.number().int().min(0).max(100).nullish(),
  clientPaymentVerified: z.boolean().nullish(),
  clientMemberSince: text(50),
  clientName: text(50),
  /** The client's people from the reviews, newest first (betaU 1.4.6+). */
  clientNames: z
    .array(z.string().trim().min(1).max(50))
    .max(3)
    .nullish()
    .transform((value) => [...new Set(value ?? [])]),
  clientCompany: text(100),
  clientAvgHourly: money,
  clientHours: z.number().int().min(0).max(1_000_000_000).nullish(),
  clientIndustry: text(100),
  clientCompanySize: text(100),
  /** betaU 2.3.0+: Upwork's own id of the client's account (`buyer.company.companyId`): the client known again. */
  clientUpworkId: text(100),
  /**
   * betaU 1.8.5+: the screening questions Upwork asks with a proposal, in order ([]: none).
   * Left out (older betaU, or not read): the ones known stay.
   */
  screeningQuestions: z
    .array(z.string().trim().min(1).max(1000))
    .max(20)
    .nullish(),
  source: z.enum(['page', 'watch']).nullish(),
  /**
   * betaU 1.5.0+: read on the page: the "About the client" box and the client's recent
   * history (their reviews). Kept on the job (not shown) for Find people and "Copy reviews".
   */
  context: z
    // betaU 2.3.1+: freelancerReviews = the freelancers' reviews of the client ("Copy reviews").
    // clientReviews (2.2.0–2.3.0: the client's own reviews of their freelancers) is taken and not kept.
    .object({
      about: text(3_000),
      reviews: text(10_000),
      freelancerReviews: text(10_000),
      clientReviews: text(10_000),
      /**
       * betaU 2.6.0+ (PLAN.md §3 B): the client's recent history as the page shows it, WITH the "To freelancer:"
       * parts (their names are left out of the client's), for romva's rules (`client-rules.ts`); or the same
       * from Upwork's own data (the Upwork API refresh), each job's review of the client and its freelancer.
       */
      history: text(15_000),
      historyItems: z
        .array(z.object({ review: text(3_000), freelancer: text(100) }))
        .max(30)
        .nullish(),
      /**
       * betaU 3.1.3+: each past job with both reviews, marked by who wrote it (`reviews.ts`), kept on the client
       * (`client-reviews.ts`). A list that cannot be read never stops the job's save.
       */
      pastJobs: z.array(PastJobSchema).max(200).nullish().catch(null),
    })
    .nullish(),
  /**
   * betaU 1.5.0+: the quick find it asked before saving (`POST /quick-find/question`):
   * the AI's answer, or why there is none. romva then asks nothing more for this job.
   */
  quickFind: z
    .object({
      site: z.enum(AI_SITE_VALUES),
      answer: z.string().max(100_000).nullish(),
      failed: z.string().max(2_000).nullish(),
      /** betaU 1.6.7+: `api` when romva asked with the user's key (`POST /quick-find/run`); left out: betaU's window. */
      via: z.enum(['api', 'tab']).nullish(),
    })
    .nullish(),
});

export const SaveUpworkJobsSchema = z.object({
  jobs: z.array(UpworkJobInputSchema).min(1).max(50),
});

/** betaU, before it saves a job: what to ask the quick-find AI about it, if anything. */
/**
 * betaU 2.6.0+ (PLAN.md §3 B) asks before every save, the quick find on or off: `source` (a watch's job may be
 * skipped) and its dashboard's "Hide clients known only by their country" (`knownClients`, on when left out).
 */
export const QuickFindQuestionSchema = z.object({
  job: UpworkJobInputSchema,
  source: z.enum(['page', 'watch']).optional(),
  knownClients: z.boolean().optional(),
});
/** betaU 2.1.0+: `backup` asks with the key on the quick find's backup (its own AI was busy with another job). */
export const QuickFindRunSchema = z.object({ job: UpworkJobInputSchema, backup: z.boolean().optional() });
/** betaU 2.3.0+: a watch's job skipped because the quick find (`site`) found nothing about its client. */
export const QuickFindNobodySchema = z.object({ job: UpworkJobInputSchema, site: z.enum(AI_SITE_VALUES) });

export const UpworkJobStatusSchema = z.enum(['new', 'saved', 'applied', 'reply', 'warm', 'flagged', 'skipped']);

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');

/** The list's sorts: one per column header, plus the Sort menu's own (oldest, spent). */
export const UPWORK_SORTS = [
  'newest', 'oldest', 'title', 'budget', 'hours', 'period', 'client', 'country', 'city', 'company',
  'review', 'contact', 'savedBy', 'joined', 'posted', 'removed', 'spent',
] as const;
export type UpworkSort = (typeof UPWORK_SORTS)[number];
/** Which way a sort starts: names A–Z, dates and amounts newest / most first, the Trash soonest gone first. */
export const UPWORK_SORT_DIR: Record<UpworkSort, 'asc' | 'desc'> = {
  newest: 'desc', oldest: 'asc', title: 'asc', budget: 'desc', hours: 'desc', period: 'desc', client: 'asc',
  country: 'asc', city: 'asc', company: 'asc', review: 'desc', contact: 'desc', savedBy: 'asc', joined: 'asc',
  posted: 'desc', removed: 'asc', spent: 'desc',
};

export const ListUpworkJobsQuerySchema = z.object({
  /** Up to a reply's whole summary, pasted from the inbox. */
  q: z.string().trim().max(2000).optional(),
  status: UpworkJobStatusSchema.optional(),
  payType: z.enum(['hourly', 'fixed']).optional(),
  /** Scraped on or after / before or on (the date, in `tz`). */
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  verified: z.enum(['true', 'false']).optional(),
  /** Upwork Admin: one user's jobs. */
  userId: z.uuid().optional(),
  /** `true`: the jobs in the Trash (removed for good 10 days after they were deleted). */
  trash: z.enum(['true', 'false']).optional(),
  /**
   * The list's tabs: `true` only the Applied and Reply jobs (the Applied tab), `false` all but them (the Jobs tab).
   * A `status` asked for wins over `false`. Unset: every status. The Trash holds every status.
   */
  applied: z.enum(['true', 'false']).optional(),
  /** Every column header of the list sorts (`newest`: the "#" column, the order the jobs were saved in). */
  sort: z.enum(UPWORK_SORTS).default('newest'),
  /** A header clicked once more: the other way round. Unset: each sort's own way (UPWORK_SORT_DIR). */
  dir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  tz: z.string().max(60).default('America/New_York'),
});

export const UpdateUpworkJobSchema = z
  .object({
    status: UpworkJobStatusSchema.optional(),
    notes: z.string().max(5000).nullable().optional(),
    /** Read (the eye in the list, or opening the job) or unread again. */
    read: z.boolean().optional(),
    /** Marked important (the flag in the list) or not any more. */
    important: z.boolean().optional(),
  })
  .refine(
    (value) => value.status !== undefined || value.notes !== undefined || value.read !== undefined || value.important !== undefined,
    { message: 'Supply status, notes, read or important.' },
  );

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => value || null);
const website = optional(300)
  .refine((value) => value === null || domainOf(value) !== null, 'Not a website.')
  .transform((value) => (value && !/^https?:\/\//i.test(value) ? `https://${value}` : value));
const email = optional(200).refine((value) => value === null || z.email().safeParse(value).success, 'Not an email address.');
const phone = optional(40).refine(
  (value) => value === null || (/^[+(\d][\d\s().x/+-]*$/i.test(value) && value.replace(/\D/g, '').length >= 7),
  'Not a phone number.',
);
const linkedin = (kind: 'in' | 'company') =>
  optional(300)
    .refine((value) => value === null || linkedinUrl(value, kind) !== null, `Not a LinkedIn link (linkedin.com/${kind}/…).`)
    .transform((value) => (value ? linkedinUrl(value, kind) : null));

export const SEARCH_SERVICE_VALUES = ['hunter', 'tavily', 'prospeo', 'icypeas', 'signalhire', 'contactout', ...AI_SITE_VALUES] as const;
export const KEY_SERVICE_VALUES = ['hunter', 'tavily', 'prospeo', 'icypeas', 'signalhire', 'contactout', 'openai', 'gemini', 'anthropic', 'deepseek', 'xai'] as const;

const personId = z.string().trim().min(1).max(40);
const via = z.enum(['api', 'tab']).nullish();

/** Find contact info: the service or AI (else the user's default), for one person (else the company's). */
export const FindContactSchema = z.object({
  service: z.enum(SEARCH_SERVICE_VALUES).nullish(),
  personId: personId.nullish(),
  /** An AI: through the user's API key, or in a new tab (betaU). Unset: the key when there is one. */
  via,
  again: z.boolean().optional(),
  /** The key to use this one time: own, provided by an admin, or (an admin) a user's. Unset: the user's choice. */
  keyId: z.uuid().nullish(),
});

/** Find contact info for every person of the job (none yet: the company's poster, CEO or founder). */
export const FindAllContactsSchema = z.object({
  service: z.enum(SEARCH_SERVICE_VALUES).nullish(),
  via,
  keyId: z.uuid().nullish(),
});

/** Find LinkedIn: the AI (else the user's preferred one). */
export const FindLinkedinSchema = z.object({
  ai: z.enum(AI_SITE_VALUES).nullish(),
  via,
  again: z.boolean().optional(),
  /** "Base info only": the search is not told the name, company and website known so far. */
  base: z.boolean().optional(),
  keyId: z.uuid().nullish(),
});

export const PersonParamsSchema = z.object({ id: z.uuid('Not a valid job id.'), personId });
export const MarkPersonSchema = z.object({ right: z.boolean() });
/** Merge: the other card, which goes into this one. */
export const MergePersonSchema = z.object({ withId: personId });

/** "Find same client": the client picked in the pop-up, and which of their people. */
export const UseClientMatchSchema = z.object({ matchId: z.string().trim().min(1).max(60), personIds: z.array(personId).min(1).max(10) });

/** The client's person to show and contact: one of the names the reviews gave. */
export const ClientPersonSchema = z.object({ name: z.string().trim().min(1).max(50) });

/** The job page's Client card, corrected by hand (2026-12-21): an empty field empties it. */
export const ClientInfoSchema = z.object({
  name: optional(50),
  company: optional(100),
  website,
  city: optional(100),
  country: optional(100),
});

/** The contact typed in by hand: it replaces the one saved. */
export const SaveContactSchema = z.object({
  name: optional(100),
  title: optional(100),
  email,
  phone,
  linkedin: linkedin('in'),
  company: optional(100),
  website,
  companyEmail: email,
  companyPhone: phone,
  companyLinkedin: linkedin('company'),
});

/** One person's contact, typed in by hand. */
export const PersonContactSchema = z.object({
  title: optional(100),
  email,
  phone,
  linkedin: linkedin('in'),
});

/** Upwork → Person cards: a card typed in by hand (a name, a LinkedIn, an email or a phone at least). */
export const PersonCardSchema = z.object({
  name: optional(120),
  title: optional(150),
  company: optional(150),
  website,
  city: optional(100),
  country: optional(100),
  linkedin: linkedin('in'),
  email,
  phone,
  notes: optional(3000),
  /** A person kept from one of the user's jobs (`savedId`), or a person of a job, copied with what was found for them. */
  from: z
    .object({ savedId: z.uuid().nullish(), jobId: z.uuid().nullish(), personId: personId.nullish() })
    .refine((from) => from.savedId || (from.jobId && from.personId), 'Say which person to copy.')
    .nullish(),
});
export const PersonCardIdParamsSchema = z.object({ cardId: z.uuid('Not a valid card id.') });
export const DeletePersonCardsSchema = z.object({ ids: z.array(z.uuid()).min(1).max(500) });
export const FindCardContactSchema = z.object({
  service: z.enum(SEARCH_SERVICE_VALUES).nullish(),
  keyId: z.uuid().nullish(),
});

export const AiTaskParamsSchema = z.object({ id: z.uuid('Not a valid task id.') });
export const AiTaskAnswerSchema = z.object({ answer: z.string().min(1).max(100_000) });
export const AiTaskFailedSchema = z.object({ reason: z.string().max(2000).default('') });

/** betaU's watch: every minute while it watches, and once when it stops (`byUser`: Stop was pressed). */
export const WatchBeatSchema = z.object({
  watching: z.boolean(),
  reason: z.string().trim().max(300).nullish(),
  byUser: z.boolean().optional(),
});

/** betaU 3.1.0+: lines of its log (long ones are cut when saved, never refused). */
export const BetaULogsSchema = z.object({
  install: z.uuid(),
  entries: z
    .array(
      z.object({
        n: z.number().int().min(1).max(2_147_483_647),
        // 2020 to 2100: a time PostgreSQL and a Date can hold.
        at: z.number().int().min(1_577_836_800_000).max(4_102_444_800_000),
        kind: z.string(),
        text: z.string(),
        url: z.string().nullish(),
      }),
    )
    .min(1)
    .max(300),
});

/** The Super Admin's download of betaU logs. */
export const BetaULogFileQuerySchema = z.object({
  user: z.uuid().optional(),
  days: z.coerce.number().int().min(1).max(30).default(7),
  /** `1`: only the lines not downloaded before (`days` is not used). */
  new: z.literal('1').optional(),
});

/** The website's clicks for the users' work log (`work-log.ts`): never what is typed. */
export const WorkClicksSchema = z.object({
  clicks: z
    .array(
      z.object({
        /** How long before this request, in ms. */
        ago: z.number().int().min(0).max(86_400_000),
        label: z.string().max(500),
        /** The button's own id on the page ("btn-find-all-contacts"). */
        button: z.string().max(120).nullish(),
        page: z.string().max(120),
        jobId: z.uuid().nullish(),
        personId: z.string().max(100).nullish(),
        /** A tick on or off, or a list's choice. */
        value: z.union([z.boolean(), z.string().max(200)]).nullish(),
        /** A link to another website: only its name ("linkedin.com"). */
        opens: z.string().max(120).nullish(),
      }),
    )
    .min(1)
    .max(200),
});
export type WorkClicksInput = z.infer<typeof WorkClicksSchema>;
export const WorkFileQuerySchema = z.object({
  user: z.uuid().optional(),
  days: z.coerce.number().int().min(1).max(90).default(30),
  /** `1`: only the jobs with a step not downloaded before (`days` is not used). */
  new: z.literal('1').optional(),
});
export type WorkFileQuery = z.infer<typeof WorkFileQuerySchema>;

/** Upwork → My profile. */
export const MyUpworkSchema = z.object({
  preferredAi: z.enum(AI_SITE_VALUES).nullable().optional(),
  defaultService: z.enum(SEARCH_SERVICE_VALUES).nullable().optional(),
  /** The quick find after each saved job: an AI, or "off". */
  quickFind: z.enum([...AI_SITE_VALUES, 'off']).optional(),
  /** A click on the Jobs list's Contact info: every person's, one person's, or ask. */
  contactScope: z.enum(['all', 'one', 'ask']).optional(),
  /** No email from the service clicked: the next ones in this order look (`upwork-settings.ts`, 2026-12-16). */
  contactChain: z
    .object({
      on: z.boolean(),
      order: z.array(z.enum(['prospeo', 'icypeas', 'hunter', 'signalhire', 'contactout'])).max(5),
    })
    .optional(),
  /**
   * The model and effort per search and AI (`ai-models.ts`), as a whole: what one
   * AI's page or API cannot take is read as its default.
   */
  aiModels: z
    .partialRecord(
      z.enum(['light', 'deep']),
      z.partialRecord(
        z.enum(AI_SITE_VALUES),
        z.object({
          window: z.record(z.string().max(20), z.union([z.string().max(40), z.boolean()])).optional(),
          api: z.object({ model: z.string().max(100).optional(), effort: z.string().max(10).optional() }).optional(),
        }),
      ),
    )
    .optional(),
});
// ------------------------------------------------------------------ AI per method, prompts, portfolio, proposals

export const METHOD_VALUES = ['quickFind', 'quickFindBackup', 'findPeople', 'contactAi', 'proposal1', 'proposal2', 'proposal3', 'proposal4', 'proposalHtml', 'proposalCv', 'proposalResume', 'proposalBidCv', 'proposalShort', 'replyChat'] as const;

const methodModels = {
  window: z.record(z.string().max(20), z.union([z.string().max(40), z.boolean()])).optional(),
  api: z.object({ model: z.string().max(100).optional(), effort: z.string().max(10).optional() }).optional(),
};

/** My profile → AI per method: each method's AI, window or key, the key, the models (only what is given changes). */
export const MethodsSchema = z.partialRecord(
  z.enum(METHOD_VALUES),
  z.object({
    site: z.enum([...AI_SITE_VALUES, 'off']).optional(),
    via: z.enum(['window', 'key']).optional(),
    keyId: z.uuid().nullish(),
    ...methodModels,
    /** Proposal step 1 only: the AI looks on the web. */
    webSearch: z.boolean().optional(),
  }),
);

/** The four proposal prompts; null or "": back to the default. Step 2's default, the proposal rule, is long (2026-12-11). */
export const PromptsSchema = z.partialRecord(
  // The four steps' system prompts, and the HTML email's (2026-12-17).
  z.enum(['1', '2', '3', '4', 'html', 'website', 'followup', 'reply', 'resume', 'bidCv', 'shortMail']),
  z.string().max(PROMPT_MAX, `A prompt is ${PROMPT_MAX.toLocaleString('en-US')} characters at most.`).nullable(),
);

export const PortfolioSchema = z.object({
  items: z
    .array(
      z.object({
        title: z.string().trim().min(1, 'Each project needs a title.').max(200),
        link: z
          .string()
          .trim()
          .max(500)
          .nullish()
          .transform((value) => value || null)
          .refine((value) => value === null || /^https?:\/\/\S+$/i.test(value), 'A link starts with http:// or https://.'),
        description: z.string().trim().max(2000).nullish().transform((value) => value || null),
        skills: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
        /** PLAN.md §4: a picture for the email's work cards. */
        image: z.string().trim().max(500).nullish().transform((value) => value || null),
      }),
    )
    .max(50, 'At most 50 projects.'),
});

export const KeyCapSchema = z.object({ monthlyCap: z.number().int().min(1).max(1_000_000).nullable(), keyId: z.uuid().nullish() });

export const ProposalStepParamsSchema = z.object({ id: z.uuid('Not a valid job id.'), step: z.coerce.number().int().min(1).max(4) });
/** One run's choice from the ▾ menu: another AI, the window, or a key. Left out: the step's own (My profile). */
export const GenerateStepSchema = z.object({
  site: z.enum(AI_SITE_VALUES).nullish(),
  via,
  keyId: z.uuid().nullish(),
});
/** A step's text typed by the user, and (steps 2–4) its title, the email subject (left out: it stays). */
export const StepTextSchema = z.object({ text: z.string().max(20_000), subject: z.string().max(300).nullish() });
/** Run all (2026-12-17): with reference work (the default) or without. */
/** `short` (2026-12-29): then the resume, the cover letter and the short email, which is what Apply sends. */
export const RunAllSchema = z.object({ reference: z.boolean().optional(), applyFrom: z.uuid().nullish(), short: z.boolean().optional() });
/** What Apply sends for the job: the full proposal, or the short email with the resume and the cover letter (PLAN.md §18). */
export const MailKindSchema = z.object({ kind: z.enum(['full', 'short']) });
/** Which of the two files the short email sends (2026-12-30): at least one. */
export const ShortFilesSchema = z.object({ resume: z.boolean(), letter: z.boolean() }).refine((v) => v.resume || v.letter, 'Pick at least one.');
export const CvFactsSchema = z.object({ facts: z.string().max(40_000) });
const Lines = z.array(z.string().max(2000)).max(40);
/** The short email's cover letter, edited by hand (cleaned in `bid-cv.ts`). */
export const BidCvSchema = z.object({
  cv: z.object({
    role: z.string().max(300),
    greeting: z.string().max(300),
    need: z.string().max(3000),
    steps: z.array(z.string().max(2000)).max(20),
    fit: z.array(z.object({ need: z.string().max(500), me: z.string().max(2000) })).max(20),
    firstWeek: z.string().max(3000),
    closing: z.string().max(3000),
  }),
});
/** The short email's resume, edited by hand. */
export const ResumeSchema = z.object({
  cv: z.object({
    role: z.string().max(300),
    summary: z.string().max(3000),
    experience: z.array(z.object({ title: z.string().max(300), company: z.string().max(300), dates: z.string().max(200), points: z.array(z.string().max(2000)).max(20) })).max(20),
    skills: Lines,
    education: Lines,
    certificates: Lines,
    languages: Lines,
  }),
});
export const ShortMailSchema = z.object({ text: z.string().trim().min(1, 'The email is empty.').max(8000), subject: z.string().max(300).nullish() });
/** This job's own system prompt for one step (the card's ✎); null: back to the user's system prompt. */
export const JobPromptSchema = z.object({
  step: z.number().int().min(1).max(4),
  text: z.string().max(PROMPT_MAX, `A prompt is ${PROMPT_MAX.toLocaleString('en-US')} characters at most.`).nullable(),
});
/** The bidder on a job's Proposal tab: the name (null or empty: none) and the country. */
export const BidderSchema = z.object({
  name: z.string().max(80).nullable(),
  country: z.string().max(60).nullable(),
  /** The bidder's postal address (the email footer's; left out: the job keeps the one it has). */
  address: z.string().max(300).nullish(),
  /** The hourly rate (2026-12-21; step 2 writes it in the proposal; left out: the job keeps the one it has). */
  rate: z.string().max(40).nullish(),
  /** The WhatsApp number (2026-12-29, the email footer's; left out: the job keeps the one it has, another bidder starts without). */
  whatsapp: z.string().max(40).nullish(),
});
/** A bidder profile (2026-12-23); `oldName`: the one edited (null: a new one). Checked further in `bidders.ts`. */
export const BidderProfileSchema = z.object({
  oldName: z.string().trim().min(1).max(80).nullish(),
  name: z.string().trim().min(1, 'Write the bidder’s name.').max(80),
  country: z.string().max(60).nullable().default(null),
  address: z.string().max(300).nullable().default(null),
  rate: z.string().max(40).nullable().default(null),
  birth: z.string().max(10).nullable().default(null),
  title: z.string().max(120).nullable().default(null),
  whatsapp: z.string().max(40).nullable().default(null),
  phone: z.string().max(40).nullable().default(null),
  email: z.string().max(200).nullable().default(null),
  linkedin: z.string().max(300).nullable().default(null),
  website: z.string().max(300).nullable().default(null),
  notes: z.string().max(2000).nullable().default(null),
  mailboxes: z.array(z.string().max(200)).max(100).default([]),
});
export const BidderQuerySchema = z.object({ name: z.string().trim().min(1).max(80) });

// Proposal emails (PLAN.md §1 phase 2, 2026-12-17).
/** An app-password mailbox: a known service, or another server (host, port, TLS). */
export const AddMailboxSchema = z.object({
  provider: z.enum(['gmail', 'yahoo', 'icloud', 'zoho', 'murena', 'other']),
  address: z.string().trim().min(3).max(200),
  password: z.string().min(1).max(300),
  host: z.string().trim().max(200).nullish(),
  port: z.number().int().min(1).max(65535).nullish(),
  secure: z.boolean().nullish(),
});
/** Phase 3: a mailbox betaU sends from in the browser (Gmail, Outlook.com, Outlook for work or school); betaM also Yahoo and AOL. */
export const AddBrowserMailboxSchema = z.object({
  provider: z.enum(['gmail', 'outlook', 'office', 'yahoo', 'aol']),
  address: z.string().trim().min(3).max(200),
});
/** betaM's 5-minute report (PLAN.md §8B): its browser and the mail signed in there. */
export const BetamReportSchema = z.object({
  betamId: z.string().trim().min(8).max(64),
  name: z.string().trim().max(80).default('Chrome'),
  version: z.string().max(20).nullish(),
  mailboxes: z.array(z.object({ provider: z.enum(['gmail', 'outlook', 'office', 'yahoo', 'aol']), address: z.string().trim().min(3).max(200) })).max(50),
});
export const MailboxParamsSchema = z.object({ mailboxId: z.uuid('Not a valid mailbox id.') });
/** An email betaU sends from the browser (phase 3). */
export const MailTaskParamsSchema = z.object({ id: z.uuid('Not a valid email id.') });
export const MailTaskFailedSchema = z.object({ reason: z.string().max(2000).default('') });
export const OutlookConnectSchema = z.object({ returnPath: z.string().max(300).optional() });
/** My profile → Mail: the postal address, the "no more emails" line, the unsubscribe link on/off, the ★ style (left out: it stays). */
export const UpworkMailSettingsSchema = z.object({
  optOut: z.string().max(200).nullish(),
  unsubscribeLink: z.boolean().nullish(),
  defaultStyle: z.string().max(64).nullish(),
  dailyLimit: z.number().int().min(1).max(2000).nullish(),
  /** PLAN.md §6: Inbox first, and Compose in the reader's working hours. */
  firstPlain: z.boolean().nullish(),
  workHours: z.boolean().nullish(),
  /** PLAN.md §9: the auto follow-up, and its days. */
  autoFollow: z.boolean().nullish(),
  autoFollowDays: z.number().int().min(1).max(30).nullish(),
});
/** The footer's signature of one bidder (2026-12-23); empty fields are left out of the email. */
export const SignatureSchema = z.object({
  bidder: z.string().trim().min(1).max(80),
  layout: z.enum(['lines', 'logo']).optional(),
  logo: z.string().max(500).nullish(),
  title: z.string().max(120).nullish(),
  address: z.string().max(300).nullish(),
  phone: z.string().max(40).nullish(),
  mobile: z.string().max(40).nullish(),
  whatsapp: z.string().max(40).nullish(),
  website: z.string().max(300).nullish(),
  closing: z.string().max(600).nullish(),
  banner: z.string().max(500).nullish(),
  bannerLink: z.string().max(500).nullish(),
});
export const SignatureQuerySchema = z.object({ bidder: z.string().trim().min(1).max(80) });
/** PLAN.md §9: a job's auto follow-up cancelled, or planned again. */
export const AutoFollowSchema = z.object({ on: z.boolean() });
export const MailMarkParamsSchema = z.object({ markId: z.uuid('Not a valid mark id.') });
/** PLAN.md §9: Inbox emails betaM read (Gmail's feed): from people romva emailed, and mail systems. */
export const BetamInboxSchema = z.object({
  betamId: z.string().trim().min(8).max(64),
  items: z
    .array(
      z.object({
        mailbox: z.string().trim().min(3).max(200),
        key: z.string().trim().min(1).max(500),
        fromEmail: z.string().trim().min(3).max(200),
        fromName: z.string().max(200).nullish(),
        subject: z.string().max(500).default(''),
        snippet: z.string().max(5000).default(''),
        at: z.string().max(40).nullish(),
      }),
    )
    .max(100),
});
/** A mailbox's warm-up on or off (PLAN.md §6). */
export const WarmupSchema = z.object({ on: z.boolean() });

/** PLAN.md §7: the gap between two emails of a mailbox (minutes, 0 = none) and ±1 minute at random. */
export const SendGapSchema = z.object({ minutes: z.number().int().min(0).max(120).optional(), random: z.boolean().optional() });
export const NoMoreEmailSchema = z.object({ email: z.string().trim().min(3).max(200) });
export const MailStyleSchema = z.object({ name: z.string().trim().max(80), html: z.string().min(1).max(STYLE_MAX) });
export const MailStyleChangeSchema = z.object({ name: z.string().trim().max(80).optional(), html: z.string().min(1).max(STYLE_MAX).optional() });
export const StyleParamsSchema = z.object({ styleId: z.uuid('Not a valid style id.') });
/** A job's HTML style (null: the user's ★ one) and who makes the HTML. */
export const StyleChoiceSchema = z.object({
  style: z.string().max(64).nullish(),
  by: z.enum(['romva', 'ai', 'website', 'free']).nullish(),
  /** PLAN.md §4: the job's brand style ("theme:<key>" or a brand style id; null: the ★ one). */
  brand: z.string().max(64).nullish(),
  pictures: z.object({ refs: z.boolean().optional(), portfolio: z.boolean().optional() }).nullish(),
  design: z.number().int().min(0).max(2).nullish(),
});

// ------------------------------------------------------------------ PLAN.md §4: website look, edit tools, brands, Compose

export const GenerateHtmlSchema = z.object({
  site: z.enum(AI_SITE_VALUES).nullish(),
  via,
  keyId: z.uuid().nullish(),
  mode: z.enum(['ai', 'website', 'free']).nullish(),
  designs: z.number().int().min(1).max(3).nullish(),
});
/** The CV with the proposal (2026-12-23): the tick, and the file asked for. */
export const CvOnSchema = z.object({ on: z.boolean() });
export const CvFileQuerySchema = z.object({ format: z.enum(['pdf', 'docx']).default('pdf') });
export const HtmlEditSchema = z.object({ html: z.string().max(600_000).nullish(), keep: z.boolean().optional() });
const hex = z.string().regex(/^#[0-9a-f]{6}$/i, 'A color is #rrggbb.');
export const RecolorSchema = z.object({ map: z.record(hex, hex).nullish(), brand: z.string().max(64).nullish() });
export const TestMailSchema = z.object({
  mailboxId: z.uuid('Pick a mailbox to send from.'),
  // Who gets the test (user, 2026-12-20): empty = the mailbox's own address.
  to: z.union([z.literal(''), z.email('Type a whole email address.').max(254)]).nullish(),
});
export const BrandSchema = z.object({
  name: z.string().trim().max(60).optional(),
  colors: z.object({ main: hex.optional(), accent: hex.optional(), bg: hex.optional(), text: hex.optional(), soft: hex.optional() }).optional(),
  font: z.string().trim().max(120).optional(),
  buttonShape: z.enum(['round', 'square', 'pill']).optional(),
  header: z.enum(['left', 'center', 'banner']).optional(),
  logoUrl: z.string().trim().max(500).nullish(),
  website: z.string().trim().max(500).nullish(),
  bookingUrl: z.string().trim().max(500).nullish(),
});
export const BrandParamsSchema = z.object({ brandId: z.uuid('Not a valid brand style id.') });
export const BrandStarSchema = z.object({ id: z.uuid().nullable() });
export const MailImageSchema = z.object({ data: z.string().min(10).max(3_000_000), name: z.string().max(200).nullish() });
export const MailImageParamsSchema = z.object({ imageId: z.uuid('Not a valid picture id.') });
export const SitePictureSchema = z.object({ url: z.string().trim().min(4).max(500) });
const aiRoute = { site: z.enum(AI_SITE_VALUES).nullish(), via, keyId: z.uuid().nullish() };
export const BrandAiSchema = z.object({ describe: z.string().trim().max(600).nullish(), website: z.string().trim().max(500).nullish(), ...aiRoute });
export const BlockAiSchema = z.object({ html: z.string().min(1).max(40_000), ask: z.string().trim().min(2).max(500), brand: z.string().max(64).nullish(), ...aiRoute });
/** Follow up (2026-12-20): its text (typed or the AI's), the AI that writes it, and Send. */
export const FollowUpTextSchema = z.object({ text: z.string().max(8000).nullable() });
export const FollowUpAiSchema = z.object({ ...aiRoute });
export const FollowUpSendSchema = z.object({ text: z.string().max(8000).nullish() });
/** The Reply tab's chat (2026-12-28): a prompt (null: a normal reply to the client; long: the job and the proposal may be in it), the client's email pasted, a text changed, Send. */
export const ReplyAskSchema = z.object({ text: z.string().trim().max(60_000, 'The prompt is too long.').nullish(), ...aiRoute });
/** A question in an Ask session (2026-12-29); no session: a new one. */
export const ReplyQuestionSchema = z.object({ text: z.string().trim().min(1, 'Write your question first.').max(60_000, 'The question is too long.'), sessionId: z.uuid('Not a valid session id.').nullish(), ...aiRoute });
export const ReplySessionParamsSchema = z.object({ id: z.uuid('Not a valid job id.'), sessionId: z.uuid('Not a valid session id.') });
export const ReplyTextSchema = z.object({ text: z.string().trim().min(1, 'Write something first.').max(20_000) });
export const ReplyMessageParamsSchema = z.object({ id: z.uuid('Not a valid job id.'), messageId: z.uuid('Not a valid message id.') });
export const MailAiParamsSchema = z.object({ aiId: z.uuid('Not a valid AI run id.') });
export const MailDailyLimitSchema = z.object({ dailyLimit: z.number().int().min(1).max(2000) });
const recipient = z.object({ email: z.string().trim().min(3).max(200), name: z.string().trim().max(120).nullish() });
export const DraftSchema = z.object({
  to: z.array(recipient).max(200).optional(),
  purpose: z.enum(['intro', 'followup', 'thanks', 'other']).optional(),
  brief: z.string().max(3000).optional(),
  subject: z.string().max(300).optional(),
  text: z.string().max(20_000).optional(),
  html: z.string().max(600_000).nullish(),
  styleKey: z.string().max(64).nullish(),
  brand: z.string().max(64).nullish(),
  by: z.enum(['romva', 'free', 'edit']).optional(),
  design: z.number().int().min(0).max(2).optional(),
  usePortfolio: z.boolean().optional(),
});
export const DraftParamsSchema = z.object({ draftId: z.uuid('Not a valid draft id.') });
export const DraftAiSchema = z.object({ what: z.enum(['words', 'design']), designs: z.number().int().min(1).max(3).nullish(), ...aiRoute });
export const DraftSendSchema = z.object({ mailboxId: z.uuid('Pick a mailbox to send from.'), test: z.boolean().optional() });
export const FollowUpSchema = z.object({ jobUserId: z.uuid() });
/** PLAN.md §12: the folders of the user's password mailboxes. */
const mailFolder = z.enum(['inbox', 'spam', 'sent', 'drafts', 'archive', 'trash']);
const mailUid = z.coerce.number().int().min(1).max(4_294_967_295);
const mailValidity = z.string().regex(/^\d{1,20}$/, 'Load the list again.');
const mailPlace = { folder: mailFolder, uid: mailUid, validity: mailValidity };
const mailTo = z.array(z.string().max(200)).max(30);
const fresh = z.enum(['1']).optional();
export const MailBoxParamsSchema = z.object({ boxId: z.uuid('Not a valid mailbox id.') });
/** A mailbox, or `all` (every password mailbox together). */
export const MailListParamsSchema = z.object({ boxId: z.union([z.literal('all'), z.uuid('Not a valid mailbox id.')]) });
export const MailFoldersQuerySchema = z.object({ fresh });
export const MailListQuerySchema = z.object({ folder: mailFolder.default('inbox'), page: z.coerce.number().int().min(1).max(100_000).default(1), q: z.string().trim().max(200).default(''), view: z.enum(['all', 'focused', 'other']).default('all'), only: z.enum(['all', 'unread', 'flagged']).default('all'), order: z.enum(['new', 'old']).default('new'), fresh });
export const MailPlaceSchema = z.object(mailPlace);
export const MailFileQuerySchema = z.object({ ...mailPlace, part: z.string().regex(/^\d+(\.\d+)*$/) });
export const MailActSchema = z.object({
  folder: mailFolder,
  validity: mailValidity,
  uids: z.array(mailUid).min(1).max(300),
  action: z.enum(['read', 'unread', 'flag', 'unflag', 'spam', 'notspam', 'archive', 'inbox', 'trash', 'restore']),
});
export const MailReplySchema = z.object({ ...mailPlace, to: mailTo, subject: z.string().max(500).default(''), text: z.string().max(50_000), anyway: z.boolean().default(false) });
export const MailForwardSchema = z.object({ ...mailPlace, to: mailTo, text: z.string().max(50_000).default(''), anyway: z.boolean().default(false) });
export const MailReadAllSchema = z.object({ folder: mailFolder });
/** PLAN.md §17: the emails romva sent and everyone they went to. */
export const MailTrackQuerySchema = z.object({
  q: z.string().trim().max(200).default(''),
  status: z.enum(['all', 'waiting', 'sent', 'replied', 'bounced', 'unsubscribed', 'failed']).default('all'),
  kind: z.enum(['all', 'proposal', 'full', 'short', 'followup', 'email', 'reply', 'forward']).default('all'),
  from: z.string().trim().max(320).default(''),
  days: z.coerce.number().int().min(0).max(3650).default(0),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});
export const MailTrackPersonSchema = z.object({ email: z.string().trim().toLowerCase().max(320).pipe(z.email('Not an email address.')) });
export const MailReplyAiSchema = z.object({ ...mailPlace, notes: z.string().max(3000).default(''), ...aiRoute });
export const MailBoxDraftSchema = z.object({
  uid: mailUid,
  validity: mailValidity,
  to: mailTo,
  subject: z.string().max(500).default(''),
  text: z.string().max(200_000),
  send: z.boolean().default(false),
  anyway: z.boolean().default(false),
});
export const ApplySchema = z.object({
  mailboxId: z.uuid('Pick a mailbox to send from.'),
  /** One email or several (one email to them all); none: who the page shows. */
  to: z.union([z.string().trim().min(3).max(200), z.array(z.string().trim().min(3).max(200)).max(20)]).nullish(),
});
/** The emails picked on Apply's ▾ ([] = romva's pick). */
export const MailToSchema = z.object({ to: z.array(z.string().trim().max(200)).max(20) });
/** Step 1: the works (their places in its list, from 1) step 2 writes from. */
export const ProposalPicksSchema = z.object({ picks: z.array(z.number().int().min(1).max(99)).max(99) });
export const ProposalNoteSchema = z.object({ note: z.string().max(1000).nullable() });
/** "Use value" on card 1: step 2 gets step 1's links (only the links), or nothing from step 1. */
export const ProposalUseLinksSchema = z.object({ use: z.boolean() });

export const KeyParamsSchema = z.object({ service: z.enum(KEY_SERVICE_VALUES) });
export const SaveKeySchema = z.object({
  key: z.string().trim().min(8, 'This key is too short.').max(500),
  accountEmail: z.email().max(200).nullish(),
  /** Replaces this key; `add`: one more key of the service. Neither: the default key. */
  keyId: z.uuid().nullish(),
  add: z.boolean().nullish(),
});
/** Stops a running search: Find people, or the job's (no `personId`) or a person's contact info. */
export const StopSearchSchema = z.object({ kind: z.enum(['linkedin', 'contact']), personId: z.string().min(1).max(100).nullish() });

/** Which of the service's keys; left out: the default one. */
export const KeyIdQuery = z.object({ keyId: z.uuid('Not a valid key id.').optional() });

export const DeleteUpworkJobsSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(500),
});

export const UpworkJobIdParamsSchema = z.object({ id: z.uuid('Not a valid job id.') });

export const CreateUpworkTokenSchema = z.object({
  /** The Upwork user whose jobs the token saves. */
  userId: z.uuid(),
  label: z.string().trim().max(100).default(''),
  expiresInDays: z.coerce.number().int().min(1).max(365).default(90),
});

export const UpworkTokenIdParamsSchema = z.object({ id: z.uuid('Not a valid token id.') });

export const UpworkDashboardQuerySchema = z.object({
  /** How many days the per-day chart covers. */
  days: z.coerce.number().int().min(7).max(90).default(30),
  userId: z.uuid().optional(),
  tz: z.string().max(60).default('America/New_York'),
});

export type UpworkJobInput = z.infer<typeof UpworkJobInputSchema>;
export type SaveUpworkJobsInput = z.infer<typeof SaveUpworkJobsSchema>;
export type ListUpworkJobsQuery = z.infer<typeof ListUpworkJobsQuerySchema>;
export type UpdateUpworkJobInput = z.infer<typeof UpdateUpworkJobSchema>;
export type FindContactInput = z.infer<typeof FindContactSchema>;
export type FindLinkedinInput = z.infer<typeof FindLinkedinSchema>;
export type FindAllContactsInput = z.infer<typeof FindAllContactsSchema>;
export type PersonContactInput = z.infer<typeof PersonContactSchema>;
export type PersonCardInput = z.infer<typeof PersonCardSchema>;
export type FindCardContactInput = z.infer<typeof FindCardContactSchema>;
export type WatchBeatInput = z.infer<typeof WatchBeatSchema>;
export type BetaULogsInput = z.infer<typeof BetaULogsSchema>;
export type BetaULogFileQuery = z.infer<typeof BetaULogFileQuerySchema>;
export type MyUpworkInput = z.infer<typeof MyUpworkSchema>;
export type SaveKeyInput = z.infer<typeof SaveKeySchema>;
export type SaveContactInput = z.infer<typeof SaveContactSchema>;
export type UseClientMatchInput = z.infer<typeof UseClientMatchSchema>;
export type ClientInfoInput = z.infer<typeof ClientInfoSchema>;
export type DeleteUpworkJobsInput = z.infer<typeof DeleteUpworkJobsSchema>;
export type CreateUpworkTokenInput = z.infer<typeof CreateUpworkTokenSchema>;
export type UpworkDashboardQuery = z.infer<typeof UpworkDashboardQuerySchema>;
