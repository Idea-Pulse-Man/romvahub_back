import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../src/prisma.js';
import { providers } from '../src/ai/web-search/index.js';
import { keyToUse, usableKeys } from '../src/keys/key-access.js';
import * as aiConfig from '../src/ai-config/ai-config.service.js';
import { createUser, request, type TestUser } from './helpers.js';

/**
 * Plan 1.5: every user's own keys (Remote and Upwork), keys an admin shares
 * with an area, the key each user picks, the Super Admin's "Can control users'
 * API keys" switch, and deleting accounts (Super Admin only).
 */

type Access = {
  role?: 'USER' | 'ADMIN';
  remoteAccess?: boolean;
  upworkRole?: 'NONE' | 'USER' | 'ADMIN';
  superAdmin?: boolean;
  canControlKeys?: boolean;
};

/** A user with this access, signed in again so the session carries it. */
async function person(access: Access): Promise<TestUser> {
  const user = await createUser();
  const { superAdmin: isSuper, ...rest } = access;
  await prisma.user.update({ where: { id: user.id }, data: rest });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  // After signing in: the Super Admin's own sign-in asks for an authenticator code.
  if (isSuper) await prisma.user.update({ where: { id: user.id }, data: { superAdmin: true } });
  return user;
}

const remoteUser = () => person({ remoteAccess: true, upworkRole: 'NONE' });
const upworkUser = () => person({ remoteAccess: false, upworkRole: 'USER' });
const remoteAdmin = (more: Access = {}) => person({ role: 'ADMIN', upworkRole: 'NONE', ...more });
const upworkAdmin = (more: Access = {}) => person({ remoteAccess: false, upworkRole: 'ADMIN', ...more });
const superAdmin = () => person({ role: 'ADMIN', upworkRole: 'ADMIN', superAdmin: true });

let hunterRemaining = 40;

beforeEach(() => {
  hunterRemaining = 40;
  // Every AI key is accepted; Hunter answers with its credits.
  for (const site of ['chatgpt', 'gemini', 'claude', 'deepseek'] as const) {
    providers[site] = { ask: async () => '', check: async () => ({}) };
  }
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    if (url.hostname === 'api.hunter.io') {
      return new Response(
        JSON.stringify({ data: { requests: { searches: { used: 50 - hunterRemaining, available: 50, remaining: hunterRemaining } } } }),
        { status: 200 },
      );
    }
    throw new TypeError('fetch failed');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const site of ['chatgpt', 'gemini', 'claude', 'deepseek'] as const) delete providers[site];
});

