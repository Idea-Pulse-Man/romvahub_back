/**
 * The user's bidder profiles (user, 2026-12-23): who the proposals go out as. Every user keeps their own list (My
 * profile → Bidder profiles, `upwork_user_settings.proposalBidders`): the name, country, address and hourly rate a
 * job's proposal gets, and with a saved profile the date of birth, WhatsApp, phone, email, links, notes and the
 * mailboxes this bidder sends from (several; one mailbox may belong to several bidders).
 *
 * A name typed on a job without a saved profile stays in the list as before (`profile` null), newest first. What is
 * typed on a job never changes a saved profile.
 *
 * The date of birth and the notes go nowhere by themselves: not in a proposal, an email or an AI's question. The
 * contact details go into a CV template that has a place for them (`proposal-cv.ts`).
 */
import type { Prisma } from '../generated/prisma/client.js';
import { BadRequestError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { webLink } from './mail-signature.js';
import { isEmail, listMailboxes } from './upwork-mailboxes.js';

/** The most bidders a user's list keeps. */
export const BIDDERS_MAX = 100;

export interface BidderProfile {
  /** YYYY-MM-DD */
  birth: string | null;
  title: string | null;
  whatsapp: string | null;
  phone: string | null;
  email: string | null;
  linkedin: string | null;
  website: string | null;
  notes: string | null;
  /** The addresses of the mailboxes this bidder sends from (small letters); []: any mailbox. */
  mailboxes: string[];
}

export interface Bidder {
  name: string;
  country: string | null;
  /** The postal address in the email footer (2026-12-19). */
  address: string | null;
  /** The hourly rate (2026-12-21, as typed: "$35/hr"): step 2 writes it in the proposal. */
  rate: string | null;
  /** The WhatsApp number (2026-12-29): the profile's when one is saved. Run all's pop-up offers it, and what is there on Run goes in the email footer. */
  whatsapp: string | null;
}

/** A bidder in the user's list; `profile` null: a name typed on a job, no profile saved. */
export interface SavedBidder extends Bidder {
  profile: BidderProfile | null;
}

export type BidderInput = Bidder & BidderProfile;

const obj = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const textOf = (row: Record<string, unknown>, key: string) => (typeof row[key] === 'string' && row[key].trim() ? row[key].trim() : null);
export const sameBidder = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function biddersOf(value: unknown): SavedBidder[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw): SavedBidder[] => {
    const row = obj(raw);
    const name = textOf(row, 'name');
    if (!name) return [];
    const kept = row['profile'] ? obj(row['profile']) : null;
    return [
      {
        name,
        country: textOf(row, 'country'),
        address: textOf(row, 'address'),
        rate: textOf(row, 'rate'),
        whatsapp: textOf(kept ?? row, 'whatsapp'),
        profile: kept && {
          birth: textOf(kept, 'birth'),
          title: textOf(kept, 'title'),
          whatsapp: textOf(kept, 'whatsapp'),
          phone: textOf(kept, 'phone'),
          email: textOf(kept, 'email'),
          linkedin: textOf(kept, 'linkedin'),
          website: textOf(kept, 'website'),
          notes: textOf(kept, 'notes'),
          mailboxes: Array.isArray(kept['mailboxes']) ? kept['mailboxes'].filter((one): one is string => typeof one === 'string') : [],
        },
      },
    ];
  });
}

/** An hourly rate as typed: "35" or "35.5" → "$35/hr"; anything else as it is ("€30/hour"); empty: none. */
export function rateOf(value: string | null | undefined): string | null {
  const text = value?.replace(/\s+/g, ' ').trim().slice(0, 40) ?? '';
  if (!text) return null;
  return /^\$?\d+(?:[.,]\d{1,2})?$/.test(text) ? `$${text.replace(/^\$/, '')}/hr` : text;
}

export async function listBidders(userId: string): Promise<SavedBidder[]> {
  return biddersOf((await prisma.upworkUserSettings.findUnique({ where: { userId }, select: { proposalBidders: true } }))?.proposalBidders);
}

export async function bidderNamed(userId: string, name: string | null | undefined): Promise<SavedBidder | null> {
  return name?.trim() ? ((await listBidders(userId)).find((one) => sameBidder(one.name, name)) ?? null) : null;
}

/** Keeps the list; too long, names without a saved profile go first (the oldest). */
async function keep(userId: string, list: SavedBidder[]): Promise<SavedBidder[]> {
  const next = [...list];
  while (next.length > BIDDERS_MAX) next.splice(Math.max(0, next.findLastIndex((one) => !one.profile)), 1);
  const data = { proposalBidders: next as unknown as Prisma.InputJsonArray };
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return next;
}

/** A bidder put on a job: first in the list. A saved profile stays as it is. */
export async function bidderUsed(userId: string, used: Bidder): Promise<void> {
  const list = await listBidders(userId);
  const before = list.find((one) => sameBidder(one.name, used.name));
  const now: SavedBidder = before?.profile ? before : { ...used, whatsapp: used.whatsapp ?? before?.whatsapp ?? null, profile: null };
  await keep(userId, [now, ...list.filter((one) => one !== before)]);
}

