import type { Prisma } from '../generated/prisma/client.js';
import type { Actor } from '../auth/actor.js';
import { BadRequestError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { REMOTE_EFFORT_CHOICES, profileChoiceOf, type ProfileAiChoice, type RemotePick } from '../ai-config/remote-models.js';
import type { AiProvider } from '../resume/providers/index.js';
import { assertProfileAccess } from './profile-prompts.service.js';

/**
 * A Profile's own AI with the user's API key (Prompts & Template): which AI,
 * and per AI the model and effort, for its Resumes, cover letters and answers.
 * What is left null is the user's My API keys choice. Same access as the
 * prompts: an admin and every User the Profile is shared with.
 */
export interface ProfileAiUpdate {
  ai?: AiProvider | null;
  /** Make with the API key instead of the browser's AI tabs. */
  make?: boolean;
  models?: Partial<Record<AiProvider, Partial<RemotePick>>>;
}

export async function getProfileAi(actor: Actor, profileId: string): Promise<ProfileAiChoice> {
  await assertProfileAccess(actor, profileId);
  const row = await prisma.profile.findUnique({ where: { id: profileId }, select: { aiChoice: true } });
  return profileChoiceOf(row?.aiChoice);
}

export async function updateProfileAi(actor: Actor, profileId: string, change: ProfileAiUpdate): Promise<ProfileAiChoice> {
  const now = await getProfileAi(actor, profileId);
  const next: ProfileAiChoice = {
    ai: 'ai' in change ? (change.ai ?? null) : now.ai,
    models: { ...now.models },
    make: typeof change.make === 'boolean' ? change.make : now.make,
  };
  for (const [provider, pick] of Object.entries(change.models ?? {}) as Array<[AiProvider, Partial<RemotePick>]>) {
    if (pick.effort && !REMOTE_EFFORT_CHOICES[provider].includes(pick.effort)) {
      throw new BadRequestError(`${provider} takes no "${pick.effort}" effort.`);
    }
    next.models[provider] = { ...next.models[provider], ...pick };
  }
  await prisma.profile.update({ where: { id: profileId }, data: { aiChoice: next as unknown as Prisma.InputJsonValue } });
  return next;
}
