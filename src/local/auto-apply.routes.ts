import { Router } from 'express';
import { z } from 'zod';
import { currentActor } from '../auth/actor.js';
import { requireAuth } from '../auth/require-auth.js';
import * as bidsService from '../bids/bids.service.js';
import { bidAccessScope } from '../bids/bids.service.js';
import { CoverLetterPayloadSchema } from '../cover-letter/cover-letter.schemas.js';
import { fromDbStatus } from '../domain/status.js';
import { validate, type ValidatedRequest } from '../http/validate.js';
import { prisma } from '../prisma.js';
import { logger } from '../logger.js';
import { Prisma as PrismaTypes } from '../generated/prisma/client.js';
import * as profileService from '../profile/profile.service.js';
import { currentJob } from './current-job.js';
import { fileStem } from './make-steps.js';
import { coverLetterFile, HAS_MADE_RESUME, resumeFile } from '../resume/store/resume-store.js';

/**
 * Apply: the Chrome extension and the desktop agent open each application's
 * job page and fill the form in; the person checks it and clicks Submit
 * themselves. Nothing here submits, screenshots or changes a status.
 *
 *   GET /api/auto-make/apply/next?limit=3&skip=<ids>  → applications ready to apply to
 *   GET /api/auto-make/apply/all?limit=1000           → every application, any status
 *                                                        (the extension's job search)
 *   GET /api/auto-make/apply/:bidId                   → what to fill in: the applicant,
 *                                                        the Resume and cover letter files,
 *                                                        and the job post and Resume text
 *                                                        (for the agent's ChatGPT answers
 *                                                        to the form's own questions)
 *
 * Ready: a Draft with a job link, its Resume and its cover letter made.
 */

/** How far back "ready" looks: older Drafts are left to the person. */
const LOOKBACK_DAYS = 14;

const NextQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).default(3),
  // Comma-separated ids the worker has already opened.
  skip: z
    .string()
    .optional()
    .transform((value) => (value ? value.split(',').filter((id) => /^[0-9a-f-]{36}$/i.test(id)) : [])),
});
const BidParamsSchema = z.object({ bidId: z.string().uuid() });
const AllQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(2000).default(1000) });

type NextQuery = z.infer<typeof NextQuerySchema>;
type AllQuery = z.infer<typeof AllQuerySchema>;
type BidParams = z.infer<typeof BidParamsSchema>;

/** A link worth typing into a form: not empty, and not just a site's front page ("https://www.linkedin.com/"). */
/** Sites whose bare address ("https://github.com") is a placeholder, not someone's page. */
const PROFILE_SITES = /(^|\.)(linkedin\.com|github\.com|gitlab\.com|x\.com|twitter\.com|facebook\.com|instagram\.com|behance\.net|dribbble\.com|medium\.com|example\.(com|org|net))$/i;

/**
 * A link worth putting in a form: "jane.dev" or "https://jane.dev" (a portfolio's own domain) is kept,
 * a bare "https://linkedin.com/" placeholder is not.
 */
export function realLink(url: string | null | undefined): string {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!/^https?:$/.test(parsed.protocol) || !parsed.hostname.includes('.')) return '';
    if (!parsed.pathname.replace(/\/+$/, '') && PROFILE_SITES.test(parsed.hostname)) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export const autoApplyRouter: Router = Router();
autoApplyRouter.use(requireAuth);

autoApplyRouter.get('/apply/next', validate({ query: NextQuerySchema }), async (req, res) => {
  const actor = currentActor(req);
  const { limit, skip } = (req as ValidatedRequest<unknown, unknown, NextQuery>).valid.query;
  const rows = await prisma.bid.findMany({
    where: {
      AND: [
        bidAccessScope(actor),
        {
          status: 'DRAFT',
          createdAt: { gte: new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60_000) },
          jobUrl: { not: null },
          NOT: [
            { jobUrl: '' },
            { coverLetterDocument: { equals: PrismaTypes.AnyNull } },
            ...(skip.length ? [{ id: { in: skip } }] : []),
          ],
        },
        HAS_MADE_RESUME,
      ],
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true, number: true, company: true, role: true, jobUrl: true },
  });
  res.json({
    jobs: rows.map((row) => ({ bidId: row.id, number: row.number, company: row.company, role: row.role, jobUrl: row.jobUrl })),
  });
});

/**
 * Every application, whatever its status (Draft, Applied, Interview…), newest
 * first: the list the extension's "Which job is this form for?" search looks in.
 */
