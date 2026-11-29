import { describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { newProfileToken } from '../src/auth/profile-tokens.js';
import { createAdmin, createUser, request } from './helpers.js';

async function standaloneProfile(): Promise<string> {
  const row = await prisma.profile.create({ data: { firstName: 'Avery', lastName: 'Lane' }, select: { id: true } });
  return row.id;
}

async function tokenFor(profileId: string, createdById: string): Promise<string> {
  const { token, tokenHash, prefix } = newProfileToken();
  await prisma.profileToken.create({ data: { profileId, tokenHash, prefix, label: 'test', createdById } });
  return token;
}

/** Shared answers with Study on for the given sites. */
const docWithStudy = (...sites: string[]) => ({
  schema: 1,
  sites: Object.fromEntries(sites.map((site) => [site, { autoSubmit: 'dry', study: true, answers: {} }])),
});

const PAGE = {
  site: 'workday',
  job: 'Acme — Backend Engineer',
  fields: [
    { question: 'Do you have a valid driver’s license?', element: 'radio group', options: ['Yes', 'No'], required: true, answer: 'Yes', source: 'ChatGPT' },
    { question: 'DO YOU HAVE A VALID DRIVER’S LICENSE', element: 'radio group', options: ['Yes', 'No'], answer: 'Yes', source: 'ChatGPT' },
    { question: 'Are you comfortable with on-call rotations?', element: 'dropdown', options: ['Yes', 'No'], answer: '', source: 'left empty' },
  ],
};

describe('/api/profiles/:id/apply-defaults/learned', () => {
  it('keeps nothing while Study is off for the site', async () => {
    const admin = await createAdmin();
    const id = await standaloneProfile();
    const none = await admin.agent.post(`/api/profiles/${id}/apply-defaults/learned`).send(PAGE).expect(200);
    expect(none.body).toEqual({ study: false, learned: 0 });

    await admin.agent.put(`/api/profiles/${id}/apply-defaults`).send({ baseVersion: 0, defaults: docWithStudy('lever') }).expect(200);
    const stillNone = await admin.agent.post(`/api/profiles/${id}/apply-defaults/learned`).send(PAGE).expect(200);
    expect(stillNone.body).toEqual({ study: false, learned: 0 });
    expect((await admin.agent.get(`/api/profiles/${id}/apply-defaults/learned`).expect(200)).body).toEqual([]);
  });

  it('keeps each question once per site, counts it again, and lists, dismisses and deletes it', async () => {
    const admin = await createAdmin();
    const id = await standaloneProfile();
    await admin.agent.put(`/api/profiles/${id}/apply-defaults`).send({ baseVersion: 0, defaults: docWithStudy('workday') }).expect(200);

    const first = await admin.agent.post(`/api/profiles/${id}/apply-defaults/learned`).send(PAGE).expect(200);
    expect(first.body).toEqual({ study: true, learned: 2 });
    const again = await admin.agent
      .post(`/api/profiles/${id}/apply-defaults/learned`)
      .send({ ...PAGE, job: 'Globex — SRE', fields: [{ ...PAGE.fields[0], answer: 'No', source: 'Q&A' }] })
      .expect(200);
    expect(again.body).toEqual({ study: true, learned: 1 });

    const list = (await admin.agent.get(`/api/profiles/${id}/apply-defaults/learned?site=workday`).expect(200)).body;
    expect(list).toHaveLength(2);
    const license = list.find((row: { question: string }) => /license/i.test(row.question));
    expect(license).toMatchObject({ site: 'workday', seenCount: 2, lastAnswer: 'No', lastSource: 'Q&A', lastJob: 'Globex — SRE', options: ['Yes', 'No'], required: true, dismissed: false });
    const onCall = list.find((row: { question: string }) => /on-call/i.test(row.question));
    expect(onCall).toMatchObject({ seenCount: 1, lastAnswer: null, lastSource: 'left empty' });
    expect((await admin.agent.get(`/api/profiles/${id}/apply-defaults/learned?site=lever`).expect(200)).body).toEqual([]);

    const dismissed = await admin.agent.patch(`/api/profiles/${id}/apply-defaults/learned/${onCall.id}`).send({ dismissed: true }).expect(200);
    expect(dismissed.body.dismissed).toBe(true);
    const ordered = (await admin.agent.get(`/api/profiles/${id}/apply-defaults/learned`).expect(200)).body;
    expect(ordered.map((row: { id: string }) => row.id)).toEqual([license.id, onCall.id]);

    await admin.agent.delete(`/api/profiles/${id}/apply-defaults/learned/${onCall.id}`).expect(204);
    await admin.agent.delete(`/api/profiles/${id}/apply-defaults/learned/${onCall.id}`).expect(404);
    await admin.agent.post(`/api/profiles/${id}/apply-defaults/learned`).send({ ...PAGE, fields: [] }).expect(400);
  });

  it('refuses a Study switch that is not true or false', async () => {
    const admin = await createAdmin();
    const id = await standaloneProfile();
    await admin.agent
      .put(`/api/profiles/${id}/apply-defaults`)
      .send({ baseVersion: 0, defaults: { schema: 1, sites: { workday: { autoSubmit: 'dry', study: 'yes', answers: {} } } } })
      .expect(400);
  });

  it('is open to the Profile’s token and its shared Users, and hidden from anyone else', async () => {
    const admin = await createAdmin();
    const shared = await createUser();
    const stranger = await createUser();
    const id = await standaloneProfile();
    const other = await standaloneProfile();
    await admin.agent.put(`/api/admin/profiles/${id}/shares`).send({ userIds: [shared.id] }).expect(200);
    await shared.agent.put(`/api/profiles/${id}/apply-defaults`).send({ baseVersion: 0, defaults: docWithStudy('workday') }).expect(200);
    const bearer = `Bearer ${await tokenFor(id, admin.id)}`;

    expect((await request().post(`/api/profiles/${id}/apply-defaults/learned`).set('authorization', bearer).send(PAGE).expect(200)).body.learned).toBe(2);
    const rows = (await request().get(`/api/profiles/${id}/apply-defaults/learned`).set('authorization', bearer).expect(200)).body;
    await request().patch(`/api/profiles/${id}/apply-defaults/learned/${rows[0].id}`).set('authorization', bearer).send({ dismissed: true }).expect(200);
    await request().delete(`/api/profiles/${id}/apply-defaults/learned/${rows[0].id}`).set('authorization', bearer).expect(204);
    await request().get(`/api/profiles/${other}/apply-defaults/learned`).set('authorization', bearer).expect(403);

    expect((await shared.agent.get(`/api/profiles/${id}/apply-defaults/learned`).expect(200)).body).toHaveLength(1);
    await stranger.agent.get(`/api/profiles/${id}/apply-defaults/learned`).expect(404);
    await stranger.agent.post(`/api/profiles/${id}/apply-defaults/learned`).send(PAGE).expect(404);
    await request().get(`/api/profiles/${id}/apply-defaults/learned`).expect(401);
  });
});
