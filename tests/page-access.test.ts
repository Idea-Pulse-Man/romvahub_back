import { describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { createUser, type TestUser } from './helpers.js';

/** Page access (2026-12-20): HTML Style is off for Upwork Users until an admin turns it on; Upwork Admins always have it. */
async function person(data: { remoteAccess?: boolean; upworkRole?: 'NONE' | 'USER' | 'ADMIN'; role?: 'USER' | 'ADMIN' }): Promise<TestUser> {
  const user = await createUser();
  await prisma.user.update({ where: { id: user.id }, data });
  await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
  return user;
}

describe('page access', () => {
  it('hides HTML Style until an Upwork Admin turns it on; a Remote Admin cannot', async () => {
    const user = await person({ remoteAccess: false, upworkRole: 'USER' });
    const admin = await person({ remoteAccess: false, upworkRole: 'ADMIN' });
    const remoteAdmin = await person({ role: 'ADMIN', upworkRole: 'NONE' });
    const style = () => user.agent.put('/api/upwork/jobs/00000000-0000-4000-8000-000000000000/proposal/style').send({ style: null });

    expect((await user.agent.get('/api/auth/me').expect(200)).body.user.pages).toEqual([]);
    await style().expect(403);
    // The HTML prompts of My profile → Prompts go with it (12-23).
    const prompts = async () => Object.keys((await user.agent.get('/api/upwork/me/prompts').expect(200)).body.prompts);
    expect(await prompts()).toEqual(['1', '2', '3', '4', 'followup']);
    await user.agent.put('/api/upwork/me/prompts').send({ html: 'Mine.' }).expect(403);

    await remoteAdmin.agent.patch(`/api/admin/users/${user.id}`).send({ pages: ['htmlStyle'] }).expect(404);
    await admin.agent.patch(`/api/admin/users/${user.id}`).send({ pages: ['nope'] }).expect(400);
    await admin.agent.patch(`/api/admin/users/${admin.id}`).send({ pages: ['htmlStyle'] }).expect(400);
    expect((await admin.agent.get('/api/auth/me').expect(200)).body.user.pages).toEqual(['htmlStyle']);
    const on = await admin.agent.patch(`/api/admin/users/${user.id}`).send({ pages: ['htmlStyle'] }).expect(200);
    expect(on.body.pages).toEqual(['htmlStyle']);
    expect((await style()).status).not.toBe(403);
    expect(await prompts()).toEqual(['1', '2', '3', '4', 'html', 'website', 'followup']);

    await admin.agent.patch(`/api/admin/users/${user.id}`).send({ pages: [] }).expect(200);
    await style().expect(403);
  });
});
