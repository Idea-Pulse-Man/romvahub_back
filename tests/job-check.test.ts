import { describe, expect, it } from 'vitest';
import {
  applyOverride,
  checkJob,
  jobCheckFor,
  parseOverride,
  platformFromUrl,
  toStored,
  JOB_CHECK_VERSION,
} from '../src/jobs/job-check.js';
import { jobCheckColumns } from '../src/bids/job-check-backfill.js';

describe('platformFromUrl', () => {
  it.each([
    ['https://job-boards.greenhouse.io/acme/jobs/123', 'greenhouse'],
    ['https://boards.eu.greenhouse.io/acme/jobs/123', 'greenhouse'],
    ['https://jobs.lever.co/acme/abc', 'lever'],
    ['https://jobs.ashbyhq.com/acme/abc', 'ashby'],
    ['https://acme.wd5.myworkdayjobs.com/en-US/External/job/123', 'workday'],
    ['https://www.linkedin.com/jobs/view/4012345678', 'linkedin'],
    ['https://ca.indeed.com/viewjob?jk=abc', 'indeed'],
    ['https://www.indeed.co.uk/viewjob?jk=abc', 'indeed'],
    ['https://www1.jobdiva.com/portal/?a=xyz', 'jobdiva'],
    ['https://careers-acme.icims.com/jobs/1/job', 'icims'],
    ['https://news.ycombinator.com/item?id=1', 'hackernews'],
    ['https://www.ycombinator.com/companies/acme/jobs/1', 'ycombinator'],
    ['https://www.builtinnyc.com/job/acme/1', 'builtin'],
    ['https://acme.com/careers?gh_jid=4567', 'greenhouse'],
    ['https://careers.acme.com/jobs/123', 'company'],
  ])('%s is %s', (url, key) => {
    expect(platformFromUrl(url)?.key).toBe(key);
  });

  it('has no platform without a usable link', () => {
    expect(platformFromUrl('')).toBeNull();
    expect(platformFromUrl(undefined)).toBeNull();
    expect(platformFromUrl('ftp://example.com/job')).toBeNull();
  });

  it('does not take a look-alike host for a platform', () => {
    expect(platformFromUrl('https://notgreenhouse.io/jobs/1')?.key).toBe('company');
    expect(platformFromUrl('https://indeedcareers.example.com/1')?.key).toBe('company');
  });
});

describe('checkJob', () => {
  it('reads the platform from the notes when the link is there instead', () => {
    const result = checkJob({ notes: 'Size: 51-200\nJob URL: https://jobs.lever.co/acme/1' });
    expect(result.platform?.key).toBe('lever');
  });

  it('calls a plain posting a direct employer', () => {
    const result = checkJob({
      jobUrl: 'https://job-boards.greenhouse.io/acme/jobs/1',
      company: 'Acme',
      jobDescription: '<p>We build tools for our clients and partner with Product.</p>',
    });
    expect(result).toMatchObject({ viaRecruiter: false, recruiterName: null, reasons: [] });
  });

  it('flags an agency system', () => {
    const result = checkJob({ jobUrl: 'https://www1.jobdiva.com/portal/?a=1', company: 'Sky Solutions' });
    expect(result.viaRecruiter).toBe(true);
    expect(result.recruiterName).toBe('Sky Solutions');
    expect(result.reasons[0]).toContain('JobDiva');
  });

  it('flags a known staffing firm whatever its legal form', () => {
    const result = checkJob({ jobUrl: 'https://www.linkedin.com/jobs/view/1', company: 'Robert Half, Inc.' });
    expect(result.viaRecruiter).toBe(true);
    expect(result.platform?.key).toBe('linkedin');
  });

  it('flags a company named for recruiting', () => {
    expect(checkJob({ company: 'Roberts Recruiting, LLC' }).viaRecruiter).toBe(true);
    expect(checkJob({ company: 'Apex Talent Solutions' }).viaRecruiter).toBe(true);
  });

  it('flags a description written for a client, and names the client when it can', () => {
    const result = checkJob({
      company: 'Info Way Solutions',
      jobDescription: 'Info Way Solutions is recruiting for a confidential client identified as Infosys/Meta. The role…',
    });
    expect(result.viaRecruiter).toBe(true);
    expect(result.clientName).toBe('Infosys/Meta');
    expect(result.reasons.some((reason) => reason.includes('recruiting for a confidential client'))).toBe(true);
  });

  it.each([
    'Our client, a Fortune 500 bank, is hiring a Java developer.',
    'We are hiring on behalf of our client in Austin.',
    'TEKFORTUNE is recruiting an AI Engineer for a confidential client.',
    'Rate: $70/hr C2C.',
    'The end client is a federal agency.',
  ])('flags "%s"', (text) => {
    expect(checkJob({ company: 'Someco', jobDescription: text }).viaRecruiter).toBe(true);
  });

  it.each([
    'Help our clients keep pace with change.',
    'You will travel to our client sites when needed.',
    'We only accept W-2 candidates. H-1B sponsorship is not available.',
    'This is a 6 month contract, paid on 1099.',
    'NOTE TO STAFFING AGENCIES AND RECRUITERS: we do not accept unsolicited resumes.',
  ])('does not flag "%s"', (text) => {
    expect(checkJob({ company: 'Someco', jobDescription: text }).viaRecruiter).toBe(false);
  });

  it('needs two agency-style contract terms', () => {
    const text = '$65 - $70/hour, W2 only. 1-year contract with option to convert to permanent.';
    expect(checkJob({ company: 'Someco', jobDescription: text }).viaRecruiter).toBe(true);
  });
});

