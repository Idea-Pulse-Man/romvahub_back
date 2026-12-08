-- "Individual" (Upwork's word for a client without a company) and the like were saved as the
-- client's company, 2026-12-07: they are no company. Their client key ("c:individual/israel")
-- joined different clients, so it is cleared too and worked out again from the job.
UPDATE "upwork_jobs"
SET "clientCompany" = NULL, "clientKey" = NULL
WHERE lower(btrim("clientCompany", ' .!')) IN (
  'individual', 'individual client', 'an individual', 'private', 'private client', 'private person', 'private individual',
  'personal', 'myself', 'me', 'self', 'self-employed', 'self employed', 'freelance', 'freelancer', 'independent',
  'confidential', 'undisclosed', 'not specified', 'not disclosed', 'not given', 'n/a', 'na', 'none', 'unknown', 'nil',
  'stealth', 'stealth startup', 'stealth mode'
);

-- A company that is the job's title, or the part after a dash that reads as a task
-- ("Consumer Electronics Engineer Needed — Compact Wearable Product Prototype").
UPDATE "upwork_jobs"
SET "clientCompany" = NULL, "clientKey" = NULL
WHERE "clientCompany" IS NOT NULL
  AND (
    lower("clientCompany") = lower("title")
    OR (
      "clientCompany" ~* '\m(needed|wanted|required|prototype|project|mvp|developer|engineer|freelancer|expert|redesign|fix|help|build|setup)\M'
      AND position(lower("clientCompany") IN lower("title")) > 0
    )
  );
