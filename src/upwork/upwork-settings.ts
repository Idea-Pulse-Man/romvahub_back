/**
 * One Upwork user's own settings (Upwork → My profile): the AI Find people asks,
 * the service (or AI) Find contact info uses with one click, and the AI the
 * quick find asks after each saved job (Gemini unless they chose another, or
 * "off"). Their keys are in `service-keys.ts`, their Telegram in
 * `telegram/upwork-alerts.ts`.
 */
import { prisma } from '../prisma.js';
import { AI_SITES, type AiSite } from '../ai/web-search/index.js';
import { CONTACT_SERVICES, type ContactService } from './service-keys.js';
import { resolveModels, type AiModels } from './ai-models.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { SearchLevel } from '../ai/web-search/index.js';

export const SEARCH_SERVICES = [...CONTACT_SERVICES, ...AI_SITES] as const;
export type SearchService = ContactService | AiSite;

export const isAiSite = (value: string | null | undefined): value is AiSite => (AI_SITES as readonly string[]).includes(value ?? '');

/** Whose contact info a click on the Jobs list's Contact info finds (Upwork → My profile). */
export const CONTACT_SCOPES = ['all', 'one', 'ask'] as const;
export type ContactScope = (typeof CONTACT_SCOPES)[number];

/** The quick find's AI when the user chose none: Gemini (its Google Search; free searches each month). */
export const QUICK_FIND_DEFAULT: AiSite = 'gemini';

/** The services that find an email, as the chain asks them (My profile → Contact services). */
export const EMAIL_SERVICES = ['prospeo', 'icypeas', 'hunter', 'signalhire', 'contactout'] as const satisfies readonly ContactService[];
export type EmailService = (typeof EMAIL_SERVICES)[number];

/**
 * When the service clicked finds no email, the next ones in this order look, each with its key (2026-12-16,
 * CONTACT-ENGINE-PLAN Part 2). Default: on, Prospeo then Icypeas (Prospeo finds who and where, Icypeas the email there).
 */
export interface ContactChain {
  on: boolean;
  order: EmailService[];
}
export const CHAIN_DEFAULT: ContactChain = { on: true, order: ['prospeo', 'icypeas'] };

/** The chain as saved, each service once; anything else: the default. */
export function chainOf(value: unknown): ContactChain {
  const row = value && typeof value === 'object' && !Array.isArray(value) ? (value as { on?: unknown; order?: unknown }) : null;
  if (!row) return { ...CHAIN_DEFAULT, order: [...CHAIN_DEFAULT.order] };
  const order = Array.isArray(row.order) ? [...new Set(row.order.filter((s): s is EmailService => (EMAIL_SERVICES as readonly string[]).includes(String(s))))] : [...CHAIN_DEFAULT.order];
  return { on: row.on !== false, order };
}

export interface UpworkChoices {
  preferredAi: AiSite | null;
  defaultService: SearchService | null;
  /** The quick find's AI, or "off". */
  quickFind: AiSite | 'off';
  /** A click on the list's Contact info: every person's, one person's, or ask. */
  contactScope: ContactScope;
  /** The model and effort per search (light, deep) and AI: in its window, and with an API key. */
  aiModels: AiModels;
  /** No email from the service clicked: the next ones (`ContactChain`). */
  contactChain: ContactChain;
}

export async function upworkChoices(userId: string): Promise<UpworkChoices> {
  const row = await prisma.upworkUserSettings.findUnique({
    where: { userId },
    select: { preferredAi: true, defaultService: true, quickFind: true, contactScope: true, aiModels: true, contactChain: true },
  });
  return {
    preferredAi: isAiSite(row?.preferredAi) ? row.preferredAi : null,
    defaultService: (SEARCH_SERVICES as readonly string[]).includes(row?.defaultService ?? '') ? (row!.defaultService as SearchService) : null,
    quickFind: row?.quickFind === 'off' ? 'off' : isAiSite(row?.quickFind) ? row.quickFind : QUICK_FIND_DEFAULT,
    contactScope: (CONTACT_SCOPES as readonly string[]).includes(row?.contactScope ?? '') ? (row!.contactScope as ContactScope) : 'all',
    aiModels: resolveModels(row?.aiModels),
    contactChain: chainOf(row?.contactChain),
  };
}

export async function saveUpworkChoices(
  userId: string,
  input: Partial<Omit<UpworkChoices, 'aiModels' | 'contactChain'>> & { aiModels?: unknown; contactChain?: unknown },
): Promise<UpworkChoices> {
  const data = {
    ...(input.preferredAi !== undefined ? { preferredAi: input.preferredAi } : {}),
    ...(input.defaultService !== undefined ? { defaultService: input.defaultService } : {}),
    ...(input.quickFind !== undefined ? { quickFind: input.quickFind } : {}),
    ...(input.contactScope !== undefined ? { contactScope: input.contactScope } : {}),
    // Kept as resolved: what an AI cannot take is its default from now on.
    ...(input.aiModels !== undefined ? { aiModels: resolveModels(input.aiModels) as unknown as Prisma.InputJsonObject } : {}),
    ...(input.contactChain !== undefined ? { contactChain: chainOf(input.contactChain) as unknown as Prisma.InputJsonObject } : {}),
  };
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return upworkChoices(userId);
}