autoApplyRouter.get('/apply/all', validate({ query: AllQuerySchema }), async (req, res) => {
  const actor = currentActor(req);
  const { limit } = (req as ValidatedRequest<unknown, unknown, AllQuery>).valid.query;
  const rows = await prisma.bid.findMany({
    where: bidAccessScope(actor),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
    select: { id: true, number: true, company: true, role: true, jobUrl: true, status: true, createdAt: true },
  });
  res.json({
    jobs: rows.map((row) => ({
      bidId: row.id,
      number: row.number,
      company: row.company,
      role: row.role,
      jobUrl: row.jobUrl ?? '',
      status: fromDbStatus(row.status),
      createdAt: row.createdAt.toISOString(),
    })),
  });
});

autoApplyRouter.get('/apply/:bidId', validate({ params: BidParamsSchema }), async (req, res) => {
  const actor = currentActor(req);
  const { bidId } = (req as ValidatedRequest<unknown, BidParams>).valid.params;
  const bid = await bidsService.getBid(actor, bidId);

  const ownerUserId = bid.candidate?.userId ?? actor.id;
  const profile = bid.candidate?.profileId
    ? await profileService.getProfileById(bid.candidate.profileId)
    : await profileService.getProfile(ownerUserId);

  // The maker's Resume (its copy, else built from its JSON) or an old stored file.
  const resumePdf = await resumeFile(bid.id, 'pdf').catch((error) => {
    logger.warn({ err: error, bidId: bid.id }, 'Apply: the Resume PDF could not be had');
    return null;
  });
  const made = await prisma.bid.findUnique({ where: { id: bid.id }, select: { resumeAnswer: true, resumeDocument: true } });
  const madeJson = made?.resumeAnswer ?? made?.resumeDocument ?? null;
  // The same current job, under the same title, as the Resume attached to the form.
  const current = currentJob(profile.workExperience, madeJson);
  const letterRaw = await bidsService.getBidCoverLetter(actor, bid.id);
  const letter = CoverLetterPayloadSchema.safeParse(letterRaw);

  const firstName = (profile.hasPreferredName && profile.preferredFirstName) || profile.firstName;
  const lastName = (profile.hasPreferredName && profile.preferredLastName) || profile.lastName;
  const fullName = [firstName, lastName].filter(Boolean).join(' ');
  // The same file names as the ones saved to the Resume folder ("Jonathan_Bai_Curai_Health_resume.pdf"),
  // so the job site gets the file you would pick there yourself.
  const stem = fileStem(profile.firstName, profile.lastName, bid.company) || 'Resume';

  let coverLetterPdf: { name: string; base64: string } | null = null;
  if (letter.success) {
    try {
      const rendered = await coverLetterFile(
        { bidId: bid.id, ownerUserId, bidDate: bid.bidDate, profileId: bid.candidate?.profileId },
        letter.data,
        'pdf',
      );
      coverLetterPdf = { name: `${stem}_cover_letter.pdf`, base64: rendered.data.toString('base64') };
    } catch {
      coverLetterPdf = null; // The text is still offered for a cover letter box.
    }
  }

  res.json({
    bidId: bid.id,
    company: bid.company,
    role: bid.role,
    jobUrl: bid.jobUrl ?? '', // none: filled only in a tab you chose it for
    applicant: {
      firstName,
      lastName,
      fullName,
      email: profile.email,
      phone: profile.phone,
      linkedin: realLink(profile.linkedinUrl),
      github: realLink(profile.githubUrl),
      website: realLink(profile.portfolioUrl) || realLink(profile.otherUrl),
      location: profile.location || [profile.city, profile.state, profile.country].filter(Boolean).join(', '),
      address: profile.addressLine,
      city: profile.city,
      state: profile.state,
      zipCode: profile.zipCode,
      country: profile.country,
      currentCompany: current.company,
      currentTitle: current.title,
      // The Profile's own current job (the top of its work history), whatever this job's Resume lists
      // first: betaR types it for "Current company" (the user, 2026-11-30: always the real one, Airbnb).
      profileCompany: profile.workExperience?.[0]?.company?.trim() || '',
      profileTitle: profile.workExperience?.[0]?.title?.trim() || '',
      authorizedCountries: profile.authorizedCountries,
      openToRelocation: profile.openToRelocation,
      noticePeriod: profile.noticePeriod,
      gender: profile.gender,
      ethnicity: profile.ethnicity,
      veteranStatus: profile.veteranStatus,
      disabilityStatus: profile.disabilityStatus,
    },
    resume: resumePdf ? { name: resumePdf.name || `${stem}_resume.pdf`, base64: resumePdf.data.toString('base64') } : null,
    coverLetter: coverLetterPdf,
    jobDescription: (bid.jobDescription ?? '').slice(0, 20_000),
    resumeText: madeJson ? JSON.stringify(madeJson).slice(0, 20_000) : '',
    coverLetterText: letter.success
      ? [letter.data.greeting, ...letter.data.paragraphs, letter.data.closing, fullName].filter(Boolean).join('\n\n')
      : '',
  });
});
