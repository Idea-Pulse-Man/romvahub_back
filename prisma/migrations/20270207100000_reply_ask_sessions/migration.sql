-- 2026-12-29 (PLAN.md §19): the Reply tab has two chats. "sessionId" null: the email chat; set: one Ask session.
ALTER TABLE "upwork_reply_messages" ADD COLUMN "sessionId" UUID;

-- The answers to the user so far, each with the prompt right before it, become one Ask session per job.
WITH "jobs" AS (
    SELECT "jobUserId", gen_random_uuid() AS "id"
    FROM (SELECT DISTINCT "jobUserId" FROM "upwork_reply_messages" WHERE "role" = 'ai' AND "aside") AS "d"
)
UPDATE "upwork_reply_messages" AS "m"
SET "sessionId" = "jobs"."id"
FROM "jobs"
WHERE "m"."jobUserId" = "jobs"."jobUserId"
  AND (
    ("m"."role" = 'ai' AND "m"."aside")
    OR ("m"."role" = 'me' AND COALESCE((
        SELECT "n"."role" = 'ai' AND "n"."aside"
        FROM "upwork_reply_messages" AS "n"
        WHERE "n"."jobUserId" = "m"."jobUserId" AND "n"."role" IN ('me', 'ai') AND ("n"."createdAt", "n"."id") > ("m"."createdAt", "m"."id")
        ORDER BY "n"."createdAt", "n"."id"
        LIMIT 1
    ), false))
  );
