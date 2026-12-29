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
 *   search's end): the client keeps the newest; their other jobs never searched get it too; those searched get what they lack (`client-share.ts`).
 * - betaU, before a save (`quickFindPlan`): `known` (people found before) or `nobody` (searched,
 *   nobody found: a watch skips the job) — no AI is asked about this client again by itself.
 *   A watch's job skipped for "found nothing" is noted here too (`noteNobody`).
 * - "Search again" clicked on romva still searches; what it finds replaces the client's.
 * - One company per client (2026-12-22, the user: "same client not spread"): the one known stays, a new job's
 *   text read otherwise ("CAD") takes it (`settleCompany`); one typed on a Client card goes to all their jobs.
 */
import { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../prisma.js';
import { logger } from '../logger.js';
import { AI_NAMES, type AiSite } from '../ai/web-search/index.js';
import { clientKey, weakKeys, type ClientFacts } from './client-key.js';
import { spreadAll, spreadFinds } from './client-share.js';
import { keepReviewsOfJob, moveReviews } from './client-reviews.js';
import { isRemoved, realCompany, squash, squashCompany } from './contact-text.js';
import { NO_CONTACT, byText, jobWriteHooks, peopleJson, peopleOf, samePerson, type UpworkPerson } from './people.js';
import type { UpworkJobInput } from './upwork.schemas.js';

type JobRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkJob.findUnique>>>;
export type ClientRow = NonNullable<Awaited<ReturnType<typeof prisma.upworkClient.findUnique>>>;

/** A search that ended with an answer: kept for the client. `failed`, `need_info`, `finding`: not. */
const FINAL = new Set(['found', 'not_found']);
const isFinal = (status: string | null | undefined): status is 'found' | 'not_found' => Boolean(status && FINAL.has(status));

/** The statuses of a job that may still take what the client has (`peopleOpen`, `contactOpen`). */
const OPEN = ['need_info', 'not_found', 'failed'];

/**
 * A job whose own Find people gave it nothing, so it takes the client's: never searched, no
 * company to look for, nobody found while another job of theirs found people, or an AI that did
 * not answer and left it nobody (2026-12-17, "Sameem": Gemini timed out on one job, the other job
 * of theirs found the LinkedIn 20 s later, and the failed one never got it). A failed search
 * keeps saying why it failed when the job has people of its own, or the client has nobody
 * (a refused key is worth more than "nobody was found").
 */
const failedEmpty = (job: Pick<JobRow, 'linkedinStatus' | 'people'>) => job.linkedinStatus === 'failed' && peopleOf(job.people).length === 0;
const peopleOpen = (job: Pick<JobRow, 'linkedinStatus' | 'people'>, client: Pick<ClientRow, 'peopleStatus'>) =>
  isFinal(client.peopleStatus) &&
  (!job.linkedinStatus || job.linkedinStatus === 'need_info' || ((failedEmpty(job) || job.linkedinStatus === 'not_found') && client.peopleStatus === 'found'));
/**
 * The same for Find contact info, without the failed one: a contact search is clicked, and what it
 * says ("found Mara Agazzone, CEO, but Prospeo has no email for them") stays on its job.
 */
const contactOpen = (job: Pick<JobRow, 'contactStatus'>, client: Pick<ClientRow, 'contactStatus' | 'contact'>) =>
  isFinal(client.contactStatus) &&
  Boolean(client.contact) &&
  (!job.contactStatus || job.contactStatus === 'need_info' || (job.contactStatus === 'not_found' && client.contactStatus === 'found'));

export const FOUND_BEFORE = 'Saved for this client: found for another job of theirs.';
export const NOBODY_BEFORE = 'Searched for another job of this client: nobody was found.';

const isP2002 = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** For a search of other jobs by key: none of another Upwork account than `upworkId` (when known). */
export const sameAccount = (upworkId: string | null | undefined): Prisma.UpworkJobWhereInput =>
  upworkId ? { OR: [{ clientUpworkId: null }, { clientUpworkId: upworkId }] } : {};

/** The facts a client is known by, from a job saved or read. */
type KnownBy = ClientFacts & { clientUpworkId?: string | null };

/**
 * A client found only by a weak key (`weakKeys`: full name + country, or the same post) who
 * differs from the job in city, join date or company: someone else of the same name.
 */
export function conflicts(client: Pick<ClientRow, 'city' | 'memberSince' | 'company'>, job: ClientFacts): boolean {
  const differ = (a: string | null | undefined, b: string | null | undefined) => Boolean(squash(a) && squash(b) && squash(a) !== squash(b));
  if (differ(client.city, job.clientCity)) return true;
  if (differ(client.memberSince, job.clientMemberSince)) return true;
  // The same place and join month: a company read otherwise from another post's text is no other client.
  if (squash(client.city) && squash(client.memberSince) && squash(job.clientCity) && squash(job.clientMemberSince)) return false;
  // A wrong company still kept on the client ("Unity") tells nobody apart.
  const company = realCompany(job.clientCompany, job.title);
  const theirs = realCompany(client.company);
  return Boolean(company && theirs && squashCompany(company) !== squashCompany(theirs));
}

/**
 * The client this Upwork id or key names, if known (never made here). `facts`: the job's,
 * so its weak keys (full name + country, the same post) are tried last.
 */
export async function findClient(upworkId: string | null | undefined, key: string | null | undefined, facts?: ClientFacts | null): Promise<ClientRow | null> {
  const id = upworkId?.trim() || null;
  if (id) {
    const byId = await prisma.upworkClient.findUnique({ where: { upworkId: id } });
    if (byId) return byId;
  }
  // With an Upwork id, a client of the same key but another id is someone else ("Anna", Paris, the same month).
  const notOther: Prisma.UpworkClientWhereInput = id ? { upworkId: null } : {};
  if (key) {
    const byKey = await prisma.upworkClient.findFirst({ where: { keys: { has: key }, ...notOther }, orderBy: { updatedAt: 'desc' } });
    if (byKey) return byKey;
  }
  const weak = facts ? weakKeys(facts).filter((k) => k !== key) : [];
  if (!facts || weak.length === 0) return null;
  const hits = await prisma.upworkClient.findMany({ where: { keys: { hasSome: weak }, ...notOther }, orderBy: { updatedAt: 'desc' }, take: 5 });
  return hits.find((client) => !conflicts(client, facts)) ?? null;
}

/** The job's client, as `findClient` finds them from the job itself. */
const clientOfJob = (job: KnownBy, key?: string | null) => findClient(job.clientUpworkId ?? null, key ?? clientKey(job), job);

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
  // A company the user removed on another job's Client card: not this job's either, whatever its text says.
  const removed = client.notCompany.filter((one) => !isRemoved(one, job.clientNotCompany));
  if (removed.length > 0) data.clientNotCompany = [...job.clientNotCompany, ...removed];
  const own = realCompany(job.clientCompany, job.title);
  if (own && isRemoved(own, client.notCompany)) data.clientCompany = 'Individual';
  else if (!own && realCompany(client.company, job.title) && !isRemoved(client.company, client.notCompany)) data.clientCompany = client.company;
  if (!job.clientCity && client.city) data.clientCity = client.city;
  if (!job.clientCountry && client.country) data.clientCountry = client.country;
  if (!job.clientMemberSince && client.memberSince) data.clientMemberSince = client.memberSince;
  if (!job.clientIndustry && client.industry) data.clientIndustry = client.industry;
  if (!job.clientCompanySize && client.companySize) data.clientCompanySize = client.companySize;

  // Never searched, its own search failed, or it found nobody while another job of the client's found people.
  if (peopleOpen(job, client)) {
    const known = peopleForJob(peopleOf(client.people));
    // The job's own (the poster from its page, the website's people) stay, after the client's.
    const own = peopleOf(job.people).filter((person) => !known.some((k) => samePerson(k.name, person.name)));
    data.people = peopleJson([...known, ...own]);
    data.linkedinStatus = known.length > 0 || own.length > 0 ? 'found' : client.peopleStatus;
    data.linkedinMessage = client.peopleStatus === 'found' ? FOUND_BEFORE : NOBODY_BEFORE;
    data.linkedinBy = client.peopleBy;
    data.linkedinAt = new Date();
  }
  if (contactOpen(job, client)) {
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
  const client = (row.clientId ? await prisma.upworkClient.findUnique({ where: { id: row.clientId } }) : null) ?? (await clientOfJob(row, key));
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

/** The job's facts onto the client: the newest said wins (the company: the first known stays), an empty one never erases. */
function factsOf(job: JobRow, client: ClientRow | null): Partial<ClientData> {
  const data: Partial<ClientData> = {};
  if (has(job.clientName)) data.name = job.clientName;
  if (job.clientNames.length > 0) data.names = job.clientNames;
  const company = realCompany(job.clientCompany, job.title);
  if (company && !realCompany(client?.company)) data.company = company;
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
    const keys = [...new Set([key, ...weakKeys(job)].filter(Boolean))];
    let client = job.clientId ? await prisma.upworkClient.findUnique({ where: { id: job.clientId } }) : null;
    // A job of another Upwork account than its client's (a key matched once, the id came later): not theirs.
    if (client && job.clientUpworkId && client.upworkId && client.upworkId !== job.clientUpworkId) client = null;
    client ??= await clientOfJob(job, key);
    if (!client && !job.clientUpworkId && keys.length === 0) return;
    // The same client kept twice (one job with Upwork's id, one without; one with the full name only): one now.
    let merged = false;
    if (client) {
      const before = client;
      client = await mergeTwins(client, job, keys);
      merged = client !== before;
    }

    const finds = findsOf(job, client);
    const data: Partial<ClientData> = { ...factsOf(job, client), ...finds };
    const newKeys = keys.filter((k) => !client?.keys.includes(k));
    if (newKeys.length > 0) data.keys = [...(client?.keys ?? []), ...newKeys];
    if (job.clientUpworkId && !client?.upworkId) data.upworkId = job.clientUpworkId;

    if (!client) {
      try {
        client = await prisma.upworkClient.create({ data: { ...data, keys } });
      } catch (error) {
        // Another save made them at the same moment: theirs is used.
        if (!isP2002(error)) throw error;
        client = await clientOfJob(job, key);
        if (!client) return;
        await prisma.upworkClient.update({ where: { id: client.id }, data: { ...data, keys: [...new Set([...client.keys, ...keys])] } });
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
    const linked = job.clientId !== client.id;
    if (linked) {
      await prisma.upworkJob.update({ where: { id: job.id }, data: { clientId: client.id } });
      await keepReviewsOfJob(job.id);
    }
    // Newly linked or merged, a new find, or this job's own Find people just failed and left it
    // nobody while the client has people: this job and the client's other open ones get them.
    const ownFailed = failedEmpty(job) && peopleOpen(job, client);
    if (linked || merged || finds.people !== undefined || finds.contact !== undefined || ownFailed) await shareWithJobs(client);
    // Their other jobs that have people already get what was found or typed since (12-29).
    await spreadFinds(client.id, linked || merged ? null : job.id);
    const own = realCompany(job.clientCompany, job.title);
    if (linked || merged || data.company !== undefined || squashCompany(own) !== squashCompany(client.company)) await settleCompany(client, job.id);
  } catch {
    // Kept for next time: the next save or search of this client remembers it.
  }
}

type CompanyJob = Pick<JobRow, 'id' | 'title' | 'clientCompany' | 'rulesFacts'>;

/** The job's company is only what the text rules read in its own post, not typed, found by an AI or taken from the client. */
function readByRules(job: CompanyJob): boolean {
  const read = (job.rulesFacts as { clientCompany?: string | null } | null)?.clientCompany;
  return Boolean(read) && read === job.clientCompany;
}

/**
 * One company for all the client's jobs (2026-12-22: two posts of one client, "Automatic Gates" and "CAD").
 * The one a user typed or an AI found wins over one read from a post's text; among those read, the one known
 * before `jobId`. Jobs with none, or one only read from their text, get it; one a user emptied ("Individual") stays.
 */
async function settleCompany(client: ClientRow, jobId: string): Promise<void> {
  const jobs = await prisma.upworkJob.findMany({
    where: { clientId: client.id },
    select: { id: true, title: true, clientCompany: true, rulesFacts: true },
    orderBy: { createdAt: 'asc' },
  });
  const of = (job: CompanyJob) => realCompany(job.clientCompany, job.title);
  const named = jobs.filter((job) => of(job));
  const sure = named.filter((job) => !readByRules(job));
  const best =
    sure.find((job) => squashCompany(of(job)) === squashCompany(client.company)) ?? sure[0] ?? named.find((job) => job.id !== jobId);
  const company = (best ? of(best) : null) ?? realCompany(client.company);
  if (!company) return;
  if (company !== client.company) await prisma.upworkClient.update({ where: { id: client.id }, data: { company } });
  for (const job of jobs) {
    if (job.clientCompany === company || job.clientCompany === 'Individual' || !realCompany(company, job.title)) continue;
    if (of(job) && !readByRules(job)) continue;
    // Only while it is as it was read: one typed meanwhile wins.
    await prisma.upworkJob.updateMany({ where: { id: job.id, clientCompany: job.clientCompany }, data: { clientCompany: company } });
  }
}

/**
 * Newer rules read another company on a job than the one older rules wrote (`was`): when the client has that
 * old one, the client and their jobs that have it take the new one, so a rule's fix is not undone.
 */
export async function companyReread(row: Pick<JobRow, 'clientId' | 'clientCompany'>, was: string | null): Promise<void> {
  if (!row.clientId || !was || !row.clientCompany || row.clientCompany === was) return;
  const { count } = await prisma.upworkClient.updateMany({ where: { id: row.clientId, company: was }, data: { company: row.clientCompany } });
  if (count) await prisma.upworkJob.updateMany({ where: { clientId: row.clientId, clientCompany: was }, data: { clientCompany: row.clientCompany } });
}

/**
 * What the user typed on one job's Client card, onto the client's other jobs (2026-12-22): the company and
 * website on all of them, the name, city and country where they had the same wrong one or none.
 */
async function shareTyped(before: JobRow, job: JobRow, clientId: string): Promise<void> {
  const others = await prisma.upworkJob.findMany({ where: { clientId, id: { not: job.id } } });
  for (const other of others) {
    const data: JobFill = {};
    if (job.clientCompany !== before.clientCompany && other.clientCompany !== job.clientCompany) data.clientCompany = job.clientCompany;
    if (job.clientNotCompany.join('\n') !== before.clientNotCompany.join('\n')) data.clientNotCompany = job.clientNotCompany;
    if (job.clientWebsite !== before.clientWebsite && other.clientWebsite !== job.clientWebsite) data.clientWebsite = job.clientWebsite;
    for (const field of ['clientCity', 'clientCountry'] as const) {
      if (job[field] !== before[field] && other[field] !== job[field] && (!other[field] || other[field] === before[field])) data[field] = job[field];
    }
    if (job.clientName !== before.clientName && other.clientName !== job.clientName && (!other.clientName || other.clientName === before.clientName)) {
      data.clientName = job.clientName;
      data.clientNames = job.clientNames;
    }
    // A contact typed by hand shows its own company and website first: they follow.
    const contact = other.contact as Record<string, unknown> | null;
    if (contact?.mode === 'manual' && (data.clientCompany !== undefined || data.clientWebsite !== undefined)) {
      data.contact = {
        ...contact,
        ...(data.clientCompany !== undefined ? { company: realCompany(job.clientCompany, job.title) } : {}),
        ...(data.clientWebsite !== undefined ? { website: job.clientWebsite || null } : {}),
      } as Prisma.InputJsonObject;
    }
    if (Object.keys(data).length === 0) continue;
    data.clientKey = clientKey({ ...other, ...(data as Partial<JobRow>) });
    await prisma.upworkJob.update({ where: { id: other.id }, data });
  }
}

/**
 * The user corrected the client on a job's Client card (2026-12-21, "not iPhone… user can edit this"): the
 * job's key and its client record take what was typed (an emptied company is emptied there too), and the
 * client loses the keys the wrong facts made, so another client's job with them is not taken for this one.
 * The client's other jobs take what was typed too (`shareTyped`).
 * `before`: the job as it was. Never throws.
 */
export async function clientRetyped(before: JobRow, jobId: string): Promise<void> {
  try {
    const job = await prisma.upworkJob.findUnique({ where: { id: jobId } });
    if (!job) return;
    const key = clientKey(job);
    const now = new Set([key, ...weakKeys(job)]);
    const gone = new Set([clientKey(before), ...weakKeys(before)].filter((k) => k && !now.has(k)));
    if (key !== (job.clientKey ?? '')) await prisma.upworkJob.update({ where: { id: jobId }, data: { clientKey: key } });
    const client = job.clientId ? await prisma.upworkClient.findUnique({ where: { id: job.clientId } }) : null;
    if (client) {
      await prisma.upworkClient.update({
        where: { id: client.id },
        data: {
          name: job.clientName,
          names: job.clientNames,
          company: realCompany(job.clientCompany, job.title),
          notCompany: job.clientNotCompany,
          city: job.clientCity,
          country: job.clientCountry,
          keys: client.keys.filter((k) => !gone.has(k)),
        },
      });
      await shareTyped(before, job, client.id);
    }
  } catch (err) {
    logger.warn({ err, jobId }, 'Upwork: the client typed in was not put on the client record');
  }
  await rememberClient(jobId);
}

/** A client as the facts `conflicts` compares. */
const factsOfClient = (client: ClientRow): ClientFacts => ({
  description: '',
  title: null,
  clientName: client.name,
  clientCompany: client.company,
  clientCity: client.city,
  clientCountry: client.country,
  clientMemberSince: client.memberSince,
});

/** One client kept twice made one: `twin`'s keys, jobs, and the facts and finds `into` lacks go to `into`. */
async function absorb(into: ClientRow, twin: ClientRow): Promise<ClientRow> {
  const data: Prisma.UpworkClientUncheckedUpdateInput = { keys: [...new Set([...into.keys, ...twin.keys])] };
  for (const field of ['name', 'company', 'city', 'country', 'memberSince', 'industry', 'companySize'] as const) {
    if (!into[field] && twin[field] && !(field === 'company' && isRemoved(twin.company, into.notCompany))) data[field] = twin[field];
  }
  if (twin.notCompany.length > 0) data.notCompany = [...new Set([...into.notCompany, ...twin.notCompany])].filter((one) => !isRemoved(one, [into.company ?? '']));
  if (into.names.length === 0 && twin.names.length > 0) data.names = twin.names;
  if (twin.upworkId && !into.upworkId) data.upworkId = twin.upworkId;
  const better = (mine: string | null, theirs: string | null) => isFinal(theirs) && (!isFinal(mine) || (mine === 'not_found' && theirs === 'found'));
  if (better(into.peopleStatus, twin.peopleStatus)) {
    Object.assign(data, { people: (twin.people ?? []) as Prisma.InputJsonValue, peopleStatus: twin.peopleStatus, peopleMessage: twin.peopleMessage, peopleBy: twin.peopleBy, peopleAt: twin.peopleAt });
  }
  if (better(into.contactStatus, twin.contactStatus) && twin.contact) {
    Object.assign(data, { contact: twin.contact as Prisma.InputJsonValue, contactStatus: twin.contactStatus, contactBy: twin.contactBy, contactAt: twin.contactAt });
  }
  return prisma.$transaction(async (tx) => {
    await tx.upworkJob.updateMany({ where: { clientId: twin.id }, data: { clientId: into.id } });
    await moveReviews(tx, twin.id, into.id);
    // Deleted first: its Upwork id moves to the one kept.
    await tx.upworkClient.delete({ where: { id: twin.id } });
    return tx.upworkClient.update({ where: { id: into.id }, data });
  });
}

/**
 * The user said this job's client is `clientId`'s (`client-match.ts`): one client from now on, so their next jobs get
 * what is known by themselves. Never two Upwork accounts.
 */
export async function joinClients(jobId: string, clientId: string): Promise<void> {
  const job = await prisma.upworkJob.findUniqueOrThrow({ where: { id: jobId } });
  const theirs = await prisma.upworkClient.findUnique({ where: { id: clientId } });
  if (!theirs || job.clientId === clientId) return;
  const mine = job.clientId ? await prisma.upworkClient.findUnique({ where: { id: job.clientId } }) : null;
  const ids = new Set([job.clientUpworkId, mine?.upworkId, theirs.upworkId].filter(Boolean));
  if (ids.size > 1) return;
  if (mine) await absorb(theirs, mine);
  else {
    await prisma.upworkJob.update({ where: { id: jobId }, data: { clientId } });
    await keepReviewsOfJob(jobId);
  }
}

/**
 * Other client rows that are this job's client too (a key of the job on them, no other Upwork
 * account, nothing that differs): merged into `client` — keys, facts it lacks, people and
 * contact when it has none (or nobody, and the twin found people) — and their jobs moved over.
 */
async function mergeTwins(client: ClientRow, job: JobRow, keys: string[]): Promise<ClientRow> {
  if (keys.length === 0) return client;
  const twins = await prisma.upworkClient.findMany({ where: { id: { not: client.id }, keys: { hasSome: keys } }, orderBy: { createdAt: 'asc' }, take: 5 });
  let into = client;
  for (const twin of twins) {
    if (twin.upworkId && (into.upworkId || (job.clientUpworkId && twin.upworkId !== job.clientUpworkId))) continue;
    if (conflicts(twin, job) || conflicts(twin, factsOfClient(into))) continue;
    into = await absorb(into, twin);
  }
  return into;
}

/**
 * The client's jobs never searched (or whose own search found nobody, when the client has
 * people) get the people and the contact the client has (never over a search running).
 */
async function shareWithJobs(client: ClientRow): Promise<void> {
  const others = await prisma.upworkJob.findMany({
    where: { clientId: client.id, OR: [{ linkedinStatus: null }, { linkedinStatus: { in: OPEN } }, { contactStatus: null }, { contactStatus: { in: OPEN } }] },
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
  return clientOfJob(factsOfInput(job));
}

/** A job betaU has read, as the client facts the keys need. */
function factsOfInput(job: UpworkJobInput): KnownBy {
  return {
    description: job.description ?? '',
    clientCompany: job.clientCompany ?? null,
    title: job.title ?? null,
    clientName: job.clientName ?? null,
    clientCity: job.clientCity ?? null,
    clientCountry: job.clientCountry ?? null,
    clientMemberSince: job.clientMemberSince ?? null,
    clientSpent: job.clientSpent ?? null,
    clientHours: job.clientHours ?? null,
    clientReviews: job.clientReviews ?? null,
    clientUpworkId: job.clientUpworkId ?? null,
  };
}

/**
 * betaU 2.3.0+: a watch's job skipped because the quick find found nothing about its client
 * (not saved): the client is noted as searched with nobody found, so their next job is not
 * asked about again. Needs Upwork's id of the client or a key; people found before stay.
 */
export async function noteNobody(job: UpworkJobInput, site: AiSite): Promise<{ noted: boolean }> {
  const facts = factsOfInput(job);
  const key = clientKey(facts);
  const keys = [...new Set([key, ...weakKeys(facts)].filter(Boolean))];
  const upworkId = job.clientUpworkId?.trim() || null;
  if (!upworkId && keys.length === 0) return { noted: false };
  const client = await findClient(upworkId, key, facts);
  const told: Partial<ClientData> = {};
  if (has(job.clientCity)) told.city = job.clientCity;
  if (has(job.clientCountry)) told.country = job.clientCountry;
  if (has(job.clientMemberSince)) told.memberSince = job.clientMemberSince;
  if (has(job.clientIndustry)) told.industry = job.clientIndustry;
  if (has(job.clientCompanySize)) told.companySize = job.clientCompanySize;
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
      await prisma.upworkClient.create({ data: { ...told, ...nobody, upworkId, keys } });
    } catch (error) {
      if (!isP2002(error)) throw error;
      return noteNobody(job, site);
    }
    return { noted: true };
  }
  await prisma.upworkClient.update({
    where: { id: client.id },
    data: {
      ...told,
      ...nobody,
      ...(keys.some((k) => !client.keys.includes(k)) ? { keys: [...new Set([...client.keys, ...keys])] } : {}),
      ...(upworkId && !client.upworkId ? { upworkId } : {}),
    },
  });
  return { noted: true };
}

/**
 * Once at each start (2026-12-15, weak keys): the last 30 days' jobs that may still gain
 * (no client, or never searched, or their own search found nobody) are linked again, so a
 * client kept twice is one and their jobs get the people and contact found for another job.
 */
export async function relinkRecent(days = 30): Promise<number> {
  const since = new Date(Date.now() - days * 24 * 60 * 60_000);
  let cursor: string | null = null;
  let count = 0;
  for (;;) {
    const page: { id: string }[] = await prisma.upworkJob.findMany({
      where: {
        createdAt: { gte: since },
        OR: [{ clientId: null }, { linkedinStatus: null }, { linkedinStatus: { in: OPEN } }, { contactStatus: null }, { contactStatus: { in: OPEN } }],
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: 200,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) return count;
    for (const { id } of page) {
      try {
        const row = await prisma.upworkJob.findUnique({ where: { id } });
        if (row) await linkJob(row);
        count += 1;
      } catch {
        // The next save or search of this job links it.
      }
    }
    cursor = page[page.length - 1]!.id;
  }
}

export function startClientRelink(): void {
  const timer = setTimeout(() => {
    relinkRecent()
      .then((count) => logger.info({ count }, 'Upwork clients: recent jobs linked again'))
      .then(spreadAll)
      .then((count) => logger.info({ count }, 'Upwork clients: jobs that got what was found for another job of their client'))
      .catch((err) => logger.error({ err }, 'Upwork clients: could not link recent jobs again'));
  }, 60_000);
  timer.unref();
}

jobWriteHooks.written = rememberClient;