describe('My API keys (both areas)', () => {
  it('lets a Remote user save their own AI key, never showing it, and pick it for Resumes', async () => {
    const user = await remoteUser();
    const saved = await user.agent.put('/api/me/keys/gemini').send({ key: 'AIza-remote-secret-1234' }).expect(200);
    expect(saved.body).toMatchObject({ service: 'gemini', saved: true, last4: '1234', shareWith: 'me' });

    const mine = await user.agent.get('/api/me/keys').expect(200);
    expect(JSON.stringify(mine.body)).not.toContain('remote-secret');
    expect(mine.body).toMatchObject({ shareChoices: ['me'], remoteAi: null, areas: { remote: 'user', upwork: 'none' } });
    expect(mine.body.usable.remote.map((k: { kind: string }) => k.kind)).toEqual(['own']);
    expect(mine.body.usable.upwork).toEqual([]);

    await user.agent.put('/api/me/remote-ai').send({ ai: 'gemini' }).expect(200);
    await aiConfig.updateSettings({ provider: 'openai', apiKey: 'server-openai-key' });
    const config = await aiConfig.resolveAiConfig(user.id);
    expect(config).toMatchObject({ provider: 'gemini', apiKey: 'AIza-remote-secret-1234' });
    expect((await prisma.userServiceKey.findFirstOrThrow()).lastUsedById).toBe(user.id);

    // No key of their own: the server's AI Settings, as before.
    await user.agent.delete('/api/me/keys/gemini').expect(204);
    expect(await aiConfig.resolveAiConfig(user.id)).toMatchObject({ provider: 'openai', apiKey: 'server-openai-key' });
  });

  it('uses the model and effort chosen in My API keys, and a Profile’s own over them', async () => {
    const user = await remoteUser();
    await user.agent.put('/api/me/keys/openai').send({ key: 'sk-remote-secret-1234' }).expect(200);
    await user.agent.put('/api/me/keys/gemini').send({ key: 'AIza-remote-secret-5678' }).expect(200);
    await user.agent.put('/api/me/remote-ai').send({ ai: 'openai' }).expect(200);
    await user.agent.put('/api/me/remote-ai/models/openai').send({ model: 'gpt-6.2-sol', effort: 'high' }).expect(200);
    await user.agent.put('/api/me/remote-ai/models/openai').send({ effort: 'none' }).expect(400);
    expect(await aiConfig.resolveAiConfig(user.id)).toMatchObject({ provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' });

    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: user.id } });
    const saved = await user.agent.put(`/api/profiles/${profile.id}/ai`).send({ ai: 'gemini', models: { gemini: { effort: 'none' } } }).expect(200);
    expect(saved.body).toMatchObject({ ai: 'gemini', models: { gemini: { model: null, effort: 'none' } } });
    expect(await aiConfig.resolveAiConfig(user.id, profile.id)).toMatchObject({ provider: 'gemini', apiKey: 'AIza-remote-secret-5678', effort: 'none' });
    // Only the AI from the Profile: the model and effort come from My API keys.
    await user.agent.put(`/api/profiles/${profile.id}/ai`).send({ ai: 'openai' }).expect(200);
    expect(await aiConfig.resolveAiConfig(user.id, profile.id)).toMatchObject({ provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' });
  });

  it('is closed to Profile and Upwork tokens', async () => {
    const admin = await upworkAdmin();
    const user = await upworkUser();
    const { body } = await admin.agent.post('/api/upwork/tokens').send({ userId: user.id }).expect(201);
    await request().get('/api/me/keys').set({ Authorization: `Bearer ${body.token}` }).expect(403);
    await request().get('/api/me/keys').expect(401);
  });
});

describe('several keys of one service', () => {
  it('adds keys after the default, makes one the default, replaces and removes one by its id', async () => {
    const admin = await upworkAdmin();
    const user = await upworkUser();
    await admin.agent.put('/api/me/keys/hunter').send({ key: 'hunter-key-one-1111', shareWith: 'upwork' }).expect(200);
    const second = await admin.agent.put('/api/me/keys/hunter').send({ key: 'hunter-key-two-2222', add: true }).expect(200);
    const third = await admin.agent.put('/api/me/keys/hunter').send({ key: 'hunter-key-three-3333', add: true }).expect(200);
    // The same key twice: refused.
    await admin.agent.put('/api/me/keys/hunter').send({ key: 'hunter-key-two-2222', add: true }).expect(400);

    const view = async () => (await admin.agent.get('/api/me/keys').expect(200)).body.keys.find((k: { service: string }) => k.service === 'hunter');
    let hunter = await view();
    expect(hunter.last4).toBe('1111');
    expect(hunter.backups.map((k: { last4: string }) => k.last4)).toEqual(['2222', '3333']);
    // One more key is shared like the others, so it can take over for the users too.
    expect(hunter.backups.map((k: { shareWith: string }) => k.shareWith)).toEqual(['upwork', 'upwork']);
    expect((await usableKeys(user.id, 'upwork', 'hunter')).map((k) => k.last4)).toEqual(['1111', '2222', '3333']);

    await admin.agent.patch('/api/me/keys/hunter').send({ defaultKeyId: third.body.id }).expect(200);
    hunter = await view();
    expect([hunter.last4, ...hunter.backups.map((k: { last4: string }) => k.last4)]).toEqual(['3333', '1111', '2222']);
    expect(await keyToUse(user.id, 'upwork', 'hunter')).toMatchObject({ key: 'hunter-key-three-3333' });

    // Replace one by its id; refresh and remove one by its id.
    await admin.agent.put('/api/me/keys/hunter').send({ key: 'hunter-key-new-4444', keyId: second.body.id }).expect(200);
    await admin.agent.post(`/api/me/keys/hunter/refresh?keyId=${second.body.id}`).expect(200);
    await admin.agent.delete(`/api/me/keys/hunter?keyId=${third.body.id}`).expect(204);
    hunter = await view();
    expect([hunter.last4, ...hunter.backups.map((k: { last4: string }) => k.last4)]).toEqual(['1111', '4444']);
    // Who uses them is set for the service: every key alike.
    await admin.agent.patch('/api/me/keys/hunter').send({ shareWith: 'me' }).expect(200);
    expect(await usableKeys(user.id, 'upwork', 'hunter')).toEqual([]);
    // Another user's key id is not theirs to touch.
    await user.agent.delete(`/api/me/keys/hunter?keyId=${second.body.id}`).expect(204);
    expect((await view()).backups).toHaveLength(1);
  });
});

describe('a key an admin provides', () => {
  it('reaches the users of the area it is shared with, who see its last 4 but never the key', async () => {
    const admin = await upworkAdmin();
    const upwork = await upworkUser();
    const remote = await remoteUser();

    // An Upwork Admin shares with Upwork users only.
    await admin.agent.put('/api/me/keys/hunter').send({ key: 'admin-hunter-key-9xQ0', shareWith: 'remote' }).expect(400);
    await admin.agent.put('/api/me/keys/hunter').send({ key: 'admin-hunter-key-9xQ0', shareWith: 'all' }).expect(400);
    await admin.agent.put('/api/me/keys/hunter').send({ key: 'admin-hunter-key-9xQ0', shareWith: 'upwork' }).expect(200);

    const seen = await upwork.agent.get('/api/me/keys').expect(200);
    expect(JSON.stringify(seen.body)).not.toContain('admin-hunter-key');
    expect(seen.body.usable.upwork).toEqual([
      expect.objectContaining({ service: 'hunter', kind: 'provided', last4: '9xQ0', ownerId: admin.id, remaining: 40 }),
    ]);
    expect((await upwork.agent.get('/api/upwork/contact-services').expect(200)).body).toMatchObject({ hunter: true });

    // A Remote-only user is never offered it.
    expect(await usableKeys(remote.id, 'upwork')).toEqual([]);
    expect(await usableKeys(remote.id, 'remote')).toEqual([]);
    expect(await keyToUse(remote.id, 'upwork', 'hunter')).toBeNull();

    // Used by the user: spent from the admin's key.
    const used = await keyToUse(upwork.id, 'upwork', 'hunter');
    expect(used).toMatchObject({ kind: 'provided', ownerId: admin.id, key: 'admin-hunter-key-9xQ0' });
  });

  it('follows the user’s pick, and falls back when the picked key goes away', async () => {
    const admin = await upworkAdmin();
    const user = await upworkUser();
    await admin.agent.put('/api/me/keys/hunter').send({ key: 'admin-hunter-key-9xQ0', shareWith: 'upwork' }).expect(200);
    await user.agent.put('/api/me/keys/hunter').send({ key: 'own-hunter-key-a1F2' }).expect(200);

    // Own first, when nothing is picked.
    expect(await keyToUse(user.id, 'upwork', 'hunter')).toMatchObject({ kind: 'own', key: 'own-hunter-key-a1F2' });

    const provided = (await user.agent.get('/api/me/keys').expect(200)).body.usable.upwork.find(
      (k: { kind: string }) => k.kind === 'provided',
    );
    const picked = await user.agent.put('/api/me/key-choices/hunter').send({ keyId: provided.id }).expect(200);
    expect(picked.body.hunter).toEqual({ keyId: provided.id, fellBack: false });
    expect(await keyToUse(user.id, 'upwork', 'hunter')).toMatchObject({ kind: 'provided', key: 'admin-hunter-key-9xQ0' });

    // Another user's own key cannot be picked.
    const other = await upworkUser();
    await other.agent.put('/api/me/keys/hunter').send({ key: 'other-hunter-key-zz99' }).expect(200);
    const otherKey = await prisma.userServiceKey.findFirstOrThrow({ where: { userId: other.id } });
    await user.agent.put('/api/me/key-choices/hunter').send({ keyId: otherKey.id }).expect(400);
    await expect(keyToUse(user.id, 'upwork', 'hunter', otherKey.id)).rejects.toThrow('cannot be used');

    // The admin stops sharing: the pick falls back to the user's own key, and the page says so.
    await admin.agent.patch('/api/me/keys/hunter').send({ shareWith: 'me' }).expect(200);
    expect(await keyToUse(user.id, 'upwork', 'hunter')).toMatchObject({ kind: 'own' });
    expect((await user.agent.get('/api/me/keys').expect(200)).body.choices.hunter).toEqual({ keyId: null, fellBack: true });
  });

  it('stops reaching users when its owner is no longer an admin of the area', async () => {
    const owner = await upworkAdmin();
    const boss = await superAdmin();
    const user = await upworkUser();
    await owner.agent.put('/api/me/keys/hunter').send({ key: 'admin-hunter-key-9xQ0', shareWith: 'upwork' }).expect(200);
    expect(await usableKeys(user.id, 'upwork', 'hunter')).toHaveLength(1);

    await boss.agent.patch(`/api/admin/users/${owner.id}`).send({ upwork: 'user' }).expect(200);
    expect(await usableKeys(user.id, 'upwork', 'hunter')).toEqual([]);
    expect((await prisma.userServiceKey.findFirstOrThrow({ where: { userId: owner.id } })).shareWith).toBe('me');
  });

  it('lets the Super Admin (or an admin of both) share with everyone', async () => {
    const boss = await superAdmin();
    const remote = await remoteUser();
    const upwork = await upworkUser();
    await boss.agent.put('/api/me/keys/openai').send({ key: 'sk-everyone-key-0001', shareWith: 'all' }).expect(200);
    expect(await keyToUse(remote.id, 'remote', 'openai')).toMatchObject({ kind: 'provided' });
    expect(await keyToUse(upwork.id, 'upwork', 'openai')).toMatchObject({ kind: 'provided' });

    // A Remote Admin's key shared with Remote users reaches Remote Resumes too.
    const admin = await remoteAdmin();
    await admin.agent.put('/api/me/keys/gemini').send({ key: 'AIza-remote-admin-5555', shareWith: 'remote' }).expect(200);
    await remote.agent.put('/api/me/remote-ai').send({ ai: 'gemini' }).expect(200);
    expect(await aiConfig.resolveAiConfig(remote.id)).toMatchObject({ provider: 'gemini', apiKey: 'AIza-remote-admin-5555' });
  });
});

describe('admins and users’ keys', () => {
  it('keeps an area admin away from users’ keys until the Super Admin turns the switch on', async () => {
    const admin = await upworkAdmin();
    const boss = await superAdmin();
    const user = await upworkUser();
    const remoteOnly = await remoteUser();
    await user.agent.put('/api/me/keys/hunter').send({ key: 'user-hunter-key-u123' }).expect(200);
    await remoteOnly.agent.put('/api/me/keys/hunter').send({ key: 'remote-hunter-key-r123' }).expect(200);

    await admin.agent.get('/api/admin/keys').expect(403);
    expect(await usableKeys(admin.id, 'upwork', 'hunter')).toEqual([]);

    // Only the Super Admin turns it on.
    await admin.agent.patch(`/api/admin/users/${admin.id}`).send({ canControlKeys: true }).expect(403);
    await boss.agent.patch(`/api/admin/users/${user.id}`).send({ canControlKeys: true }).expect(400);
    const on = await boss.agent.patch(`/api/admin/users/${admin.id}`).send({ canControlKeys: true }).expect(200);
    expect(on.body.canControlKeys).toBe(true);

    const page = await admin.agent.get('/api/admin/keys').expect(200);
    expect(JSON.stringify(page.body)).not.toContain('hunter-key-u');
    const ids = page.body.users.map((u: { id: string }) => u.id);
    expect(ids).toContain(user.id);
    expect(ids).not.toContain(remoteOnly.id);
    expect(ids).not.toContain(boss.id);

    // Manages: replace, refresh, remove; a Remote-only user's keys are not theirs (404).
    hunterRemaining = 12;
    await admin.agent.put(`/api/admin/keys/${user.id}/hunter`).send({ key: 'admin-set-hunter-key-u999' }).expect(200);
    await admin.agent.post(`/api/admin/keys/${user.id}/hunter/refresh`).expect(200);
    await admin.agent.delete(`/api/admin/keys/${remoteOnly.id}/hunter`).expect(404);

    // Uses: picked for one search, its credits are the user's; the user sees who used it.
    const usable = await usableKeys(admin.id, 'upwork', 'hunter');
    expect(usable).toEqual([expect.objectContaining({ kind: 'user', ownerId: user.id, remaining: 12 })]);
    const used = await keyToUse(admin.id, 'upwork', 'hunter', usable[0]!.id);
    expect(used).toMatchObject({ kind: 'user', ownerId: user.id, key: 'admin-set-hunter-key-u999' });
    // Not used unless picked.
    expect(await keyToUse(admin.id, 'upwork', 'hunter')).toBeNull();

    await admin.agent.delete(`/api/admin/keys/${user.id}/hunter`).expect(204);
    expect(await prisma.userServiceKey.count({ where: { userId: user.id } })).toBe(0);

    // Off again: the page is gone.
    await boss.agent.patch(`/api/admin/users/${admin.id}`).send({ canControlKeys: false }).expect(200);
    await admin.agent.get('/api/admin/keys').expect(403);
  });

  it('gives the Super Admin every user’s keys, always', async () => {
    const boss = await superAdmin();
    const user = await remoteUser();
    await user.agent.put('/api/me/keys/openai').send({ key: 'sk-user-openai-7777' }).expect(200);
    const page = await boss.agent.get('/api/admin/keys').expect(200);
    const row = page.body.users.find((u: { id: string }) => u.id === user.id);
    expect(row.keys).toEqual([expect.objectContaining({ service: 'openai', last4: '7777' })]);
    expect(JSON.stringify(page.body)).not.toContain('sk-user-openai');
  });
});

describe('deleting accounts', () => {
  it('lets an area admin suspend a user but only the Super Admin delete one', async () => {
    const admin = await upworkAdmin();
    const boss = await superAdmin();
    const user = await upworkUser();

    await admin.agent.delete(`/api/admin/users/${user.id}`).expect(403);
    await admin.agent.patch(`/api/admin/users/${user.id}`).send({ status: 'suspended' }).expect(200);
    await admin.agent.patch(`/api/admin/users/${user.id}`).send({ status: 'active' }).expect(200);

    await boss.agent.delete(`/api/admin/users/${user.id}`).expect(204);
    expect(await prisma.user.count({ where: { id: user.id } })).toBe(0);
  });

  it('takes the account’s keys with it, and the users who picked one fall back', async () => {
    const boss = await superAdmin();
    const owner = await upworkAdmin();
    const user = await upworkUser();
    await owner.agent.put('/api/me/keys/hunter').send({ key: 'admin-hunter-key-9xQ0', shareWith: 'upwork' }).expect(200);
    const provided = (await usableKeys(user.id, 'upwork', 'hunter'))[0]!;
    await user.agent.put('/api/me/key-choices/hunter').send({ keyId: provided.id }).expect(200);

    await boss.agent.patch(`/api/admin/users/${owner.id}`).send({ upwork: 'user' }).expect(200);
    await boss.agent.delete(`/api/admin/users/${owner.id}`).expect(204);
    expect(await prisma.userServiceKey.count()).toBe(0);
    expect((await user.agent.get('/api/me/keys').expect(200)).body.choices.hunter).toEqual({ keyId: null, fellBack: true });
  });
});