describe('by hand', () => {
  const auto = checkJob({ jobUrl: 'https://www1.jobdiva.com/x', company: 'Mondo' });

  it('keeps only the fields it knows', () => {
    expect(parseOverride({ platform: 'nope', viaRecruiter: 'yes' })).toBeNull();
    expect(parseOverride({ platform: 'lever', extra: 1 })).toEqual({ platform: 'lever' });
    expect(parseOverride(null)).toBeNull();
  });

  it('marks a recruiter job as the employer', () => {
    const outcome = applyOverride(auto, { viaRecruiter: false }, 'Mondo');
    expect(outcome).toMatchObject({ viaRecruiter: false, recruiterName: null, reasons: [], edited: ['recruiter'] });
    expect(outcome.platform?.key).toBe('jobdiva');
  });

  it('marks a job as a recruiter with a name and client', () => {
    const outcome = jobCheckFor(
      { jobUrl: 'https://jobs.lever.co/acme/1', company: 'Acme' },
      { viaRecruiter: true, recruiterName: 'Acme Staffing', clientName: 'Big Bank', platform: 'linkedin' },
    );
    expect(outcome).toMatchObject({
      viaRecruiter: true,
      recruiterName: 'Acme Staffing',
      clientName: 'Big Bank',
      edited: ['platform', 'recruiter'],
    });
    expect(outcome.platform?.key).toBe('linkedin');
  });

  it('stores the version and the answer', () => {
    const stored = toStored(jobCheckFor({ jobUrl: 'https://www1.jobdiva.com/x', company: 'Mondo' }, null));
    expect(stored).toMatchObject({
      applyPlatform: 'jobdiva',
      viaRecruiter: true,
      jobCheck: { v: JOB_CHECK_VERSION, recruiterName: 'Mondo' },
    });
  });
});

describe('jobCheckColumns', () => {
  it('keeps a recruiter found in a description that went to a backup', () => {
    const previous = {
      jobUrl: 'https://careers.acme.com/1',
      company: 'Acme',
      jobDescription: null,
      notes: null,
      backedUpAt: new Date(),
      viaRecruiter: true,
      jobCheck: { v: 1, recruiterName: 'Acme', reasons: ['The description says "our client, a bank"'] },
      jobCheckOverride: null,
    };
    const columns = jobCheckColumns({ jobUrl: previous.jobUrl, company: 'Acme' }, null, previous);
    expect(columns.viaRecruiter).toBe(true);
    expect(columns.jobCheck.reasons).toEqual(['The description says "our client, a bank"']);
  });

  it('lets a hand edit win over what the backup kept', () => {
    const previous = {
      jobUrl: null,
      company: 'Acme',
      jobDescription: null,
      notes: null,
      backedUpAt: new Date(),
      viaRecruiter: true,
      jobCheck: { v: 1, reasons: ['x'] },
      jobCheckOverride: { viaRecruiter: false },
    };
    expect(jobCheckColumns({ company: 'Acme' }, previous.jobCheckOverride, previous).viaRecruiter).toBe(false);
  });
});
