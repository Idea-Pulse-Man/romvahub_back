/**
 * The Upwork clients (2026-12-09, the user: "ban the same client posted job again search…
 * just save the client contact info and city and company and like another infos").
 *
 * One `UpworkClient` per client: known by Upwork's own id of their account (betaU 2.3.0+
 * sends `clientUpworkId`), else by the client keys their jobs had (`client-key.ts`: website,
 * company, or name with place and join date). It keeps what their jobs told (name, company,
 * city, country, industry, size, join date) and what the searches found (Find people's
 * people, the contact), and it stays when their jobs are deleted.
 *
 * - A job saved (`linkJob`): its client found or made; the job gets what the client has and
 *   it lacks, the people and the contact too, so the quick find asks no AI about it.
 * - A job's people or contact changed (`rememberClient`, after every `withJobLock` and each
 *   search's end): the client keeps the newest; their other jobs never searched get it too.
 * - betaU, before a save (`quickFindPlan`): `known` (people found before) or `nobody` (searched,
 *   nobody found: a watch skips the job) — no AI is asked about this client again by itself.
 *   A watch's job skipped for "found nothing" is noted here too (`noteNobody`).
 * - "Search again" clicked on romva still searches; what it finds replaces the client's.
 */
import { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../prisma.js';
import { AI_NAMES, type AiSite } from '../ai/web-search/index.js';
import { clientKey } from './client-key.js';
import { realCompany } from './contact-text.js';
import { NO_CONTACT, byText, jobWriteHooks, peopleJson, peopleOf, samePerson, type UpworkPerson } from './people.js';
import type { UpworkJobInput } from './upwork.schemas.js';

type JobRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkJob.findUnique>>>;
export type ClientRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkClient.findUnique>>>;

/** A search that ended with an answer: kept for the client. `failed`, `need_info`, `finding`: not. */
const FINAL = new Set(['found', 'not_found']);
const isFinal = (status: string | null | undefined): status is 'found' | 'not_found' => Boolean(status && FINAL.has(status));

export const FOUND_BEFORE = 'Saved for this client: found for another job of theirs.';
export const NOBODY_BEFORE = 'Searched for another job of this client: nobody was found.';

const isP2002 = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** For a search of other jobs by key: none of another Upwork account than `upworkId` (when known). */
export const sameAccount = (upworkId: string | null | undefined): Prisma.UpworkJobWhereInput =>
  upworkId ? { OR: [{ clientUpworkId: null }, { clientUpworkId: upworkId }] } : {};

/** The client this Upwork id or key names, if known (never made here). */
export async function findClient(upworkId: string | null | undefined, key: string | null | undefined): Promise<ClientRow | null> {
  const id = upworkId?.trim() || null;
  if (id) {
    const byId = await prisma.upworkClient.findUnique({ where: { upworkId: id } });
    if (byId) return byId;
  }
  if (!key) return null;
  // With an Upwork id, a client of the same key but another id is someone else ("Anna", Paris, the same month).
  return prisma.upworkClient.findFirst({
    where: { keys: { has: key }, ...(id ? { upworkId: null } : {}) },
    orderBy: { updatedAt: 'desc' },
  });
}

/** The client's people for a job: nobody marked "Right person", no search left running. */
function peopleForJob(people: UpworkPerson[]): UpworkPerson[] {
  return people.map((person) => ({
    ...person,
    right: false,
    contact: person.contact.status === 'finding' ? { ...NO_CONTACT, info: person.contact.info } : person.contact,
  }));
}

type JobFill = Prisma.UpworkJobUncheckedUpdateInput;

/**
 * What the client has that the job lacks: their facts, and the people and the contact when
 * the job was never searched (its people only from the job page or the website, say).
 */
export function fillFromClient(job: JobRow, client: ClientRow): JobFill {
  const data: JobFill = {};
  if (!job.clientName && client.name) data.clientName = client.name;
  // A job with its own name keeps its own people ("Jorge and Carlos" from an older betaU is split on view).
  if (!job.clientName && job.clientNames.length === 0 && client.names.length > 0) data.clientNames = client.names;
  if (!realCompany(job.clientCompany, job.title) && realCompany(client.company, job.title)) data.clientCompany = client.company;
  if (!job.clientCity && client.city) data.clientCity = client.city;
  if (!job.clientCountry && client.country) data.clientCountry = client.country;
  if (!job.clientMemberSince && client.memberSince) data.clientMemberSince = client.memberSince;
  if (!job.clientIndustry && client.industry) data.clientIndustry = client.industry;
  if (!job.clientCompanySize && client.companySize) data.clientCompanySize = client.companySize;

  const unsearched = !job.linkedinStatus || job.linkedinStatus === 'need_info';
  if (unsearched && isFinal(client.peopleStatus)) {
    const known = peopleForJob(peopleOf(client.people));
    // The job's own (the poster from its page, the website's people) stay, after the client's.
    const own = peopleOf(job.people).filter((person) => !known.some((k) => samePerson(k.name, person.name)));
    data.people = peopleJson([...known, ...own]);
    data.linkedinStatus = known.length > 0 || own.length > 0 ? 'found' : client.peopleStatus;
    data.linkedinMessage = client.peopleStatus === 'found' ? FOUND_BEFORE : NOBODY_BEFORE;
    data.linkedinBy = client.peopleBy;
    data.linkedinAt = new Date();
  }
  if ((!job.contactStatus || job.contactStatus === 'need_info') && isFinal(client.contactStatus) && client.contact) {
    data.contact = client.contact as Prisma.InputJsonValue;
    data.contactStatus = client.contactStatus;
    data.contactMessage = client.contactStatus === 'found' ? FOUND_BEFORE : NOBODY_BEFORE;
    data.contactBy = client.contactBy;
    data.contactAt = new Date();
  }
  return data;
}

/** A job just saved: its client's facts and finds onto it, and the client updated (made when new). */
export async function linkJob(row: JobRow): Promise<JobRow> {
  const key = clientKey(row);
  const client = (row.clientId ? await prisma.upworkClient.findUnique({ where: { id: row.clientId } }) : null) ?? (await findClient(row.clientUpworkId, key));
  const fill = client ? fillFromClient(row, client) : {};
  const merged = { ...row, ...(fill as Partial<JobRow>) };
  const newKey = clientKey(merged) || key;
  const changed = Object.keys(fill).length > 0 || row.clientKey !== newKey || (client && row.clientId !== client.id);
  const saved = changed
    ? await prisma.upworkJob.update({ where: { id: row.id }, data: { ...fill, clientKey: newKey, ...(client ? { clientId: client.id } : {}) } })
    : row;
  await rememberClient(saved.id);
  return (await prisma.upworkJob.findUnique({ where: { id: saved.id } })) ?? saved;
}

const has = (value: string | null | undefined): value is string => typeof value === 'string' && value.trim() !== '';

type ClientData = Prisma.UpworkClientUncheckedCreateInput;

/** The job's facts onto the client: the newest said wins, an empty one never erases. */
function factsOf(job: JobRow): Partial<ClientData> {
  const data: Partial<ClientData> = {};
  if (has(job.clientName)) data.name = job.clientName;
  if (job.clientNames.length > 0) data.names = job.clientNames;
  const company = realCompany(job.clientCompany, job.title);
  if (company) data.company = company;
  if (has(job.clientCity)) data.city = job.clientCity;
  if (has(job.clientCountry)) data.country = job.clientCountry;
  if (has(job.clientMemberSince)) data.memberSince = job.clientMemberSince;
  if (has(job.clientIndustry)) data.industry = job.clientIndustry;
  if (has(job.clientCompanySize)) data.companySize = job.clientCompanySize;
  return data;
}

/** The job's search results onto the client; "nobody" never replaces people found before. */
function findsOf(job: JobRow, client: ClientRow | null): Partial<ClientData> {
  const data: Partial<ClientData> = {};
  if (isFinal(job.linkedinStatus)) {
    const people = peopleOf(job.people);
    const keepFound = people.length === 0 && client?.peopleStatus === 'found';
    const status = people.length > 0 ? 'found' : 'not_found';
    if (!keepFound && (status !== client?.peopleStatus || JSON.stringify(people) !== JSON.stringify(peopleOf(client?.people)))) {
      data.people = peopleJson(people);
      data.peopleStatus = status;
      data.peopleMessage = job.linkedinMessage === FOUND_BEFORE || job.linkedinMessage === NOBODY_BEFORE ? client?.peopleMessage ?? null : job.linkedinMessage;
      data.peopleBy = job.linkedinBy;
      data.peopleAt = job.linkedinAt ?? new Date();
    }
  }
  if (isFinal(job.contactStatus) && job.contact) {
    const keepFound = job.contactStatus === 'not_found' && client?.contactStatus === 'found';
    if (!keepFound && (job.contactStatus !== client?.contactStatus || JSON.stringify(job.contact) !== JSON.stringify(client?.contact ?? null))) {
      data.contact = job.contact as Prisma.InputJsonValue;
      data.contactStatus = job.contactStatus;
      data.contactBy = job.contactBy;
      data.contactAt = job.contactAt ?? new Date();
    }
  }
  return data;
}

/**
 * The job's client keeps what the job tells and found (made when new, when the job has an
 * Upwork id or a key); their other jobs never searched get the people and the contact.
 * Never throws: a job's own save or search never fails for it.
 */
export async function rememberClient(jobId: string): Promise<void> {
  try {
    const job = await prisma.upworkJob.findUnique({ where: { id: jobId } });
    if (!job) return;
    const key = clientKey(job) || job.clientKey || '';
    let client = job.clientId ? await prisma.upworkClient.findUnique({ where: { id: job.clientId } }) : null;
    // A job of another Upwork account than its client's (a key matched once, the id came later): not theirs.
    if (client && job.clientUpworkId && client.upworkId && client.upworkId !== job.clientUpworkId) client = null;
    client ??= await findClient(job.clientUpworkId, key);
    if (!client && !job.clientUpworkId && !key) return;

    const finds = findsOf(job, client);
    const data: Partial<ClientData> = { ...factsOf(job), ...finds };
    if (key && !client?.keys.includes(key)) data.keys = [...(client?.keys ?? []), key];
    if (job.clientUpworkId && !client?.upworkId) data.upworkId = job.clientUpworkId;

    if (!client) {
      try {
        client = await prisma.upworkClient.create({ data: { ...data, keys: key ? [key] : [] } });
      } catch (error) {
        // Another save made them at the same moment: theirs is used.
        if (!isP2002(error)) throw error;
        client = await findClient(job.clientUpworkId, key);
        if (!client) return;
        await prisma.upworkClient.update({ where: { id: client.id }, data: { ...data, keys: [...new Set([...client.keys, ...(key ? [key] : [])])] } });
      }
    } else if (Object.keys(data).length > 0) {
      try {
        client = await prisma.upworkClient.update({ where: { id: client.id }, data });
      } catch (error) {
        // This Upwork id is on another client already (two rows met late): the job's facts stay on the one it has.
        if (!isP2002(error)) throw error;
        delete data.upworkId;
        client = await prisma.upworkClient.update({ where: { id: client.id }, data });
      }
    }
    if (job.clientId !== client.id) await prisma.upworkJob.update({ where: { id: job.id }, data: { clientId: client.id } });
    if (finds.people !== undefined || finds.contact !== undefined) await shareWithJobs(client, job.id);
  } catch {
    // Kept for next time: the next save or search of this client remembers it.
  }
}

/** The client's other jobs never searched get the people and the contact found now (not over a search running). */
async function shareWithJobs(client: ClientRow, fromJobId: string): Promise<void> {
  const others = await prisma.upworkJob.findMany({
    where: { clientId: client.id, id: { not: fromJobId }, OR: [{ linkedinStatus: null }, { linkedinStatus: 'need_info' }, { contactStatus: null }, { contactStatus: 'need_info' }] },
  });
  for (const other of others) {
    const fill = fillFromClient(other, client);
    if (fill.people === undefined && fill.contact === undefined) continue;
    const only: JobFill = {};
    for (const field of ['people', 'linkedinStatus', 'linkedinMessage', 'linkedinBy', 'linkedinAt', 'contact', 'contactStatus', 'contactMessage', 'contactBy', 'contactAt'] as const) {
      if (fill[field] !== undefined) (only as Record<string, unknown>)[field] = fill[field];
    }
    // Only while it is still unsearched: a search started meanwhile wins.
    await prisma.upworkJob.updateMany({
      where: {
        id: other.id,
        ...(only.people !== undefined ? { linkedinStatus: other.linkedinStatus } : {}),
        ...(only.contact !== undefined ? { contactStatus: other.contactStatus } : {}),
      },
      data: only as Prisma.UpworkJobUpdateManyMutationInput,
    });
  }
}

/** A job betaU has read (not saved yet): its client, if known. */
export function clientOfInput(job: UpworkJobInput): Promise<ClientRow | null> {
  const key = clientKey({
    description: job.description ?? '',
    clientCompany: job.clientCompany ?? null,
    title: job.title ?? null,
    clientName: job.clientName ?? null,
    clientCity: job.clientCity ?? null,
    clientCountry: job.clientCountry ?? null,
    clientMemberSince: job.clientMemberSince ?? null,
  });
  return findClient(job.clientUpworkId ?? null, key);
}

/**
 * betaU 2.3.0+: a watch's job skipped because the quick find found nothing about its client
 * (not saved): the client is noted as searched with nobody found, so their next job is not
 * asked about again. Needs Upwork's id of the client or a key; people found before stay.
 */
export async function noteNobody(job: UpworkJobInput, site: AiSite): Promise<{ noted: boolean }> {
  const key = clientKey({
    description: job.description ?? '',
    clientCompany: job.clientCompany ?? null,
    title: job.title ?? null,
    clientName: job.clientName ?? null,
    clientCity: job.clientCity ?? null,
    clientCountry: job.clientCountry ?? null,
    clientMemberSince: job.clientMemberSince ?? null,
  });
  const upworkId = job.clientUpworkId?.trim() || null;
  if (!upworkId && !key) return { noted: false };
  const client = await findClient(upworkId, key);
  const facts: Partial<ClientData> = {};
  if (has(job.clientCity)) facts.city = job.clientCity;
  if (has(job.clientCountry)) facts.country = job.clientCountry;
  if (has(job.clientMemberSince)) facts.memberSince = job.clientMemberSince;
  if (has(job.clientIndustry)) facts.industry = job.clientIndustry;
  if (has(job.clientCompanySize)) facts.companySize = job.clientCompanySize;
  const nobody: Partial<ClientData> =
    client?.peopleStatus === 'found'
      ? {}
      : {
          peopleStatus: 'not_found',
          people: [],
          peopleMessage: `${AI_NAMES[site]} found nothing about this client (a watched job, skipped).`,
          peopleBy: byText(site, 'tab'),
          peopleAt: new Date(),
        };
  if (!client) {
    try {
      await prisma.upworkClient.create({ data: { ...facts, ...nobody, upworkId, keys: key ? [key] : [] } });
    } catch (error) {
      if (!isP2002(error)) throw error;
      return noteNobody(job, site);
    }
    return { noted: true };
  }
  await prisma.upworkClient.update({
    where: { id: client.id },
    data: {
      ...facts,
      ...nobody,
      ...(key && !client.keys.includes(key) ? { keys: [...client.keys, key] } : {}),
      ...(upworkId && !client.upworkId ? { upworkId } : {}),
    },
  });
  return { noted: true };
}

jobWriteHooks.written = rememberClient;
