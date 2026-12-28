-- The one-click unsubscribe link only rang the bell before (2026-12-23): those who pressed it get their
-- "unsubscribed" mark now, so romva does not email them again. Not the user's own mailboxes (a test to oneself).
INSERT INTO "upwork_mail_marks" ("id", "userId", "email", "kind", "mailbox", "subject", "snippet", "via", "key", "at")
SELECT gen_random_uuid(), n."recipientId", e.email, 'unsubscribed',
       COALESCE(lower(substring(n."message" from 'asked not to get emails from (\S+@\S+) again')), ''),
       '', 'Pressed Unsubscribe in the email.', 'link', 'link:' || e.email, MIN(n."createdAt")
FROM "notifications" n
CROSS JOIN LATERAL (SELECT lower(trim(part)) AS email FROM regexp_split_to_table(substring(n."title" from 14), '[,;]') AS part) e
WHERE n."title" LIKE 'Unsubscribe: %' AND n."link" = '/upwork/profile/mail' AND n."message" LIKE '%asked not to get emails from%'
  AND e.email ~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$'
  AND NOT EXISTS (SELECT 1 FROM "upwork_mailboxes" b WHERE b."userId" = n."recipientId" AND lower(b."address") = e.email)
GROUP BY n."recipientId", e.email, substring(n."message" from 'asked not to get emails from (\S+@\S+) again')
ON CONFLICT ("userId", "key", "email") DO NOTHING;
