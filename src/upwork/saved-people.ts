/**
 * The people of a user's Upwork jobs that Person cards keep (2026-12-12, the user: "don't save like this"
 * about people with only a first name and a city; "if the user find the more info, save … if the user
 * delete the job, anyway you must save the personal card"). A person is kept once something to reach them
 * by is found: a LinkedIn, an email or a phone. The copy follows the person while the job has them
 * (each change of the job's people, `jobWriteHooks.kept`), and stays when the job is deleted for good.
 */
import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../prisma.js';
import { jobWriteHooks, peopleOf, type UpworkPerson } from './people.js';

export type SavedRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkSavedPerson.findUnique>>>;

export interface JobForSaving {
  id: string;
  title: string;
  people: unknown;
  clientCompany: string | null;
  clientCity: string | null;
  clientCountry: string | null;
}

const JOB_FIELDS = {
  id: true,
  title: true,
  people: true,
  clientCompany: true,
  clientCity: true,
  clientCountry: true,
} as const;

/** Something to reach the person by: a LinkedIn, an email or a phone. A name and a city are not enough. */
export function worthKeeping(person: UpworkPerson): boolean {
  const info = person.contact.info;
  return Boolean(person.linkedin || info?.linkedin || info?.email || info?.phone || info?.emails?.length || info?.phones?.length);
}

/** The same JSON whatever the key order (Postgres keeps jsonb keys in its own order). */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    return `{${entries
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The person as kept (read back the way the job's people are read). */
export const savedPerson = (row: SavedRow): UpworkPerson | null => peopleOf([row.person])[0] ?? null;

/**
 * The writes that bring `userId`'s copies of the job's people up to date: a person with something to reach
 * them by is added or changed; one who no longer has anything (cleared by hand) is let go. A person no
 * longer on the job (removed, the job gone) is kept as it was.
 */
function changes(userId: string, job: JobForSaving, rows: SavedRow[]): Prisma.PrismaPromise<unknown>[] {
  const byPerson = new Map(rows.map((row) => [row.personId, row]));
  const clientLocation = [job.clientCity, job.clientCountry].filter(Boolean).join(', ') || null;
  const writes: Prisma.PrismaPromise<unknown>[] = [];
  for (const person of peopleOf(job.people)) {
    const row = byPerson.get(person.id);
    if (!worthKeeping(person)) {
      if (row) writes.push(prisma.upworkSavedPerson.delete({ where: { id: row.id } }));
      continue;
    }
    const fields = {
      jobTitle: job.title,
      clientCompany: job.clientCompany,
      clientLocation,
      person: person as unknown as Prisma.InputJsonValue,
    };
    if (row && stable(row.person) === stable(person) && row.jobTitle === fields.jobTitle && row.clientCompany === fields.clientCompany && row.clientLocation === clientLocation)
      continue;
    writes.push(
      prisma.upworkSavedPerson.upsert({
        where: {
          userId_jobId_personId: { userId, jobId: job.id, personId: person.id },
        },
        create: { userId, jobId: job.id, personId: person.id, ...fields },
        update: fields,
      }),
    );
  }
  return writes;
}

/** Each user of the job (the Trash too) keeps its people found with something to reach them by. */
export async function keepJobPeople(jobId: string, userIds?: string[]): Promise<void> {
  const job = await prisma.upworkJob.findUnique({
    where: { id: jobId },
    select: JOB_FIELDS,
  });
  if (!job || peopleOf(job.people).length === 0) return;
  const users =
    userIds ??
    (
      await prisma.upworkJobUser.findMany({
        where: { jobId },
        select: { userId: true },
      })
    ).map((link) => link.userId);
  if (users.length === 0) return;
  const rows = await prisma.upworkSavedPerson.findMany({
    where: { jobId, userId: { in: users } },
  });
  const writes = users.flatMap((userId) =>
    changes(
      userId,
      job,
      rows.filter((row) => row.userId === userId),
    ),
  );
  if (writes.length > 0) await prisma.$transaction(writes);
}

/** Before users' jobs are removed for good: their people are kept first. */
export async function keepBeforeRemoving(links: Array<{ userId: string; jobId: string }>): Promise<void> {
  const users = new Map<string, string[]>();
  for (const link of links) users.set(link.jobId, [...(users.get(link.jobId) ?? []), link.userId]);
  for (const [jobId, userIds] of users) await keepJobPeople(jobId, userIds);
}

/**
 * The user's copies brought up to date from their jobs (people found before 2026-12-12, a job saved
 * with people found already for another user), then all of them, newest first.
 */
export async function savedPeopleOf(userId: string, jobs: JobForSaving[]): Promise<SavedRow[]> {
  const read = () =>
    prisma.upworkSavedPerson.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  const rows = await read();
  const byJob = new Map<string, SavedRow[]>();
  for (const row of rows) byJob.set(row.jobId, [...(byJob.get(row.jobId) ?? []), row]);
  const writes = jobs.flatMap((job) => changes(userId, job, byJob.get(job.id) ?? []));
  if (writes.length === 0) return rows;
  await prisma.$transaction(writes);
  return read();
}

jobWriteHooks.kept = (jobId) => keepJobPeople(jobId);