/** Takes a bidder out of the user's list; a job that has the name keeps it. */
export async function removeBidder(userId: string, name: string): Promise<{ bidders: SavedBidder[] }> {
  const list = await listBidders(userId);
  const next = list.filter((one) => !sameBidder(one.name, name));
  return { bidders: next.length === list.length ? list : await keep(userId, next) };
}

const line = (value: string | null, max: number) => value?.replace(/\s+/g, ' ').trim().slice(0, max) || null;

export function phoneOf(value: string | null, what: string): string | null {
  const text = line(value, 40);
  if (text && (text.replace(/\D/g, '').length < 6 || /[^\d+()./\s-]/.test(text))) throw new BadRequestError(`${what}: that is not a phone number.`);
  return text;
}

function birthOf(value: string | null): string | null {
  const text = value?.trim();
  if (!text) return null;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
  // "2001-02-30" reads as March 2: not the day typed.
  const real = day && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
  if (!real || text < '1900-01-01' || day > new Date()) throw new BadRequestError('Date of birth: that is not a date in the past.');
  return text;
}

/**
 * Saves a bidder's profile. `oldName`: the one edited (null: a new one). A new name takes the bidder's email
 * signature and CV template with it; jobs already prepared keep the name they have.
 */
export async function saveBidderProfile(userId: string, oldName: string | null, input: BidderInput): Promise<{ bidders: SavedBidder[] }> {
  const name = line(input.name, 80);
  if (!name) throw new BadRequestError('Write the bidder’s name.');
  const email = line(input.email, 200);
  if (email && !isEmail(email)) throw new BadRequestError('Email: that is not an email address.');
  const list = await listBidders(userId);
  const before = oldName ? list.find((one) => sameBidder(one.name, oldName)) : list.find((one) => !one.profile && sameBidder(one.name, name));
  if (oldName && !before) throw new BadRequestError(`${oldName} is no longer in your list. Open the page again.`);
  const taken = list.find((one) => one !== before && sameBidder(one.name, name));
  if (taken?.profile) throw new BadRequestError(`You already have a bidder profile named ${taken.name}.`);
  if (!before && list.filter((one) => one.profile).length >= BIDDERS_MAX) throw new BadRequestError(`You can keep ${BIDDERS_MAX} bidder profiles at most.`);
  const whatsapp = phoneOf(input.whatsapp, 'WhatsApp');
  const own = new Set((await listMailboxes(userId)).map((box) => box.address.toLowerCase()));
  const saved: SavedBidder = {
    name,
    country: line(input.country, 60),
    address: line(input.address, 300),
    rate: rateOf(input.rate),
    whatsapp,
    profile: {
      birth: birthOf(input.birth),
      title: line(input.title, 120),
      whatsapp,
      phone: phoneOf(input.phone, 'Phone'),
      email,
      linkedin: webLink(input.linkedin, 'LinkedIn'),
      website: webLink(input.website, 'The website'),
      notes: input.notes?.replace(/\r\n?/g, '\n').trim().slice(0, 2000) || null,
      mailboxes: [...new Set(input.mailboxes.map((one) => one.trim().toLowerCase()))].filter((one) => own.has(one)),
    },
  };
  if (before && !sameBidder(before.name, name)) await renamed(userId, before.name, name);
  const others = list.filter((one) => one !== taken);
  // The first one is the last used (Compose signs as it): a new profile goes after the others.
  return { bidders: await keep(userId, before ? others.map((one) => (one === before ? saved : one)) : [...others, saved]) };
}

/** The signature and the CV template are kept by the bidder's name: they follow it, unless the new name has its own. */
async function renamed(userId: string, from: string, to: string): Promise<void> {
  const settings = await prisma.upworkUserSettings.findUnique({ where: { userId }, select: { mailSignatures: true } });
  const signatures = Array.isArray(settings?.mailSignatures) ? settings.mailSignatures.map(obj) : [];
  const has = (name: string) => signatures.some((one) => sameBidder(String(one['bidder'] ?? ''), name));
  if (has(from) && !has(to)) {
    const next = signatures.map((one) => (sameBidder(String(one['bidder'] ?? ''), from) ? { ...one, bidder: to } : one));
    await prisma.upworkUserSettings.update({ where: { userId }, data: { mailSignatures: next as Prisma.InputJsonArray } });
  }
  const key = (name: string) => ({ userId_bidderKey: { userId, bidderKey: name.trim().toLowerCase() } });
  if (!(await prisma.upworkCvTemplate.findUnique({ where: key(to), select: { id: true } }))) {
    await prisma.upworkCvTemplate.updateMany({ where: { userId, bidderKey: key(from).userId_bidderKey.bidderKey }, data: { bidder: to, bidderKey: key(to).userId_bidderKey.bidderKey } });
  }
}
