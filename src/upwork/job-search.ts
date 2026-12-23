/**
 * The search box over the Upwork jobs (2026-12-23, the user: "if this job have proposal, find keywords on the
 * proposal… if I get the reply with email, I can find email name or email title or summary").
 *
 * Besides the job's own fields it looks in this user's copy: the proposal (cards 2–4: title and text), the emails
 * sent for the job (subject, address, the people's names) and the replies read from the inbox (name, address,
 * subject, the start of the text). So a job is found from what the inbox shows.
 *
 * The job's own fields hold the words as typed, together. The proposal and the emails hold every word, in any
 * order: an inbox shows the text on one line and cut ("…"), and the proposal has line breaks.
 */
import { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../prisma.js';

const MAX_WORDS = 30;
/** The jobs one search takes from the emails, at most. */
const MAX_FROM_MAIL = 5000;

/** What was typed or pasted, without an email title's "Re:" or "Fwd:" and the "…" of a cut text. */
export function searchText(q: string): string {
  const text = q
    .replace(/^\s*((re|fw|fwd|aw|sv)\s*:\s*)+/i, '')
    .replace(/(…|\.{3})\s*$/, '')
    .trim();
  return text || q.trim();
}

/** Its words, without the punctuation around them ("C++", "C#" and emails stay whole; "I've" is "ve": ’ and ' differ). */
export function searchWords(text: string): string[] {
  const words = text
    .split(/[\s'’‘`"“”]+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+#]+$/gu, ''))
    .filter(Boolean);
  const long = words.filter((word) => word.length > 1);
  return [...new Set((long.length ? long : words).map((word) => word.toLowerCase()))].slice(0, MAX_WORDS);
}

const has = (value: string) => ({ contains: value, mode: 'insensitive' as const });
const like = (value: string) => `%${value.replace(/[\\%_]/g, '\\$&')}%`;

/** The user's copies whose emails match: a reply's name, address, subject or text, or the name of a person emailed. */
async function fromMail(userId: string | null, text: string, words: string[], names: boolean): Promise<string[]> {
  const every = (field: 'name' | 'subject' | 'snippet') => ({ AND: words.map((word) => ({ [field]: has(word) })) });
  const marks = prisma.upworkMailMark.findMany({
    where: {
      ...(userId ? { userId } : {}),
      jobUserId: { not: null },
      OR: [{ email: has(text) }, ...(words.length ? [every('name'), every('subject'), every('snippet')] : [])],
    },
    select: { jobUserId: true },
    distinct: ['jobUserId'],
    take: MAX_FROM_MAIL,
  });
  // The people are JSON on the shared job: only those of jobs this user emailed are read.
  const people =
    names && words.length
      ? prisma.$queryRaw<{ id: string }[]>`
          SELECT ju.id FROM upwork_job_users ju JOIN upwork_jobs j ON j.id = ju."jobId"
          WHERE ${userId ? Prisma.sql`ju."userId" = ${userId}::uuid AND` : Prisma.empty}
            EXISTS (SELECT 1 FROM upwork_mail_sent s WHERE s."jobUserId" = ju.id)
            AND (
              j.contact->>'name' ILIKE ALL (${words.map(like)}::text[])
              OR EXISTS (
                SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j.people) = 'array' THEN j.people ELSE '[]'::jsonb END) p
                WHERE p->>'name' ILIKE ALL (${words.map(like)}::text[])
              )
            )
          LIMIT ${MAX_FROM_MAIL}`
      : Promise.resolve([]);
  const [read, named] = await Promise.all([marks, people]);
  return [...new Set([...read.map((row) => row.jobUserId!), ...named.map((row) => row.id)])];
}

/**
 * What a job of the list must match. `userId`: whose jobs (null: everyone's, the admin); `names`: false for a
 * restricted user, who sees only the people their own searches found.
 */
export async function jobSearch(q: string, userId: string | null, names: boolean): Promise<Prisma.UpworkJobUserWhereInput[]> {
  const text = searchText(q);
  const words = searchWords(text);
  const ids = await fromMail(userId, text, words, names);
  const job: Prisma.UpworkJobWhereInput[] = [
    { title: has(text) },
    { description: has(text) },
    { skills: { has: text } },
    { clientCountry: has(text) },
    { clientCity: has(text) },
    { clientName: has(text) },
    { clientCompany: has(text) },
    { clientIndustry: has(text) },
  ];
  return [
    { job: { OR: job } },
    { mailSent: { some: { toAddress: has(text) } } },
    ...(words.length
      ? [
          { mailSent: { some: { AND: words.map((word) => ({ subject: has(word) })) } } },
          {
            proposalSteps: {
              some: {
                step: { in: [2, 3, 4] },
                OR: [{ AND: words.map((word) => ({ text: has(word) })) }, { AND: words.map((word) => ({ subject: has(word) })) }],
              },
            },
          },
        ]
      : []),
    ...(ids.length ? [{ id: { in: ids } }] : []),
  ];
}
