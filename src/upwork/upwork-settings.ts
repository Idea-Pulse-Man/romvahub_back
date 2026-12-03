/**
 * One Upwork user's own settings (Upwork → My profile): the AI Find LinkedIn
 * asks, and the service (or AI) Find contact info uses with one click. Their
 * keys are in `service-keys.ts`, their Telegram in `telegram/upwork-alerts.ts`.
 */
import { prisma } from '../prisma.js';
import { AI_SITES, type AiSite } from '../ai/web-search/index.js';
import { CONTACT_SERVICES, type ContactService } from './service-keys.js';

export const SEARCH_SERVICES = [...CONTACT_SERVICES, ...AI_SITES] as const;
export type SearchService = ContactService | AiSite;

export const isAiSite = (value: string | null | undefined): value is AiSite => (AI_SITES as readonly string[]).includes(value ?? '');

export interface UpworkChoices {
  preferredAi: AiSite | null;
  defaultService: SearchService | null;
}

export async function upworkChoices(userId: string): Promise<UpworkChoices> {
  const row = await prisma.upworkUserSettings.findUnique({ where: { userId }, select: { preferredAi: true, defaultService: true } });
  return {
    preferredAi: isAiSite(row?.preferredAi) ? row.preferredAi : null,
    defaultService: (SEARCH_SERVICES as readonly string[]).includes(row?.defaultService ?? '') ? (row!.defaultService as SearchService) : null,
  };
}

export async function saveUpworkChoices(userId: string, input: Partial<UpworkChoices>): Promise<UpworkChoices> {
  const data = {
    ...(input.preferredAi !== undefined ? { preferredAi: input.preferredAi } : {}),
    ...(input.defaultService !== undefined ? { defaultService: input.defaultService } : {}),
  };
  await prisma.upworkUserSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return upworkChoices(userId);
}
