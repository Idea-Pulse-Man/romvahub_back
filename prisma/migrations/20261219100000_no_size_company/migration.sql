-- Upwork's company size ("Small company", "Mid-sized company (10-99 people)", "Large company") was
-- saved as the client's company, 2026-12-07: it is no name. Cleared with its client key, which
-- joined different clients ("c:smallcompany/unitedstates").
UPDATE "upwork_jobs"
SET "clientCompany" = NULL, "clientKey" = NULL
WHERE "clientCompany" ~* '^\s*(an? )?((very )?(small|mid-?sized?|medium(-sized)?|large|big|tiny)( (company|business|team|firm|agency|organi[sz]ation))?|enterprise|startup|start-up|smb|sme)\s*(\(.*\))?[.!]*\s*$';
